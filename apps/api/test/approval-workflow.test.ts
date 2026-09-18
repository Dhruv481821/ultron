import { describe, expect, it, vi } from 'vitest';

import type { ToolDefinition, ToolInvocation } from '@ultron/contracts';

import { createPermissionGateway } from '../src/tools/approval.js';
import { createAuditService } from '../src/tools/audit.js';
import { createCapabilityService } from '../src/tools/capability-token.js';
import { createPolicyGateway } from '../src/tools/policy.js';
import { createToolRegistry } from '../src/tools/registry.js';
import { createToolRunner } from '../src/tools/runner.js';

function makeRedTool(): ToolDefinition {
  return {
    id: 'test.red',
    name: 'Test Red Tool',
    description: 'A test tool requiring explicit approval.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string'
        }
      },
      required: ['message']
    },
    outputDescription: 'A bounded test result.'
  };
}

function makeInvocation(overrides: Partial<ToolInvocation> = {}): ToolInvocation {
  return {
    invocationId: 'invocation-001',
    toolId: 'test.red',
    arguments: {
      message: 'approved action'
    },
    ...overrides
  };
}

function makeRedRunner() {
  const registry = createToolRegistry();
  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const capabilityTokens = createCapabilityService();
  const audit = createAuditService();

  registry.register(makeRedTool());

  const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

  return {
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    runner
  };
}

describe('approval workflow security', () => {
  it('does not approve an invocation by default', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    expect(permissions.isApproved(invocation)).toBe(false);
  });

  it('approves the exact invocation', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    permissions.grant(invocation);

    expect(permissions.isApproved(invocation)).toBe(true);
  });

  it('does not reuse approval for a different tool', () => {
    const permissions = createPermissionGateway();

    const approvedInvocation = makeInvocation();

    const differentTool = makeInvocation({
      toolId: 'different.tool'
    });

    permissions.grant(approvedInvocation);

    expect(permissions.isApproved(approvedInvocation)).toBe(true);
    expect(permissions.isApproved(differentTool)).toBe(false);
  });

  it('does not reuse approval when arguments change', () => {
    const permissions = createPermissionGateway();

    const approvedInvocation = makeInvocation();

    const changedArguments = makeInvocation({
      arguments: {
        message: 'different action'
      }
    });

    permissions.grant(approvedInvocation);

    expect(permissions.isApproved(approvedInvocation)).toBe(true);
    expect(permissions.isApproved(changedArguments)).toBe(false);
  });

  it('does not reuse approval when invocation id changes', () => {
    const permissions = createPermissionGateway();

    const approvedInvocation = makeInvocation();

    const differentInvocation = makeInvocation({
      invocationId: 'invocation-002'
    });

    permissions.grant(approvedInvocation);

    expect(permissions.isApproved(approvedInvocation)).toBe(true);
    expect(permissions.isApproved(differentInvocation)).toBe(false);
  });

  it('consumes an approval exactly once', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    permissions.grant(invocation);

    expect(permissions.consume(invocation)).toBe(true);
    expect(permissions.consume(invocation)).toBe(false);
    expect(permissions.isApproved(invocation)).toBe(false);
  });

  it('revoke removes an existing approval', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    permissions.grant(invocation);

    expect(permissions.isApproved(invocation)).toBe(true);

    permissions.revoke(invocation);

    expect(permissions.isApproved(invocation)).toBe(false);
    expect(permissions.consume(invocation)).toBe(false);
  });

  it('requires approval before executing a RED tool', async () => {
    const { runner } = makeRedRunner();

    const implementation = vi.fn(async () => ({
      executed: true
    }));

    runner.registerImplementation('test.red', implementation);

    const invocation = makeInvocation();

    await expect(runner.run(invocation)).rejects.toMatchObject({
      code: 'approval_required'
    });

    expect(implementation).not.toHaveBeenCalled();
  });

  it('executes an approved RED tool exactly once', async () => {
    const { runner, permissions } = makeRedRunner();

    const implementation = vi.fn(async () => ({
      executed: true
    }));

    runner.registerImplementation('test.red', implementation);

    const invocation = makeInvocation();

    permissions.grant(invocation);

    const firstResult = await runner.run(invocation);

    expect(firstResult.success).toBe(true);
    expect(firstResult.data).toEqual({
      executed: true
    });
    expect(implementation).toHaveBeenCalledTimes(1);

    await expect(runner.run(invocation)).rejects.toMatchObject({
      code: 'approval_required'
    });

    expect(implementation).toHaveBeenCalledTimes(1);
  });

  it('does not execute when approval is revoked', async () => {
    const { runner, permissions } = makeRedRunner();

    const implementation = vi.fn(async () => ({
      executed: true
    }));

    runner.registerImplementation('test.red', implementation);

    const invocation = makeInvocation();

    permissions.grant(invocation);
    permissions.revoke(invocation);

    await expect(runner.run(invocation)).rejects.toMatchObject({
      code: 'approval_required'
    });

    expect(implementation).not.toHaveBeenCalled();
  });

  it('does not allow a changed invocation to use another invocation approval', async () => {
    const { runner, permissions } = makeRedRunner();

    const implementation = vi.fn(async () => ({
      executed: true
    }));

    runner.registerImplementation('test.red', implementation);

    const approvedInvocation = makeInvocation();

    const changedInvocation = makeInvocation({
      arguments: {
        message: 'unauthorized changed action'
      }
    });

    permissions.grant(approvedInvocation);

    await expect(runner.run(changedInvocation)).rejects.toMatchObject({
      code: 'approval_required'
    });

    expect(implementation).not.toHaveBeenCalled();
    expect(permissions.isApproved(approvedInvocation)).toBe(true);
  });

  it('never allows approval to override a BLOCKED policy', async () => {
    const registry = createToolRegistry();
    const policy = createPolicyGateway();
    const permissions = createPermissionGateway();
    const capabilityTokens = createCapabilityService();
    const audit = createAuditService();

    const blockedTool: ToolDefinition = {
      id: 'finance.transfer',
      name: 'Finance Transfer',
      description: 'Blocked financial transfer capability.',
      riskClassification: 'BLOCKED',
      inputSchema: {
        type: 'object',
        properties: {
          amount: {
            type: 'number'
          }
        },
        required: ['amount']
      },
      outputDescription: 'No execution is permitted.'
    };

    registry.register(blockedTool);

    const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

    const implementation = vi.fn(async () => ({
      transferred: true
    }));

    runner.registerImplementation('finance.transfer', implementation);

    const invocation: ToolInvocation = {
      invocationId: 'finance-invocation-001',
      toolId: 'finance.transfer',
      arguments: {
        amount: 100
      }
    };

    permissions.grant(invocation);

    await expect(runner.run(invocation)).rejects.toMatchObject({
      code: 'policy_blocked'
    });

    expect(implementation).not.toHaveBeenCalled();

    /*
     * BLOCKED policy rejection happens before approval consumption.
     * Therefore the approval remains stored but cannot override policy.
     */
    expect(permissions.isApproved(invocation)).toBe(true);
  });

  it('keeps approval state application-controlled', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    const modelLikeData = {
      approved: true
    };

    /*
     * A model-generated "approved" field has no authority over the
     * PermissionGateway.
     */
    expect(modelLikeData.approved).toBe(true);
    expect(permissions.isApproved(invocation)).toBe(false);

    permissions.grant(invocation);

    expect(permissions.isApproved(invocation)).toBe(true);
  });

  it('binds approval to canonicalized arguments', () => {
    const permissions = createPermissionGateway();

    const firstInvocation = makeInvocation({
      arguments: {
        first: 'one',
        second: 'two'
      }
    });

    const sameArgumentsDifferentOrder = makeInvocation({
      arguments: {
        second: 'two',
        first: 'one'
      }
    });

    permissions.grant(firstInvocation);

    expect(permissions.isApproved(sameArgumentsDifferentOrder)).toBe(true);
  });

  it('does not let a legacy invocationId-only grant authorize a real ToolInvocation', () => {
    const permissions = createPermissionGateway();
    const invocation = makeInvocation();

    /*
     * Granting by the legacy string overload must stay isolated from the
     * exact-invocation key space - it must not authorize any ToolInvocation
     * that merely shares the same invocationId, regardless of toolId or
     * arguments.
     */
    permissions.grant(invocation.invocationId);

    expect(permissions.isApproved(invocation)).toBe(false);
    expect(permissions.consume(invocation)).toBe(false);
  });

  it('does not expose raw arguments through approval state', () => {
    const permissions = createPermissionGateway();

    const invocation = makeInvocation({
      arguments: {
        secretLikeValue: 'do-not-store-this'
      }
    });

    permissions.grant(invocation);

    expect(permissions.isApproved(invocation)).toBe(true);

    const serialized = JSON.stringify(permissions);

    expect(serialized).not.toContain('do-not-store-this');
  });
});
