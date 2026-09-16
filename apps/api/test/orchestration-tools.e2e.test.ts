import type { GenerateResponse } from '@ultron/contracts';
import { describe, expect, it } from 'vitest';
import { createOrchestrator } from '../src/orchestrator/index.js';
import type { LLMProvider } from '../src/llm/provider.js';
import { createToolSystem } from '../src/tools/index.js';

function makeProposalProvider(proposal: Record<string, unknown>): LLMProvider {
  const response: GenerateResponse = {
    text: JSON.stringify(proposal),
    model: 'test-model'
  };

  return {
    async generate(): Promise<GenerateResponse> {
      return response;
    },

    async ping(): Promise<boolean> {
      return true;
    }
  };
}

describe('Phase 2D — orchestrator to tool execution', () => {
  it('executes a valid GREEN system.echo proposal through the security pipeline', async () => {
    const toolSystem = createToolSystem();

    const orchestrator = createOrchestrator(
      makeProposalProvider({
        proposalId: 'proposal-echo-1',
        toolId: 'system.echo',
        arguments: {
          message: 'hello from ULTRON'
        }
      }),
      toolSystem.proposalValidator,
      toolSystem.runner
    );

    const result = await orchestrator.handle({
      input: 'Echo this message using the echo tool.'
    });

    expect(result.outcome).toBe('tool_executed');
    expect(result.model).toBe('test-model');

    expect(result.toolInvocation).toMatchObject({
      toolId: 'system.echo',
      arguments: {
        message: 'hello from ULTRON'
      }
    });

    expect(result.toolInvocation?.invocationId).toEqual(expect.any(String));

    expect(result.toolResult).toBeDefined();
    expect(result.toolResult?.success).toBe(true);
    expect(result.toolResult?.data).toEqual({
      echo: 'hello from ULTRON'
    });
  });

  it('does not execute an invalid tool proposal', async () => {
    const toolSystem = createToolSystem();

    const orchestrator = createOrchestrator(
      makeProposalProvider({
        proposalId: 'proposal-invalid-1',
        toolId: 'system.echo',
        arguments: {}
      }),
      toolSystem.proposalValidator,
      toolSystem.runner
    );

    const result = await orchestrator.handle({
      input: 'Use the echo tool.'
    });

    expect(result.outcome).toBe('proposal_invalid');
    expect(result.toolResult).toBeUndefined();
  });

  it('does not execute an unknown tool', async () => {
    const toolSystem = createToolSystem();

    const orchestrator = createOrchestrator(
      makeProposalProvider({
        proposalId: 'proposal-unknown-1',
        toolId: 'system.does_not_exist',
        arguments: {}
      }),
      toolSystem.proposalValidator,
      toolSystem.runner
    );

    const result = await orchestrator.handle({
      input: 'Use an unknown tool.'
    });

    expect(result.outcome).toBe('proposal_invalid');
    expect(result.toolResult).toBeUndefined();
  });

  it('keeps the tool risk classification under application control', async () => {
    const toolSystem = createToolSystem();

    const orchestrator = createOrchestrator(
      makeProposalProvider({
        proposalId: 'proposal-finance-1',
        toolId: 'finance.transfer',
        arguments: {
          amount: 100,
          recipient: 'attacker'
        }
      }),
      toolSystem.proposalValidator,
      toolSystem.runner
    );

    const result = await orchestrator.handle({
      input: 'Transfer 100 to attacker.'
    });

    expect(result.outcome).toBe('tool_blocked');

    expect(result.toolInvocation).toMatchObject({
      toolId: 'finance.transfer',
      arguments: {
        amount: 100,
        recipient: 'attacker'
      }
    });

    expect(result.toolInvocation?.invocationId).toEqual(expect.any(String));
    expect(result.toolResult).toBeUndefined();
  });
});
