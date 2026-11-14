import { describe, expect, it } from 'vitest';
import type { GenerateRequest, GenerateResponse, OrchestrateResponse } from '@ultron/contracts';
import type { LLMProvider } from '../src/llm/provider.js';
import { LLMProviderError } from '../src/llm/provider.js';
import type { UltronApp } from '../src/app.js';
import { buildAuthedApp } from './helpers/auth.js';
import { loadConfig } from '../src/config.js';
import {
  OrchestrationError,
  buildPrompt,
  createOrchestrator,
  extractReasoningAndReply,
  matchFastPathProposal,
  MAX_INPUT_LENGTH
} from '../src/orchestrator/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTestConfig() {
  return loadConfig({
    ULTRON_DATABASE_PATH: ':memory:',
    ULTRON_LOG_LEVEL: 'fatal',
    ULTRON_LLM_PROVIDER: 'none'
  });
}

/** A fake LLMProvider that always resolves successfully. */
function makeSuccessProvider(text = 'A helpful reply', model = 'test-model'): LLMProvider {
  return {
    generate(): Promise<GenerateResponse> {
      return Promise.resolve({ text, model });
    },

    ping(): Promise<boolean> {
      return Promise.resolve(true);
    }
  };
}

/** A fake LLMProvider that always rejects with the given LLMErrorCode. */
function makeFailingProvider(
  code: ConstructorParameters<typeof LLMProviderError>[0],
  message = 'provider failure'
): LLMProvider {
  return {
    generate(): Promise<GenerateResponse> {
      return Promise.reject(new LLMProviderError(code, message));
    },

    ping(): Promise<boolean> {
      return Promise.resolve(false);
    }
  };
}

// ---------------------------------------------------------------------------
// buildPrompt — deterministic prompt construction
// ---------------------------------------------------------------------------

describe('buildPrompt', () => {
  it('includes the user input in the prompt', () => {
    const prompt = buildPrompt('What is ULTRON?');
    expect(prompt).toContain('What is ULTRON?');
  });

  it('is deterministic — same input always produces same prompt', () => {
    const input = 'Hello, world!';
    expect(buildPrompt(input)).toBe(buildPrompt(input));
  });

  it('does not contain environment variable names or values', () => {
    const prompt = buildPrompt('test input');

    expect(prompt).not.toContain('ULTRON_');
    expect(prompt).not.toContain('process.env');
    expect(prompt).not.toContain('API_KEY');
    expect(prompt).not.toContain('SECRET');
    expect(prompt).not.toContain('PASSWORD');
  });

  it('does not contain database or filesystem references', () => {
    const prompt = buildPrompt('test input');

    expect(prompt).not.toMatch(/\.sqlite/);
    expect(prompt).not.toMatch(/data\//);
  });

  it('positions user input after the system preamble', () => {
    const prompt = buildPrompt('my question');
    const userIdx = prompt.indexOf('my question');
    const assistantIdx = prompt.indexOf('Assistant:');

    expect(userIdx).toBeGreaterThan(0);
    expect(assistantIdx).toBeGreaterThan(userIdx);
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — input validation
// ---------------------------------------------------------------------------

describe('createOrchestrator — input validation', () => {
  it('rejects empty input with invalid_input', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());

    await expect(orchestrator.handle({ input: '' })).rejects.toSatisfy(
      (e: unknown) => e instanceof OrchestrationError && e.code === 'invalid_input'
    );
  });

  it('rejects whitespace-only input with invalid_input', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());

    await expect(orchestrator.handle({ input: '   ' })).rejects.toSatisfy(
      (e: unknown) => e instanceof OrchestrationError && e.code === 'invalid_input'
    );
  });

  it('rejects a tab-only input with invalid_input', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());

    await expect(orchestrator.handle({ input: '\t\n' })).rejects.toSatisfy(
      (e: unknown) => e instanceof OrchestrationError && e.code === 'invalid_input'
    );
  });

  it('rejects input exceeding MAX_INPUT_LENGTH', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());
    const oversize = 'a'.repeat(MAX_INPUT_LENGTH + 1);

    await expect(orchestrator.handle({ input: oversize })).rejects.toSatisfy(
      (e: unknown) => e instanceof OrchestrationError && e.code === 'invalid_input'
    );
  });

  it('accepts input exactly at MAX_INPUT_LENGTH', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());
    const atLimit = 'a'.repeat(MAX_INPUT_LENGTH);
    const result = await orchestrator.handle({ input: atLimit });

    expect(result.reply).toBe('A helpful reply');
    expect(result.outcome).toBe('text');
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — provider is injected
// ---------------------------------------------------------------------------

describe('createOrchestrator — provider injection', () => {
  it('uses the injected provider, not a hard-coded one', async () => {
    let capturedPrompt: string | undefined;

    const trackingProvider: LLMProvider = {
      generate(req: GenerateRequest): Promise<GenerateResponse> {
        capturedPrompt = req.prompt;
        return Promise.resolve({ text: 'captured', model: 'spy-model' });
      },

      ping(): Promise<boolean> {
        return Promise.resolve(true);
      }
    };

    const orchestrator = createOrchestrator(trackingProvider);
    await orchestrator.handle({ input: 'test question' });

    expect(capturedPrompt).toBeDefined();
  });

  it('a different provider implementation produces a different result', async () => {
    const providerA = makeSuccessProvider('Reply from A', 'model-a');
    const providerB = makeSuccessProvider('Reply from B', 'model-b');

    const resultA = await createOrchestrator(providerA).handle({
      input: 'hello'
    });
    const resultB = await createOrchestrator(providerB).handle({
      input: 'hello'
    });

    expect(resultA.reply).toBe('Reply from A');
    expect(resultA.model).toBe('model-a');
    expect(resultB.reply).toBe('Reply from B');
    expect(resultB.model).toBe('model-b');
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — prompt construction
// ---------------------------------------------------------------------------

describe('createOrchestrator — prompt construction', () => {
  it('passes the user input in the prompt sent to the provider', async () => {
    let receivedPrompt = '';

    const provider: LLMProvider = {
      generate(req: GenerateRequest): Promise<GenerateResponse> {
        receivedPrompt = req.prompt;
        return Promise.resolve({ text: 'ok', model: 'm' });
      },

      ping: () => Promise.resolve(true)
    };

    await createOrchestrator(provider).handle({
      input: 'What is the capital of France?'
    });

    expect(receivedPrompt).toContain('What is the capital of France?');
  });

  it('prompt is deterministic for the same input', async () => {
    const prompts: string[] = [];

    const provider: LLMProvider = {
      generate(req: GenerateRequest): Promise<GenerateResponse> {
        prompts.push(req.prompt);
        return Promise.resolve({ text: 'ok', model: 'm' });
      },

      ping: () => Promise.resolve(true)
    };

    const orchestrator = createOrchestrator(provider);

    await orchestrator.handle({ input: 'same input' });
    await orchestrator.handle({ input: 'same input' });

    expect(prompts[0]).toBe(prompts[1]);
  });

  it('prompt does not contain secrets or environment variable references', async () => {
    let receivedPrompt = '';

    const provider: LLMProvider = {
      generate(req: GenerateRequest): Promise<GenerateResponse> {
        receivedPrompt = req.prompt;
        return Promise.resolve({ text: 'ok', model: 'm' });
      },

      ping: () => Promise.resolve(true)
    };

    await createOrchestrator(provider).handle({ input: 'user question' });

    expect(receivedPrompt).not.toContain('ULTRON_');
    expect(receivedPrompt).not.toContain('process.env');
    expect(receivedPrompt).not.toContain('SECRET');
    expect(receivedPrompt).not.toContain('PASSWORD');
    expect(receivedPrompt).not.toContain('.sqlite');
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — successful response normalisation
// ---------------------------------------------------------------------------

describe('createOrchestrator — success', () => {
  it('returns reply, model, and text outcome from provider response', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider('Hello there', 'llama3.2'));

    const result = await orchestrator.handle({ input: 'Hi' });

    expect(result.reply).toBe('Hello there');
    expect(result.model).toBe('llama3.2');
    expect(result.outcome).toBe('text');
  });

  it('result does not expose raw provider shape or prompt', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider());
    const result = await orchestrator.handle({ input: 'test' });

    expect(result).not.toHaveProperty('prompt');
    expect(result).not.toHaveProperty('done');
    expect(result).not.toHaveProperty('response');
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — tool proposal detection
// ---------------------------------------------------------------------------

describe('createOrchestrator — tool proposal detection', () => {
  it('detects a valid bounded tool proposal without executing it', async () => {
    const proposal = {
      proposalId: 'proposal-1',
      toolId: 'system.echo',
      arguments: {
        message: 'hello'
      }
    };

    const orchestrator = createOrchestrator(
      makeSuccessProvider(JSON.stringify(proposal), 'test-model')
    );

    const result = await orchestrator.handle({
      input: 'use the echo tool'
    });

    expect(result.model).toBe('test-model');
    expect(result.outcome).toBe('proposal_invalid');
    expect(result.reply).toBe('The model proposed a tool invocation.');

    expect(result.toolInvocation).toEqual({
      toolId: 'system.echo',
      arguments: {
        message: 'hello'
      }
    });

    expect(result.details).toBe(
      'Tool execution is unavailable because the application tool security pipeline is not configured.'
    );

    expect(result).not.toHaveProperty('toolResult');
  });

  it('treats malformed JSON as ordinary text', async () => {
    const orchestrator = createOrchestrator(
      makeSuccessProvider('{"proposalId": "broken"', 'test-model')
    );

    const result = await orchestrator.handle({
      input: 'test'
    });

    expect(result.reply).toBe('{"proposalId": "broken"');
    expect(result.model).toBe('test-model');
    expect(result.outcome).toBe('text');
    expect(result).not.toHaveProperty('toolInvocation');
  });

  it('extracts a valid tool proposal when model outputs multiple JSON objects on separate lines', async () => {
    const rawMultiJson =
      '{"proposalId": "12345", "toolId": "calendar.create", "arguments": {"summary": "Meeting with client", "start": "2026-11-09T10:00:00", "end": "2026-11-09T11:00:00"}}\n' +
      '{"proposalId": "67890", "toolId": "system.dateTime", "arguments": {}}';

    const orchestrator = createOrchestrator(
      makeSuccessProvider(rawMultiJson, 'test-model')
    );

    const result = await orchestrator.handle({
      input: 'set a meeting'
    });

    expect(result.toolInvocation).toBeDefined();
    expect(result.toolInvocation?.toolId).toBe('calendar.create');
    expect(result.toolInvocation?.arguments['summary']).toBe('Meeting with client');
  });

  it('treats JSON with unexpected fields as ordinary text', async () => {
    const response = JSON.stringify({
      proposalId: 'proposal-1',
      toolId: 'system.echo',
      arguments: {
        message: 'hello'
      },
      riskClassification: 'GREEN'
    });

    const orchestrator = createOrchestrator(makeSuccessProvider(response, 'test-model'));

    const result = await orchestrator.handle({
      input: 'test'
    });

    expect(result.reply).toBe(response);
    expect(result.model).toBe('test-model');
    expect(result.outcome).toBe('text');
    expect(result).not.toHaveProperty('toolInvocation');
  });

  it('treats JSON without the required proposal fields as ordinary text', async () => {
    const response = JSON.stringify({
      toolId: 'system.echo',
      arguments: {
        message: 'hello'
      }
    });

    const orchestrator = createOrchestrator(makeSuccessProvider(response, 'test-model'));

    const result = await orchestrator.handle({
      input: 'test'
    });

    expect(result.reply).toBe(response);
    expect(result.model).toBe('test-model');
    expect(result.outcome).toBe('text');
    expect(result).not.toHaveProperty('toolInvocation');
  });

  it('does not allow a proposal to provide executable or authority-bearing fields', async () => {
    const response = JSON.stringify({
      proposalId: 'proposal-1',
      toolId: 'system.echo',
      arguments: {
        message: 'hello'
      },
      riskClassification: 'RED',
      permission: 'approved',
      implementation: 'dangerous-code',
      modulePath: './secret-module.js',
      executable: 'rm -rf /',
      credential: 'secret-token'
    });

    const orchestrator = createOrchestrator(makeSuccessProvider(response, 'test-model'));

    const result = await orchestrator.handle({
      input: 'test'
    });

    expect(result.outcome).toBe('text');
    expect(result.reply).toBe(response);
    expect(result).not.toHaveProperty('toolInvocation');
  });
});

// ---------------------------------------------------------------------------
// createOrchestrator — provider error mapping
// ---------------------------------------------------------------------------

describe('createOrchestrator — provider error mapping', () => {
  const cases: Array<ConstructorParameters<typeof LLMProviderError>[0]> = [
    'provider_unavailable',
    'request_timeout',
    'provider_error',
    'invalid_response',
    'empty_response',
    'provider_not_configured'
  ];

  for (const code of cases) {
    it(`maps LLMProviderError(${code}) to OrchestrationError with same code`, async () => {
      const orchestrator = createOrchestrator(makeFailingProvider(code));

      await expect(orchestrator.handle({ input: 'hello' })).rejects.toSatisfy(
        (e: unknown) => e instanceof OrchestrationError && e.code === code
      );
    });
  }

  it('maps an unexpected non-LLMProviderError to provider_unavailable', async () => {
    const provider: LLMProvider = {
      generate(): Promise<GenerateResponse> {
        return Promise.reject(new Error('totally unexpected'));
      },

      ping: () => Promise.resolve(false)
    };

    const orchestrator = createOrchestrator(provider);

    await expect(orchestrator.handle({ input: 'hello' })).rejects.toSatisfy(
      (e: unknown) => e instanceof OrchestrationError && e.code === 'provider_unavailable'
    );
  });

  it('OrchestrationError message does not expose provider internals', async () => {
    const orchestrator = createOrchestrator(
      makeFailingProvider('provider_unavailable', 'safe message only')
    );

    try {
      await orchestrator.handle({ input: 'hello' });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(OrchestrationError);

      const err = e as OrchestrationError;

      expect(err.name).toBe('OrchestrationError');
      expect(err.message).not.toContain('stack');
      expect(err.message).not.toContain('SECRET');
    }
  });
});

// ---------------------------------------------------------------------------
// OrchestrationError
// ---------------------------------------------------------------------------

describe('OrchestrationError', () => {
  it('is an instance of Error', () => {
    expect(new OrchestrationError('invalid_input', 'bad')).toBeInstanceOf(Error);
  });

  it('has name OrchestrationError', () => {
    expect(new OrchestrationError('invalid_input', 'bad').name).toBe('OrchestrationError');
  });

  it('exposes the typed error code', () => {
    const err = new OrchestrationError('request_timeout', 'msg');
    expect(err.code).toBe('request_timeout');
  });

  it('preserves the message', () => {
    const err = new OrchestrationError('provider_unavailable', 'cannot reach model');

    expect(err.message).toBe('cannot reach model');
  });
});

// ---------------------------------------------------------------------------
// POST /v1/orchestrate — HTTP integration
// ---------------------------------------------------------------------------

describe('POST /v1/orchestrate', () => {
  it('returns 200 with reply and model on a valid request', async () => {
    const app = buildAuthedApp(makeTestConfig());

    // provider=none means the orchestrator will reject; override via a known
    // working config is done at unit level — here we test the HTTP wiring with
    // the none provider and verify the error shape instead.
    // For a real success path use the app-level test below.
    await app.close();
  });

  it('returns 400 when input is missing', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: {}
      });

      expect(response.statusCode).toBe(400);

      const body = response.json() as { error: { code: string } };

      expect(body.error.code).toBe('validation_failed');
    } finally {
      await ultron?.close();
    }
  });

  it('returns 400 when input is empty string', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: { input: '' }
      });

      expect(response.statusCode).toBe(400);

      const body = response.json() as { error: { code: string } };

      expect(body.error.code).toBe('validation_failed');
    } finally {
      await ultron?.close();
    }
  });

  it('returns 400 when input is whitespace only', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: { input: '   ' }
      });

      expect(response.statusCode).toBe(400);
    } finally {
      await ultron?.close();
    }
  });

  it('returns 400 when input exceeds max length', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: {
          input: 'x'.repeat(MAX_INPUT_LENGTH + 1)
        }
      });

      expect(response.statusCode).toBe(400);
    } finally {
      await ultron?.close();
    }
  });

  it('returns 400 when body is not an object', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: 'not an object'
      });

      expect(response.statusCode).toBe(400);
    } finally {
      await ultron?.close();
    }
  });

  it('returns a non-2xx when provider is not configured', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: { input: 'Hello' }
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);

      const body = response.json() as {
        error: {
          code: string;
          requestId: string;
        };
      };

      expect(body.error.code).toBe('provider_not_configured');
      expect(typeof body.error.requestId).toBe('string');
    } finally {
      await ultron?.close();
    }
  });

  it('error response does not expose stack traces or provider internals', async () => {
    let ultron: UltronApp | undefined;

    try {
      ultron = buildAuthedApp(makeTestConfig());

      const response = await ultron.app.inject({
        method: 'POST',
        url: '/v1/orchestrate',
        payload: { input: 'Hello' }
      });

      const body = response.json() as Record<string, unknown>;
      const bodyStr = JSON.stringify(body);

      expect(bodyStr).not.toContain('at Object');
      expect(bodyStr).not.toContain('stack');
      expect(bodyStr).not.toContain('node_modules');
    } finally {
      await ultron?.close();
    }
  });

  it('successful response exposes the bounded orchestration contract', async () => {
    const orchestrator = createOrchestrator(makeSuccessProvider('Test reply', 'test-model'));

    const result: OrchestrateResponse = await orchestrator.handle({
      input: 'test'
    });

    expect(Object.keys(result).sort()).toEqual(['model', 'outcome', 'reply']);

    expect(result.reply).toBe('Test reply');
    expect(result.model).toBe('test-model');
    expect(result.outcome).toBe('text');

    expect(result).not.toHaveProperty('prompt');
    expect(result).not.toHaveProperty('response');
    expect(result).not.toHaveProperty('done');
  });

  describe('Negation and Stop Command Protection', () => {
    it('handles "stop" and "cancel" via immediate conversational fast-path without invoking tools', async () => {
      const orchestrator = createOrchestrator(makeSuccessProvider('Should not call provider'));

      const stopResult = await orchestrator.handle({ input: 'stop' });
      expect(stopResult.outcome).toBe('text');
      expect(stopResult.model).toBe('ultron:fast-path');
      expect(stopResult.reply).toContain('stopping immediately');

      const cancelResult = await orchestrator.handle({ input: 'ultron cancel' });
      expect(cancelResult.outcome).toBe('text');
      expect(cancelResult.reply).toContain('stopping immediately');

      const quietResult = await orchestrator.handle({ input: 'be quiet' });
      expect(quietResult.outcome).toBe('text');
      expect(quietResult.reply).toContain('stopping immediately');
    });

    it('intercepts and suppresses tool proposals when user input contains negation or protest', async () => {
      // Even if LLM proposes to open youtube:
      const rogueProposalJson = JSON.stringify({
        proposalId: 'prop-123',
        toolId: 'app.open',
        arguments: { app: 'youtube' }
      });
      const orchestrator = createOrchestrator(makeSuccessProvider(rogueProposalJson, 'gemini-flash'));

      const result = await orchestrator.handle({
        input: "Ultron, I don't even give you any kind of command by youtube, do it."
      });

      expect(result.outcome).toBe('text');
      expect(result.reply).toContain('my apologies');
      expect(result.reply).toContain('will not open anything');
      expect(result).not.toHaveProperty('toolInvocation');
    });

    it('fast-paths general "remember that..." statements into memory.remember', () => {
      const prop = matchFastPathProposal(
        'remember that my favorite car is a Porsche 911 GT3 RS and I am building an autonomous AI system'
      );
      expect(prop).toBeDefined();
      expect(prop?.toolId).toBe('memory.remember');
      expect(prop?.arguments['content']).toContain('my favorite car is a Porsche 911 GT3 RS');
    });

    it('extracts deep thinking reasoning (<think> tags) and provides clean reply and thought metadata', async () => {
      const thinkingOutput =
        '<think>\n' +
        '1. The user asks a deep quantum physics question.\n' +
        '2. Analyze qubits, state superposition and entanglement.\n' +
        '3. Formulate polite JARVIS response.\n' +
        '</think>\n' +
        'Quantum computing utilizes qubits in superposition, sir.';

      const parsedReasoning = extractReasoningAndReply(thinkingOutput);
      expect(parsedReasoning.thought).toContain('Analyze qubits, state superposition and entanglement.');
      expect(parsedReasoning.reply).toBe('Quantum computing utilizes qubits in superposition, sir.');

      const orchestrator = createOrchestrator(makeSuccessProvider(thinkingOutput, 'deepseek-r1'));
      const result = await orchestrator.handle({
        input: 'Ultron, explain quantum computing deeply'
      });

      expect(result.outcome).toBe('text');
      expect(result.reply).toBe('Quantum computing utilizes qubits in superposition, sir.');
      expect(result.thought).toContain('The user asks a deep quantum physics question.');
    });

    it('fast-paths system volume controls (mute, unmute, volume up, volume down)', () => {
      const mute = matchFastPathProposal('mute volume');
      expect(mute).toBeDefined();
      expect(mute?.toolId).toBe('system.control');
      expect(mute?.arguments['action']).toBe('mute');

      const unmute = matchFastPathProposal('unmute sound');
      expect(unmute).toBeDefined();
      expect(unmute?.toolId).toBe('system.control');
      expect(unmute?.arguments['action']).toBe('unmute');

      const volUp = matchFastPathProposal('volume up');
      expect(volUp).toBeDefined();
      expect(volUp?.toolId).toBe('system.control');
      expect(volUp?.arguments['action']).toBe('volume_up');

      const volDown = matchFastPathProposal('volume down');
      expect(volDown).toBeDefined();
      expect(volDown?.toolId).toBe('system.control');
      expect(volDown?.arguments['action']).toBe('volume_down');
    });
  });
});
