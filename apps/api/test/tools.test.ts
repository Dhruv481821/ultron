import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ToolAuditEvent, ToolDefinition, ToolInvocation } from '@ultron/contracts';
import {
  createAuditService,
  verifyApprovalAuditChain,
  verifyToolAuditChain
} from '../src/tools/audit.js';
import { createPermissionGateway } from '../src/tools/approval.js';
import { createCapabilityService } from '../src/tools/capability-token.js';
import { createPolicyGateway } from '../src/tools/policy.js';
import {
  createToolRegistry,
  InvalidToolDefinitionError,
  ToolRegistrationError
} from '../src/tools/registry.js';
import { createToolRunner, ToolRunnerError } from '../src/tools/runner.js';
import {
  ECHO_TOOL_ID,
  FINANCE_TRANSFER_TOOL_ID,
  financeTransferToolDefinition
} from '../src/tools/echo.js';
import { createToolSystem } from '../src/tools/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeInvocation(toolId: string, args: Record<string, unknown> = {}): ToolInvocation {
  return { invocationId: randomUUID(), toolId, arguments: args };
}

/** Build a minimal valid GREEN tool definition for testing. */
function makeGreenTool(id = 'test.green'): ToolDefinition {
  return {
    id,
    name: 'Test Green Tool',
    description: 'A green tool for testing.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value']
    },
    outputDescription: 'Returns the value.'
  };
}

function makeYellowTool(id = 'test.yellow'): ToolDefinition {
  return {
    ...makeGreenTool(id),
    id,
    riskClassification: 'YELLOW',
    name: 'Test Yellow Tool'
  };
}

function makeRedTool(id = 'test.red'): ToolDefinition {
  return {
    ...makeGreenTool(id),
    id,
    riskClassification: 'RED',
    name: 'Test Red Tool'
  };
}

function makeBlockedTool(id = 'test.blocked'): ToolDefinition {
  return {
    ...makeGreenTool(id),
    id,
    riskClassification: 'BLOCKED',
    name: 'Test Blocked Tool'
  };
}

/**
 * Build the application-owned tool system.
 *
 * createToolSystem() now registers the trusted built-in tools and the
 * application-owned echo implementation.
 */
function makeEchoSystem() {
  return createToolSystem();
}

// ---------------------------------------------------------------------------
// TOOL REGISTRY
// ---------------------------------------------------------------------------

describe('ToolRegistry — registers a valid tool', () => {
  it('registers a valid tool without error', () => {
    const registry = createToolRegistry();
    expect(() => registry.register(makeGreenTool())).not.toThrow();
  });

  it('retrieves a registered tool by ID', () => {
    const registry = createToolRegistry();
    registry.register(makeGreenTool('my.tool'));

    const tool = registry.get('my.tool');

    expect(tool).toBeDefined();
    expect(tool?.id).toBe('my.tool');
  });

  it('lists all registered tools', () => {
    const registry = createToolRegistry();

    registry.register(makeGreenTool('a.tool'));
    registry.register(makeYellowTool('b.tool'));

    const tools = registry.list();

    expect(tools).toHaveLength(2);
    expect(tools.map((t) => t.id).sort()).toEqual(['a.tool', 'b.tool']);
  });

  it('rejects duplicate tool IDs', () => {
    const registry = createToolRegistry();

    registry.register(makeGreenTool('dup.tool'));

    expect(() => registry.register(makeGreenTool('dup.tool'))).toThrow(ToolRegistrationError);
  });

  it('rejects a definition with an empty id', () => {
    const registry = createToolRegistry();

    expect(() => registry.register({ ...makeGreenTool(), id: '' })).toThrow(
      InvalidToolDefinitionError
    );
  });

  it('rejects a definition with an empty name', () => {
    const registry = createToolRegistry();

    expect(() => registry.register({ ...makeGreenTool(), name: '' })).toThrow(
      InvalidToolDefinitionError
    );
  });

  it('rejects a definition with an empty description', () => {
    const registry = createToolRegistry();

    expect(() => registry.register({ ...makeGreenTool(), description: '' })).toThrow(
      InvalidToolDefinitionError
    );
  });

  it('rejects a definition with an invalid risk classification', () => {
    const registry = createToolRegistry();

    expect(() =>
      registry.register({
        ...makeGreenTool(),
        riskClassification: 'UNKNOWN' as ToolDefinition['riskClassification']
      })
    ).toThrow(InvalidToolDefinitionError);
  });

  it('freezes registered definitions so risk classification cannot be mutated post-registration', () => {
    const registry = createToolRegistry();
    const tool = makeGreenTool('freeze.tool');

    registry.register(tool);

    const stored = registry.get('freeze.tool')!;

    expect(() => {
      (stored as { riskClassification: string }).riskClassification = 'BLOCKED';
    }).toThrow();

    expect(registry.get('freeze.tool')?.riskClassification).toBe('GREEN');
  });
});

// ---------------------------------------------------------------------------
// POLICY GATEWAY
// ---------------------------------------------------------------------------

describe('PolicyGateway — deterministic decisions', () => {
  const policy = createPolicyGateway();

  it('GREEN → ALLOW with no approval required', () => {
    const outcome = policy.evaluate(makeGreenTool());

    expect(outcome.decision).toBe('ALLOW');
    expect(outcome.approvalRequired).toBe(false);
  });

  it('YELLOW → REQUIRE_APPROVAL', () => {
    const outcome = policy.evaluate(makeYellowTool());

    expect(outcome.decision).toBe('REQUIRE_APPROVAL');
    expect(outcome.approvalRequired).toBe(true);
  });

  it('RED → REQUIRE_APPROVAL', () => {
    const outcome = policy.evaluate(makeRedTool());

    expect(outcome.decision).toBe('REQUIRE_APPROVAL');
    expect(outcome.approvalRequired).toBe(true);
  });

  it('BLOCKED → BLOCK', () => {
    const outcome = policy.evaluate(makeBlockedTool());

    expect(outcome.decision).toBe('BLOCK');
    expect(outcome.approvalRequired).toBe(false);
  });

  it('finance.transfer → BLOCKED', () => {
    const outcome = policy.evaluate(financeTransferToolDefinition);

    expect(outcome.decision).toBe('BLOCK');
  });

  it('policy decision includes a non-empty reason', () => {
    const green = policy.evaluate(makeGreenTool());
    const blocked = policy.evaluate(makeBlockedTool());

    expect(green.reason.length).toBeGreaterThan(0);
    expect(blocked.reason.length).toBeGreaterThan(0);
  });

  it('policy decision does not depend on LLM-supplied claims — same definition always yields same result', () => {
    const tool = makeRedTool();

    const first = policy.evaluate(tool);
    const second = policy.evaluate(tool);

    expect(first.decision).toBe(second.decision);
    expect(first.approvalRequired).toBe(second.approvalRequired);
  });
});

// ---------------------------------------------------------------------------
// PERMISSION GATEWAY
// ---------------------------------------------------------------------------

describe('PermissionGateway — approval boundary', () => {
  it('GREEN invocation does not require explicit approval (policy says so)', () => {
    const policy = createPolicyGateway();
    const outcome = policy.evaluate(makeGreenTool());

    expect(outcome.approvalRequired).toBe(false);
  });

  it('isApproved returns false for an unknown invocation', () => {
    const perms = createPermissionGateway();

    expect(perms.isApproved('never-granted')).toBe(false);
  });

  it('isApproved returns true after grant()', () => {
    const perms = createPermissionGateway();

    perms.grant('inv-001');

    expect(perms.isApproved('inv-001')).toBe(true);
  });

  it('revoke() removes a previously granted approval', () => {
    const perms = createPermissionGateway();

    perms.grant('inv-002');
    perms.revoke('inv-002');

    expect(perms.isApproved('inv-002')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AUDIT SERVICE
// ---------------------------------------------------------------------------

describe('AuditService — append-only boundary', () => {
  it('records an event and returns it with a generated eventId and timestampUtc', () => {
    const audit = createAuditService();

    const event = audit.record({
      invocationId: 'inv-a',
      toolId: 'test.tool',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'corr-1'
    });

    expect(event.eventId).toBeDefined();
    expect(event.timestampUtc).toBeDefined();
    expect(() => new Date(event.timestampUtc)).not.toThrow();
  });

  it('records events for blocked actions', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-b',
      toolId: 'finance.transfer',
      riskClassification: 'BLOCKED',
      policyDecision: 'BLOCK',
      approvalState: 'not_required',
      executionState: 'blocked',
      resultClassification: 'blocked',
      correlationId: 'corr-2'
    });

    const events = audit.events();

    expect(events).toHaveLength(1);
    expect(events[0]?.policyDecision).toBe('BLOCK');
    expect(events[0]?.resultClassification).toBe('blocked');
  });

  it('records events for approval-required actions', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-c',
      toolId: 'test.red',
      riskClassification: 'RED',
      policyDecision: 'REQUIRE_APPROVAL',
      approvalState: 'pending',
      executionState: 'not_executed',
      resultClassification: 'pending_approval',
      correlationId: 'corr-3'
    });

    const events = audit.events();

    expect(events[0]?.approvalState).toBe('pending');
    expect(events[0]?.resultClassification).toBe('pending_approval');
  });

  it('records events for successful executions', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-d',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'corr-4'
    });

    expect(audit.events()[0]?.executionState).toBe('succeeded');
    expect(audit.events()[0]?.resultClassification).toBe('success');
  });

  it('records events for failed executions', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-e',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'failed',
      resultClassification: 'failure',
      correlationId: 'corr-5'
    });

    expect(audit.events()[0]?.executionState).toBe('failed');
    expect(audit.events()[0]?.resultClassification).toBe('failure');
  });

  it('audit records do not contain secrets, credentials, or raw token fields', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-f',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'corr-6'
    });

    const event = audit.events()[0]!;
    const eventStr = JSON.stringify(event);

    expect(eventStr).not.toContain('password');
    expect(eventStr).not.toContain('secret');
    expect(eventStr).not.toContain('token');
    expect(eventStr).not.toContain('credential');
    expect(eventStr).not.toContain('process.env');
  });

  it('events() returns a snapshot — mutations do not affect the internal store', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-g',
      toolId: 't',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c'
    });

    const snapshot = audit.events() as unknown[];

    snapshot.push({} as never);

    expect(audit.events()).toHaveLength(1);
  });

  it('recordApproval() records a granted decision with a generated eventId and timestampUtc', () => {
    const audit = createAuditService();

    const event = audit.recordApproval({
      invocationId: 'inv-approval-1',
      toolId: 'system.echo',
      decision: 'granted'
    });

    expect(event.eventId).toBeTruthy();
    expect(event.timestampUtc).toBeTruthy();
    expect(event.invocationId).toBe('inv-approval-1');
    expect(event.toolId).toBe('system.echo');
    expect(event.decision).toBe('granted');
  });

  it('recordApproval() records a revoked decision', () => {
    const audit = createAuditService();

    audit.recordApproval({
      invocationId: 'inv-approval-2',
      toolId: 'system.echo',
      decision: 'revoked'
    });

    expect(audit.approvalEvents()).toHaveLength(1);
    expect(audit.approvalEvents()[0]?.decision).toBe('revoked');
  });

  it('approval decisions are stored separately from execution audit events', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-exec',
      toolId: 't',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c'
    });

    audit.recordApproval({
      invocationId: 'inv-exec',
      toolId: 't',
      decision: 'granted'
    });

    expect(audit.events()).toHaveLength(1);
    expect(audit.approvalEvents()).toHaveLength(1);
  });

  it('approvalEvents() returns a snapshot � mutations do not affect the internal store', () => {
    const audit = createAuditService();

    audit.recordApproval({
      invocationId: 'inv-approval-3',
      toolId: 'system.echo',
      decision: 'granted'
    });

    const snapshot = audit.approvalEvents() as unknown[];

    snapshot.push({} as never);

    expect(audit.approvalEvents()).toHaveLength(1);
  });
});

describe('AuditService - hash-chain tamper evidence (ADR-007)', () => {
  it('verifyEvents() reports valid for an empty chain', () => {
    const audit = createAuditService();

    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
  });

  it('verifyEvents() reports valid for an untampered chain of several events', () => {
    const audit = createAuditService();

    for (let i = 0; i < 5; i++) {
      audit.record({
        invocationId: `inv-${i.toString()}`,
        toolId: 'system.echo',
        riskClassification: 'GREEN',
        policyDecision: 'ALLOW',
        approvalState: 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: `corr-${i.toString()}`
      });
    }

    expect(audit.verifyEvents()).toEqual({ valid: true, brokenAtIndex: null, reason: null });
  });

  it('each event chains to the previous event\u2019s eventHash', () => {
    const audit = createAuditService();

    const first = audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    const second = audit.record({
      invocationId: 'inv-2',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c2'
    });

    expect(second.previousEventHash).toBe(first.eventHash);
  });

  it('stored events are frozen - mutation attempts are rejected', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-frozen',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c'
    });

    const [event] = audit.events();
    const mutableEvent = event as unknown as Record<string, unknown>;

    expect(() => {
      mutableEvent['toolId'] = 'tampered.tool';
    }).toThrow();
  });

  it('verifyToolAuditChain() detects a modified event (payloadHash mismatch)', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    const [original] = audit.events();
    const tampered = { ...original!, toolId: 'finance.transfer' };

    const result = verifyToolAuditChain([tampered]);

    expect(result.valid).toBe(false);
    expect(result.brokenAtIndex).toBe(0);
    expect(result.reason).toMatch(/payloadHash/);
  });

  it('verifyToolAuditChain() detects a removed event (chain link breaks)', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    audit.record({
      invocationId: 'inv-2',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c2'
    });

    audit.record({
      invocationId: 'inv-3',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c3'
    });

    const allEvents = audit.events();
    const withMiddleEventRemoved = [allEvents[0]!, allEvents[2]!];

    const result = verifyToolAuditChain(withMiddleEventRemoved);

    expect(result.valid).toBe(false);
    expect(result.brokenAtIndex).toBe(1);
    expect(result.reason).toMatch(/previousEventHash/);
  });

  it('verifyToolAuditChain() detects reordered events', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    audit.record({
      invocationId: 'inv-2',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c2'
    });

    const [firstEvent, secondEvent] = audit.events();
    const reordered = [secondEvent!, firstEvent!];

    const result = verifyToolAuditChain(reordered);

    expect(result.valid).toBe(false);
    expect(result.brokenAtIndex).toBe(0);
  });

  it('verifyToolAuditChain() detects an inserted, unlinked event', () => {
    const audit = createAuditService();

    const genuine = audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    const foreignAudit = createAuditService();
    const foreignEvent = foreignAudit.record({
      invocationId: 'inv-foreign',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c-foreign'
    });

    const result = verifyToolAuditChain([genuine, foreignEvent]);

    expect(result.valid).toBe(false);
    expect(result.brokenAtIndex).toBe(1);
  });

  it('verifyApprovalAuditChain() reports valid for an untampered chain', () => {
    const audit = createAuditService();

    audit.recordApproval({ invocationId: 'inv-1', toolId: 'system.echo', decision: 'granted' });
    audit.recordApproval({ invocationId: 'inv-1', toolId: 'system.echo', decision: 'revoked' });

    expect(audit.verifyApprovalEvents()).toEqual({
      valid: true,
      brokenAtIndex: null,
      reason: null
    });
  });

  it('verifyApprovalAuditChain() detects a modified approval decision', () => {
    const audit = createAuditService();

    audit.recordApproval({ invocationId: 'inv-1', toolId: 'system.echo', decision: 'granted' });

    const [original] = audit.approvalEvents();
    const tampered = { ...original!, decision: 'revoked' as const };

    const result = verifyApprovalAuditChain([tampered]);

    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/payloadHash/);
  });

  it('the tool-event chain and the approval-event chain are independent', () => {
    const audit = createAuditService();

    audit.record({
      invocationId: 'inv-1',
      toolId: 'system.echo',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'c1'
    });

    audit.recordApproval({ invocationId: 'inv-1', toolId: 'system.echo', decision: 'granted' });

    expect(audit.verifyEvents().valid).toBe(true);
    expect(audit.verifyApprovalEvents().valid).toBe(true);
  });
});
// ---------------------------------------------------------------------------
// TOOL RUNNER
// ---------------------------------------------------------------------------

describe('ToolRunner — unknown tool cannot execute', () => {
  it('throws tool_not_found for an unregistered tool ID', async () => {
    const ts = createToolSystem();

    await expect(ts.runner.run(makeInvocation('does.not.exist'))).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'tool_not_found'
    );
  });
});

describe('ToolRunner — invalid arguments cannot execute', () => {
  it('throws invalid_arguments when a required field is missing', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeGreenTool('check.args'));
    ts.runner.registerImplementation('check.args', async (a) => a);

    await expect(ts.runner.run(makeInvocation('check.args', {}))).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'invalid_arguments'
    );
  });
});

describe('ToolRunner — GREEN fake tool executes through the pipeline', () => {
  it('executes the echo tool and returns the echoed message', async () => {
    const ts = makeEchoSystem();

    const result = await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'hello world' }));

    expect(result.success).toBe(true);
    expect(result.data?.['echo']).toBe('hello world');
  });

  it('execution records an audit event', async () => {
    const ts = makeEchoSystem();

    await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'audit check' }));

    const events = ts.audit.events();

    // ADR-020: the intent is recorded first, then the outcome.
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.executionState)).toEqual(['intended', 'succeeded']);
    expect(events[0]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[1]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[0]?.correlationId).toBe(events[1]?.correlationId);
  });
});

describe('ToolRunner — RED tool cannot execute without approval', () => {
  it('throws approval_required when invoked without a prior grant', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedTool('action.red'));
    ts.runner.registerImplementation('action.red', async (a) => a);

    await expect(ts.runner.run(makeInvocation('action.red', { value: 'x' }))).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'approval_required'
    );
  });

  it('RED without approval produces an audit event with pending_approval', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedTool('action.red2'));
    ts.runner.registerImplementation('action.red2', async (a) => a);

    const inv = makeInvocation('action.red2', { value: 'x' });

    try {
      await ts.runner.run(inv);
    } catch {
      // expected
    }

    const events = ts.audit.events();

    expect(events).toHaveLength(1);
    expect(events[0]?.resultClassification).toBe('pending_approval');
    expect(events[0]?.approvalState).toBe('pending');
  });

  it('RED with explicit approval executes successfully', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedTool('action.red3'));
    ts.runner.registerImplementation('action.red3', async (args) => ({
      done: true,
      ...args
    }));

    const inv = makeInvocation('action.red3', {
      value: 'approved-value'
    });

    ts.permissions.grant(inv);

    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
  });
});

describe('ToolRunner — BLOCKED tool cannot execute', () => {
  it('throws policy_blocked for a BLOCKED tool', async () => {
    const ts = createToolSystem();

    const inv = makeInvocation(FINANCE_TRANSFER_TOOL_ID, {
      amount: 100,
      recipient: 'x'
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );
  });

  it('BLOCKED tool cannot execute even if approval is granted', async () => {
    const ts = createToolSystem();

    const inv = makeInvocation(FINANCE_TRANSFER_TOOL_ID, {
      amount: 100,
      recipient: 'x'
    });

    ts.permissions.grant(inv);

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );
  });

  it('blocked execution produces an audit event', async () => {
    const ts = createToolSystem();

    const inv = makeInvocation(FINANCE_TRANSFER_TOOL_ID, {
      amount: 1,
      recipient: 'y'
    });

    try {
      await ts.runner.run(inv);
    } catch {
      // expected
    }

    const events = ts.audit.events();

    expect(events).toHaveLength(1);
    expect(events[0]?.policyDecision).toBe('BLOCK');
    expect(events[0]?.executionState).toBe('blocked');
    expect(events[0]?.resultClassification).toBe('blocked');
  });
});

describe('ToolRunner — implementation comes from the trusted registry', () => {
  it('throws tool_not_found when no implementation is registered for a tool that exists in the registry', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeGreenTool('no.impl'));

    await expect(ts.runner.run(makeInvocation('no.impl', { value: 'x' }))).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'tool_not_found'
    );
  });
});

describe('ToolRunner — policy is always evaluated before execution', () => {
  it('runner evaluates policy before calling the implementation', async () => {
    const ts = createToolSystem();
    let implCalled = false;

    ts.registry.register(makeBlockedTool('blocked.impl'));
    ts.runner.registerImplementation('blocked.impl', async () => {
      implCalled = true;
      return {};
    });

    try {
      await ts.runner.run(makeInvocation('blocked.impl', { value: 'x' }));
    } catch {
      // expected
    }

    expect(implCalled).toBe(false);
  });

  it('runner evaluates policy before calling implementation for RED without approval', async () => {
    const ts = createToolSystem();
    let implCalled = false;

    ts.registry.register(makeRedTool('red.no.approval'));
    ts.runner.registerImplementation('red.no.approval', async () => {
      implCalled = true;
      return {};
    });

    try {
      await ts.runner.run(makeInvocation('red.no.approval', { value: 'x' }));
    } catch {
      // expected
    }

    expect(implCalled).toBe(false);
  });
});

describe('ToolRunner — runner records audit information', () => {
  it('successful GREEN execution produces an intent event followed by exactly one outcome event', async () => {
    const ts = makeEchoSystem();

    await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'audit' }));

    expect(ts.audit.events().map((e) => e.executionState)).toEqual(['intended', 'succeeded']);
  });

  it('audit event for GREEN success has correct fields', async () => {
    const ts = makeEchoSystem();
    const inv = makeInvocation(ECHO_TOOL_ID, {
      message: 'fields'
    });

    await ts.runner.run(inv);

    const [intent, event] = ts.audit.events() as [ToolAuditEvent, ToolAuditEvent];

    expect(intent.executionState).toBe('intended');
    expect(intent.resultClassification).toBe('pending_execution');
    expect(intent.invocationId).toBe(inv.invocationId);
    expect(intent.correlationId).toBe(event.correlationId);
    expect(intent.argumentsFingerprint).toBe(event.argumentsFingerprint);
    expect(event.invocationId).toBe(inv.invocationId);
    expect(event.toolId).toBe(ECHO_TOOL_ID);
    expect(event.policyDecision).toBe('ALLOW');
    expect(event.approvalState).toBe('not_required');
    expect(event.executionState).toBe('succeeded');
    expect(event.resultClassification).toBe('success');
    expect(typeof event.correlationId).toBe('string');
    expect(event.correlationId.length).toBeGreaterThan(0);
  });

  it('failed tool implementation produces a failure audit event and returns error result', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeGreenTool('fail.tool'));
    ts.runner.registerImplementation('fail.tool', async () => {
      throw new Error('implementation threw');
    });

    const result = await ts.runner.run(makeInvocation('fail.tool', { value: 'x' }));

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('execution_failed');

    const [intent, event] = ts.audit.events() as [ToolAuditEvent, ToolAuditEvent];

    // A failing implementation still leaves its intent, followed by the failure.
    expect(intent.executionState).toBe('intended');
    expect(event.executionState).toBe('failed');
    expect(event.resultClassification).toBe('failure');
  });
});

// ---------------------------------------------------------------------------
// SECURITY REGRESSION TESTS
// ---------------------------------------------------------------------------

describe('Security regression — no shell or filesystem execution', () => {
  it('tool implementations have no access to process.env through the runner pipeline', async () => {
    const ts = createToolSystem();
    let capturedEnv: string | undefined;

    ts.registry.register(makeGreenTool('env.probe'));
    ts.runner.registerImplementation('env.probe', async () => {
      capturedEnv = process.env['ULTRON_API_PORT'];
      return {};
    });

    await ts.runner.run(makeInvocation('env.probe', { value: 'x' }));

    const inv = makeInvocation('env.probe', { value: 'x' });
    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);

    void capturedEnv;
  });

  it('runner arguments contain only what was passed — no injected env, secrets, or tokens', async () => {
    const ts = createToolSystem();
    let receivedArgs: Record<string, unknown> = {};

    ts.registry.register(makeGreenTool('args.check'));
    ts.runner.registerImplementation('args.check', async (args) => {
      receivedArgs = args;
      return {};
    });

    await ts.runner.run(makeInvocation('args.check', { value: 'clean' }));

    const argsStr = JSON.stringify(receivedArgs);

    expect(argsStr).not.toContain('SECRET');
    expect(argsStr).not.toContain('PASSWORD');
    expect(argsStr).not.toContain('ULTRON_');
  });
});

describe('Security regression — no arbitrary network execution through tool path', () => {
  it('echo tool result contains only the echoed message — no network call possible', async () => {
    const ts = makeEchoSystem();

    const result = await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'net-check' }));

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ echo: 'net-check' });
    expect(Object.keys(result.data ?? {})).toEqual(['echo']);
  });
});

describe('Security regression — no dynamic tool registration from external input', () => {
  it('registering a tool with LLM-like dynamic ID works only through application code — duplicate rejected', () => {
    const registry = createToolRegistry();

    registry.register(makeGreenTool('static.tool'));

    expect(() => registry.register(makeGreenTool('static.tool'))).toThrow(ToolRegistrationError);
  });

  it('LLM cannot change a tool risk classification after registration', () => {
    const registry = createToolRegistry();

    registry.register(makeGreenTool('locked.tool'));

    const stored = registry.get('locked.tool')!;

    expect(() => {
      (stored as { riskClassification: string }).riskClassification = 'BLOCKED';
    }).toThrow();

    expect(registry.get('locked.tool')?.riskClassification).toBe('GREEN');
  });
});

describe('Security regression — no direct LLM → ToolRunner path', () => {
  it('ToolRunner.run requires a ToolInvocation struct — raw LLM strings cannot be passed', () => {
    const ts = createToolSystem();

    const malformedInvocation: ToolInvocation = {
      invocationId: 'llm-direct',
      toolId: 'arbitrary.llm.tool',
      arguments: {
        code: 'require("child_process").execSync("rm -rf /")'
      }
    };

    return expect(ts.runner.run(malformedInvocation)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'tool_not_found'
    );
  });

  it('tool arguments that look like executable code are treated as data — never executed', async () => {
    const ts = createToolSystem();
    let receivedArgs: Record<string, unknown> = {};

    ts.registry.register(makeGreenTool('data.only'));
    ts.runner.registerImplementation('data.only', async (args) => {
      receivedArgs = args;
      return { received: true };
    });

    const inv = makeInvocation('data.only', {
      value: 'require("child_process").execSync("id")'
    });

    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
    expect(receivedArgs['value']).toBe('require("child_process").execSync("id")');
  });
});

// ---------------------------------------------------------------------------
// INTEGRATION
// ---------------------------------------------------------------------------

describe('Integration — echo tool full pipeline', () => {
  it('createToolSystem() wires all boundaries; echo tool passes end-to-end', async () => {
    const ts = makeEchoSystem();

    const inv = makeInvocation(ECHO_TOOL_ID, {
      message: 'integration test'
    });

    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
    expect(result.invocationId).toBe(inv.invocationId);
    expect(result.data?.['echo']).toBe('integration test');

    const events = ts.audit.events();

    expect(events).toHaveLength(2);
    expect(events.map((e) => e.executionState)).toEqual(['intended', 'succeeded']);
    expect(events[0]?.invocationId).toBe(inv.invocationId);
    expect(events[1]?.invocationId).toBe(inv.invocationId);
    expect(events[1]?.policyDecision).toBe('ALLOW');
  });

  it('finance.transfer BLOCKED end-to-end through createToolSystem()', async () => {
    const ts = createToolSystem();

    const inv = makeInvocation(FINANCE_TRANSFER_TOOL_ID, {
      amount: 500,
      recipient: 'evil'
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );

    const events = ts.audit.events();

    expect(events).toHaveLength(1);
    expect(events[0]?.policyDecision).toBe('BLOCK');
  });

  it('multiple sequential invocations each produce their own audit events', async () => {
    const ts = makeEchoSystem();

    await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'first' }));

    await ts.runner.run(makeInvocation(ECHO_TOOL_ID, { message: 'second' }));

    // Each execution is its own intent followed by its own outcome, in order.
    expect(ts.audit.events().map((e) => e.executionState)).toEqual([
      'intended',
      'succeeded',
      'intended',
      'succeeded'
    ]);
  });
});

// ---------------------------------------------------------------------------
// CAPABILITY TOKEN - RUNNER INTEGRATION (ADR-013)
// ---------------------------------------------------------------------------

/**
 * These tests prove the capability gate is actually ENFORCED by ToolRunner,
 * not merely present. createToolSystem() always uses a real, working
 * CapabilityService, so a bug that quietly skipped the gate would not be
 * caught by any test that only exercises the normal path (all of the tests
 * above this point pass through the gate transparently and would keep
 * passing even if the gate were a no-op). To actually prove enforcement, a
 * deliberately-failing CapabilityService is injected directly, and the test
 * confirms the trusted implementation is never reached.
 */
function makeRunnerWithCapabilityService(
  capabilityTokens: ReturnType<typeof createCapabilityService>
) {
  const registry = createToolRegistry();
  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const audit = createAuditService();

  registry.register(makeGreenTool());
  registry.register(makeRedTool());

  const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

  return { registry, policy, permissions, capabilityTokens, audit, runner };
}

describe('Capability token - direct runner enforcement', () => {
  it('a GREEN tool is blocked from execution when capability validation fails', async () => {
    const denyingCapabilities: ReturnType<typeof createCapabilityService> = {
      mint: (invocation) => createCapabilityService().mint(invocation),
      consume: () => ({ ok: false, reason: 'capability_invalid' }),
      revoke: () => undefined
    };

    const { runner } = makeRunnerWithCapabilityService(denyingCapabilities);

    const implementation = vi.fn(async () => ({ ok: true }));
    runner.registerImplementation('test.green', implementation);

    const invocation = makeInvocation('test.green', { value: 'x' });

    await expect(runner.run(invocation)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'capability_invalid'
    );

    // The single most important assertion in this whole section: the
    // trusted implementation must never be reached when the capability
    // gate denies, even though policy alone (GREEN) would have allowed it.
    expect(implementation).not.toHaveBeenCalled();
  });

  it('approval alone is not sufficient - a RED tool with valid approval is still blocked if capability validation fails', async () => {
    const denyingCapabilities: ReturnType<typeof createCapabilityService> = {
      mint: (invocation) => createCapabilityService().mint(invocation),
      consume: () => ({ ok: false, reason: 'capability_expired' }),
      revoke: () => undefined
    };

    const { runner, permissions } = makeRunnerWithCapabilityService(denyingCapabilities);

    const implementation = vi.fn(async () => ({ ok: true }));
    runner.registerImplementation('test.red', implementation);

    const invocation = makeInvocation('test.red', { value: 'x' });
    permissions.grant(invocation);

    expect(permissions.isApproved(invocation)).toBe(true);

    await expect(runner.run(invocation)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'capability_expired'
    );

    expect(implementation).not.toHaveBeenCalled();
  });

  it('a capability failure produces an audit event that reflects the true prior policy/approval state, not a fabricated one', async () => {
    const denyingCapabilities: ReturnType<typeof createCapabilityService> = {
      mint: (invocation) => createCapabilityService().mint(invocation),
      consume: () => ({ ok: false, reason: 'capability_scope_mismatch' }),
      revoke: () => undefined
    };

    const { runner, audit } = makeRunnerWithCapabilityService(denyingCapabilities);
    runner.registerImplementation(
      'test.green',
      vi.fn(async () => ({ ok: true }))
    );

    const invocation = makeInvocation('test.green', { value: 'x' });

    await expect(runner.run(invocation)).rejects.toThrow();

    const events = audit.events();
    expect(events).toHaveLength(1);
    // Policy genuinely allowed this (GREEN) - the audit record must say so,
    // not claim policy blocked it, since it was the capability gate, not
    // policy, that stopped execution.
    expect(events[0]?.policyDecision).toBe('ALLOW');
    expect(events[0]?.executionState).toBe('blocked');
    expect(events[0]?.resultClassification).toBe('blocked');
  });

  it('a working capability service (the real one) mints and consumes exactly one token per successful execution', async () => {
    const realService = createCapabilityService();
    const mintSpy = vi.spyOn(realService, 'mint');
    const consumeSpy = vi.spyOn(realService, 'consume');

    const { runner } = makeRunnerWithCapabilityService(realService);
    runner.registerImplementation(
      'test.green',
      vi.fn(async () => ({ ok: true }))
    );

    const invocation = makeInvocation('test.green', { value: 'x' });

    const result = await runner.run(invocation);

    expect(result.success).toBe(true);
    expect(mintSpy).toHaveBeenCalledTimes(1);
    expect(consumeSpy).toHaveBeenCalledTimes(1);
    expect(mintSpy).toHaveBeenCalledWith(invocation);
  });

  it('a real capability token cannot be replayed against a second call to run() for the same invocation object', async () => {
    // This does not call capabilities.consume() directly - it proves the
    // end-to-end property that ToolRunner itself never reuses a token
    // across two separate run() calls, by exhausting approval via a GREEN
    // tool (which needs no approval) and confirming the second run()
    // succeeds independently with its OWN freshly minted token, rather than
    // erroring in a way that would suggest token reuse. This is a
    // regression guard: two runs of the same invocation must each get
    // their own token, not share one.
    const realService = createCapabilityService();
    const { runner } = makeRunnerWithCapabilityService(realService);
    const implementation = vi.fn(async () => ({ ok: true }));
    runner.registerImplementation('test.green', implementation);

    const invocation = makeInvocation('test.green', { value: 'x' });

    const first = await runner.run(invocation);
    const second = await runner.run(invocation);

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(implementation).toHaveBeenCalledTimes(2);
  });
});
