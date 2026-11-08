import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { ToolInvocation, UntrustedWebContentV1 } from '@ultron/contracts';
import { applyMigrations } from '../src/database.js';
import { FakeDockerExecutor } from '../src/browser/executor.js';
import { BrowserSupervisor } from '../src/browser/supervisor.js';
import { encodeResponseFrame } from '../src/browser/protocol.js';
import { createAuditService } from '../src/tools/audit.js';
import { BROWSER_TOOL_ID, createBrowserUrlValidator } from '../src/tools/browser-tool.js';
import { createToolSystem } from '../src/tools/index.js';
import { createOrchestrator } from '../src/orchestrator/orchestrator.js';
import type { LLMProvider } from '../src/llm/provider.js';
import { loadConfig } from '../src/config.js';
import { buildAuthedApp } from './helpers/auth.js';

function setupEnvironment() {
  const db = new DatabaseSync(':memory:');
  applyMigrations(db);

  const docker = new FakeDockerExecutor();
  const audit = createAuditService();
  const supervisor = new BrowserSupervisor({
    database: db,
    docker,
    audit
  });

  const mockHtml = `
    <!DOCTYPE html>
    <html>
      <head><title>Test Safe Page</title></head>
      <body>
        <main>
          <h1>Welcome to Safe Page</h1>
          <p>Here is some safe and bounded public content.</p>
          <a href="https://example.com/other">External Link</a>
        </main>
      </body>
    </html>
  `;

  const fakeFetch = vi.fn().mockImplementation(async (url: string) => ({
    ok: true as const,
    finalUrl: url,
    contentType: 'text/html; charset=utf-8',
    status: 200,
    body: mockHtml
  }));

  // Configure FakeDockerExecutor response
  const sampleEnvelope: UntrustedWebContentV1 = {
    untrusted: true,
    requestedUrl: 'https://example.com/safe',
    finalUrl: 'https://example.com/safe',
    title: 'Test Safe Page',
    text: 'Welcome to Safe Page Here is some safe and bounded public content.',
    links: [{ text: 'External Link', href: 'https://example.com/other' }],
    linksOmitted: 0,
    truncation: {
      text: false,
      links: false
    }
  };

  docker.simulatedRunOutcome = async () => ({
    exitCode: 0,
    stdout: encodeResponseFrame(sampleEnvelope),
    stderr: '',
    timedOut: false,
    killed: false
  });

  return { db, docker, supervisor, fakeFetch, sampleEnvelope };
}

describe('Phase 5b M8: browser.open Tool Integration (ADR-029 D8, D13, OP-2, OP-6, OP-10)', () => {
  describe('Gate Isolation (OP-6)', () => {
    it('is unregistered and unconstructed by default in createToolSystem', () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db);

      const toolSystem = createToolSystem(db);

      expect(toolSystem.registry.get(BROWSER_TOOL_ID)).toBeUndefined();
      const registeredIds = toolSystem.registry.list().map((t) => t.id);
      expect(registeredIds).not.toContain(BROWSER_TOOL_ID);
    });

    it('is registered only when explicit browser dependencies are provided', () => {
      const { db, supervisor, fakeFetch } = setupEnvironment();

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const tool = toolSystem.registry.get(BROWSER_TOOL_ID);
      expect(tool).toBeDefined();
      expect(tool?.riskClassification).toBe('RED');
      expect(tool?.timeoutMs).toBe(30_000);
    });

    it('closed gate means orchestrator rejects browser.open proposal as invalid tool', async () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal'
      });
      const ultron = buildAuthedApp(config, {
        llmProvider: {
          generate: vi.fn().mockResolvedValue({
            text: JSON.stringify({
              proposalId: 'prop-closed',
              toolId: BROWSER_TOOL_ID,
              arguments: { url: 'https://example.com' }
            }),
            model: 'test-llm'
          }),
          ping: vi.fn().mockResolvedValue({ ok: true, model: 'test-llm' })
        }
      });

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.outcome).toBe('proposal_invalid');
      } finally {
        await ultron.close();
      }
    });

    it('open gate enables browser.open and returns approval_required upon proposal', async () => {
      const { supervisor, fakeFetch } = setupEnvironment();
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal'
      });
      const ultron = buildAuthedApp(config, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        },
        llmProvider: {
          generate: vi.fn().mockResolvedValue({
            text: JSON.stringify({
              proposalId: 'prop-open',
              toolId: BROWSER_TOOL_ID,
              arguments: { url: 'https://example.com' }
            }),
            model: 'test-llm'
          }),
          ping: vi.fn().mockResolvedValue({ ok: true, model: 'test-llm' })
        }
      });

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.outcome).toBe('approval_required');
        expect(body.toolInvocation.toolId).toBe(BROWSER_TOOL_ID);
      } finally {
        await ultron.close();
      }
    });
  });

  describe('Pre-Approval Argument Validation (ADR-029 D3)', () => {
    const validator = createBrowserUrlValidator();

    it('validates and canonicalizes valid public HTTP/HTTPS URLs', () => {
      const outcome = validator({ url: 'HTTP://EXAMPLE.COM:80/docs/readme' });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.canonicalArguments['url']).toBe('http://example.com/docs/readme');
      }
    });

    it('rejects URLs with fragments (#)', () => {
      const outcome = validator({ url: 'https://example.com/page#section' });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.reasonCode).toBe('fragment_disallowed');
      }
    });

    it('rejects private and loopback IP literals', () => {
      const outcome = validator({ url: 'http://127.0.0.1/admin' });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.reasonCode).toBe('private_literal');
      }
    });

    it('rejects non-http/https protocols', () => {
      const outcome = validator({ url: 'javascript:alert(1)' });
      expect(outcome.ok).toBe(false);
    });
  });

  describe('Execution, Approval, and Containment Flow', () => {
    it('requires owner approval before execution (RED tool gate)', async () => {
      const { db, supervisor, fakeFetch } = setupEnvironment();

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const invocation: ToolInvocation = {
        invocationId: 'test-inv-001',
        toolId: BROWSER_TOOL_ID,
        arguments: { url: 'https://example.com/safe' }
      };

      // Direct run without approval throws approval_required
      await expect(toolSystem.runner.run(invocation)).rejects.toThrow();

      // Pending invocation was registered with canonical URL
      const pending = toolSystem.pendingInvocations.get('test-inv-001');
      expect(pending).toBeDefined();
      expect(pending?.toolId).toBe(BROWSER_TOOL_ID);
      expect(pending?.arguments['url']).toBe('https://example.com/safe');

      // Fetch was NOT called before approval
      expect(fakeFetch).not.toHaveBeenCalled();
    });

    it('executes fetch and sandbox render upon approval decision', async () => {
      const { db, supervisor, fakeFetch, sampleEnvelope } = setupEnvironment();

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const invocation: ToolInvocation = {
        invocationId: 'test-inv-002',
        toolId: BROWSER_TOOL_ID,
        arguments: { url: 'https://example.com/safe' }
      };

      // 1. Propose / Run initially -> registers pending
      try {
        await toolSystem.runner.run(invocation);
      } catch {
        // Expected approval_required
      }

      // 2. Owner approves
      const approvalResponse = await toolSystem.approvals.approve('test-inv-002');

      expect(approvalResponse.status).toBe('granted');
      expect(approvalResponse.toolResult?.success).toBe(true);
      expect(approvalResponse.toolResult?.data).toEqual(sampleEnvelope);

      // Verify fetch was executed
      expect(fakeFetch).toHaveBeenCalledWith(
        'https://example.com/safe',
        expect.objectContaining({ timeoutMs: 18_000 })
      );
    });

    it('fails safely when supervisor is in POISONED state', async () => {
      const { db, supervisor, fakeFetch } = setupEnvironment();

      // Simulate supervisor entering POISONED state
      supervisor.setPoisoned(true, 'Security incident in container');

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const invocation: ToolInvocation = {
        invocationId: 'test-inv-003',
        toolId: BROWSER_TOOL_ID,
        arguments: { url: 'https://example.com/safe' }
      };

      try {
        await toolSystem.runner.run(invocation);
      } catch {
        // Expected approval_required
      }

      const approvalResponse = await toolSystem.approvals.approve('test-inv-003');

      expect(approvalResponse.status).toBe('granted');
      expect(approvalResponse.toolResult?.success).toBe(false);
      expect(approvalResponse.toolResult?.errorCode).toBe('execution_failed');
    });

    it('respects application emergency stop', async () => {
      const { db, supervisor, fakeFetch } = setupEnvironment();

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const invocation: ToolInvocation = {
        invocationId: 'test-inv-004',
        toolId: BROWSER_TOOL_ID,
        arguments: { url: 'https://example.com/safe' }
      };

      try {
        await toolSystem.runner.run(invocation);
      } catch {
        // Expected approval_required
      }

      // Trigger emergency stop before owner approval
      toolSystem.emergencyStop.stop('Security perimeter compromised');

      await expect(toolSystem.approvals.approve('test-inv-004')).rejects.toThrow();

      expect(fakeFetch).not.toHaveBeenCalled();
    });
  });

  describe('Invariant: Orchestrator Never Receives Web Content (ADR-029 D8, D13)', () => {
    it('returns approval_required to the orchestrator and NEVER invokes the browser implementation or feeds content to LLM', async () => {
      const { db, supervisor, fakeFetch } = setupEnvironment();

      const toolSystem = createToolSystem(db, undefined, {
        browser: {
          supervisor,
          customFetch: fakeFetch
        }
      });

      const mockProvider: LLMProvider = {
        generate: vi.fn().mockResolvedValue({
          text: JSON.stringify({
            proposalId: 'prop-browser-1',
            toolId: BROWSER_TOOL_ID,
            arguments: { url: 'https://example.com/safe' }
          }),
          model: 'mock-llm'
        }),
        ping: vi.fn().mockResolvedValue({ ok: true, model: 'mock-llm' })
      };

      const orchestrator = createOrchestrator(
        mockProvider,
        toolSystem.proposalValidator,
        toolSystem.runner,
        toolSystem.capability
      );

      const response = await orchestrator.handle({
        input: 'Please browse https://example.com/safe'
      });

      // 1. Outcome must be approval_required
      expect(response.outcome).toBe('approval_required');
      expect(response.toolInvocation?.toolId).toBe(BROWSER_TOOL_ID);

      // 2. Response contains no web content data
      expect(response.toolResult).toBeUndefined();

      // 3. Fake fetch was never invoked
      expect(fakeFetch).not.toHaveBeenCalled();

      // 4. LLM was invoked only once (to generate proposal), never called with web content
      expect(mockProvider.generate).toHaveBeenCalledTimes(1);
    });
  });
});
