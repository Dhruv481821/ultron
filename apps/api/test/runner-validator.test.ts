import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolInvocation } from '@ultron/contracts';
import { PENDING_INVOCATIONS_SCHEMA_SQL } from '../src/database.js';
import { createAuditService } from '../src/tools/audit.js';
import { createPermissionGateway } from '../src/tools/approval.js';
import { createCapabilityService } from '../src/tools/capability-token.js';
import { createPolicyGateway } from '../src/tools/policy.js';
import { createToolRegistry } from '../src/tools/registry.js';
import { createToolRunner, ToolRunnerError, type ArgumentValidator } from '../src/tools/runner.js';
import { createPendingInvocationStore } from '../src/tools/pending-store.js';

function makePendingStore() {
  const db = new DatabaseSync(':memory:');
  db.exec(PENDING_INVOCATIONS_SCHEMA_SQL);
  return createPendingInvocationStore(db);
}

function makeRedTool(id = 'test.red'): ToolDefinition {
  return {
    id,
    name: 'Test Red Tool',
    description: 'A RED tool that requires approval.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url']
    },
    outputDescription: 'Returns result'
  };
}

function makeGreenTool(id = 'test.green'): ToolDefinition {
  return {
    id,
    name: 'Test Green Tool',
    description: 'A GREEN tool that runs without approval.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text']
    },
    outputDescription: 'Returns result'
  };
}

describe('Phase 5a M1: Runner Pre-Approval Argument Validator (ADR-029 D3)', () => {
  it('calls the validator before policy and pending registration', async () => {
    const registry = createToolRegistry();
    const tool = makeRedTool('test.browser');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();
    const pendingStore = makePendingStore();

    const runner = createToolRunner(
      registry,
      policy,
      permissions,
      capabilityTokens,
      audit,
      pendingStore
    );

    const validatorFn: ArgumentValidator = vi.fn().mockReturnValue({
      ok: true,
      canonicalArguments: { url: 'https://example.com/canonical' }
    });

    runner.registerArgumentValidator(tool.id, validatorFn);

    const invocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { url: 'https://EXAMPLE.COM/' }
    };

    // Since this is a RED tool, it should require approval
    await expect(runner.run(invocation)).rejects.toThrow(ToolRunnerError);

    // Verify validator was called with the raw arguments
    expect(validatorFn).toHaveBeenCalledWith({ url: 'https://EXAMPLE.COM/' });

    // Verify that the pending store holds the CANONICAL arguments, not raw!
    const pending = pendingStore.get(invocation.invocationId);
    expect(pending).toBeDefined();
    expect(pending?.arguments).toEqual({ url: 'https://example.com/canonical' });
  });

  it('denial by the validator creates NO pending row and throws invalid_arguments', async () => {
    const registry = createToolRegistry();
    const tool = makeRedTool('test.browser');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();
    const pendingStore = makePendingStore();

    const runner = createToolRunner(
      registry,
      policy,
      permissions,
      capabilityTokens,
      audit,
      pendingStore
    );

    runner.registerArgumentValidator(tool.id, () => ({
      ok: false,
      reasonCode: 'private_literal',
      message: 'Access to private IP literals is prohibited.'
    }));

    const invocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { url: 'http://127.0.0.1/admin' }
    };

    await expect(runner.run(invocation)).rejects.toThrow(
      'Access to private IP literals is prohibited.'
    );

    // CRITICAL SECURITY INVARIANT: No pending row created on validator denial!
    expect(pendingStore.get(invocation.invocationId)).toBeUndefined();
    expect(pendingStore.listPending()).toHaveLength(0);
  });

  it('canonical arguments replace raw arguments across execution for GREEN tools', async () => {
    const registry = createToolRegistry();
    const tool = makeGreenTool('test.transform');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();

    const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

    const validator: ArgumentValidator = (args) => ({
      ok: true,
      canonicalArguments: { text: String(args.text).trim().toUpperCase() }
    });

    runner.registerArgumentValidator(tool.id, validator);

    let executedArguments: Record<string, unknown> | null = null;
    runner.registerImplementation(tool.id, async (args) => {
      executedArguments = args;
      return { output: 'success' };
    });

    const invocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { text: '   hello world   ' }
    };

    const res = await runner.run(invocation);
    expect(res.success).toBe(true);
    expect(executedArguments).toEqual({ text: 'HELLO WORLD' });
  });

  it('fails closed if the validator is not idempotent', async () => {
    const registry = createToolRegistry();
    const tool = makeGreenTool('test.nonidempotent');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();

    const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

    let callCount = 0;
    // Non-idempotent: returns a different result on subsequent calls
    const unstableValidator: ArgumentValidator = () => {
      callCount++;
      return {
        ok: true,
        canonicalArguments: { text: `call_${callCount}` }
      };
    };

    runner.registerArgumentValidator(tool.id, unstableValidator);
    runner.registerImplementation(tool.id, async () => ({ status: 'ok' }));

    const invocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { text: 'initial' }
    };

    await expect(runner.run(invocation)).rejects.toThrow(
      'The argument validator is not idempotent.'
    );
  });

  it('rejects oversized input arguments before the validator is invoked', async () => {
    const registry = createToolRegistry();
    const tool = makeGreenTool('test.sized');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();

    const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

    const validatorFn = vi.fn().mockReturnValue({ ok: true, canonicalArguments: { text: 'ok' } });

    // Set a tiny input cap of 30 bytes
    runner.registerArgumentValidator(tool.id, validatorFn, 30);
    runner.registerImplementation(tool.id, async () => ({ status: 'ok' }));

    const oversizedInvocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { text: 'a'.repeat(50) } // JSON string will be > 50 bytes
    };

    await expect(runner.run(oversizedInvocation)).rejects.toThrow(
      'The tool arguments exceed the validator input size limit.'
    );

    // Validator function should never have even been called!
    expect(validatorFn).not.toHaveBeenCalled();
  });

  it('leaves tools without a validator completely unaffected', async () => {
    const registry = createToolRegistry();
    const tool = makeGreenTool('test.plain');
    registry.register(tool);

    const policy = createPolicyGateway(registry);
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();

    const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

    runner.registerImplementation(tool.id, async (args) => ({ echoed: args.text }));

    const invocation: ToolInvocation = {
      invocationId: randomUUID(),
      toolId: tool.id,
      arguments: { text: 'standard execution' }
    };

    const res = await runner.run(invocation);
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ echoed: 'standard execution' });
  });
});
