import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolInvocation } from '@ultron/contracts';
import { createPermissionGateway } from '../src/tools/approval.js';
import { createAuditService } from '../src/tools/audit.js';
import { createCapabilityService } from '../src/tools/capability-token.js';
import { createPolicyGateway } from '../src/tools/policy.js';
import { createToolRegistry } from '../src/tools/registry.js';
import { createToolRunner, DEFAULT_TOOL_TIMEOUT_MS } from '../src/tools/runner.js';

function makeGreenTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    id: 'test.green',
    name: 'Test Green Tool',
    description: 'A green tool for testing.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value']
    },
    outputDescription: 'Returns the value.',
    ...overrides
  };
}

function makeInvocation(toolId: string, args: Record<string, unknown> = {}): ToolInvocation {
  return { invocationId: randomUUID(), toolId, arguments: args };
}

function makeRunner(definition: ToolDefinition) {
  const registry = createToolRegistry();
  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const capabilityTokens = createCapabilityService();
  const audit = createAuditService();

  registry.register(definition);

  const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

  return { registry, policy, permissions, capabilityTokens, audit, runner };
}

/** A "never resolves on its own" implementation, used to force a timeout. */
function makeHangingImplementation() {
  return () => new Promise<Record<string, unknown>>(() => undefined);
}

describe('ToolRunner - timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a well-behaved tool completes normally, well within its timeout', async () => {
    const definition = makeGreenTool({ timeoutMs: 5_000 });
    const { runner } = makeRunner(definition);

    runner.registerImplementation(definition.id, async () => ({ ok: true }));

    const result = await runner.run(makeInvocation(definition.id, { value: 'x' }));

    expect(result.success).toBe(true);
  });

  it('a hanging tool is cut off after its declared timeoutMs and reported as a timeout', async () => {
    const definition = makeGreenTool({ timeoutMs: 1_000 });
    const { runner, audit } = makeRunner(definition);

    runner.registerImplementation(definition.id, makeHangingImplementation());

    const invocation = makeInvocation(definition.id, { value: 'x' });
    const runPromise = runner.run(invocation);

    await vi.advanceTimersByTimeAsync(1_001);

    const result = await runPromise;

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('timeout');

    const events = audit.events();
    const last = events[events.length - 1];
    expect(last?.executionState).toBe('timed_out');
    expect(last?.resultClassification).toBe('timeout');
  });

  it('a hanging tool is NOT cut off before its timeout elapses', async () => {
    const definition = makeGreenTool({ timeoutMs: 5_000 });
    const { runner } = makeRunner(definition);

    runner.registerImplementation(definition.id, makeHangingImplementation());

    const invocation = makeInvocation(definition.id, { value: 'x' });
    const runPromise = runner.run(invocation);

    // Advance to just short of the deadline and confirm the promise has not
    // settled yet by racing it against a resolved sentinel.
    await vi.advanceTimersByTimeAsync(4_000);

    const sentinel = Symbol('not-yet-settled');
    const raceResult = await Promise.race([runPromise, Promise.resolve(sentinel)]);

    expect(raceResult).toBe(sentinel);

    // Let it actually finish so the test doesn't leave a dangling timer.
    await vi.advanceTimersByTimeAsync(1_001);
    await runPromise;
  });

  it('a ToolDefinition without timeoutMs uses DEFAULT_TOOL_TIMEOUT_MS', async () => {
    const definition = makeGreenTool(); // no timeoutMs override
    const { runner } = makeRunner(definition);

    runner.registerImplementation(definition.id, makeHangingImplementation());

    const invocation = makeInvocation(definition.id, { value: 'x' });
    const runPromise = runner.run(invocation);

    await vi.advanceTimersByTimeAsync(DEFAULT_TOOL_TIMEOUT_MS - 1);
    const sentinel = Symbol('not-yet-settled');
    const stillPending = await Promise.race([runPromise, Promise.resolve(sentinel)]);
    expect(stillPending).toBe(sentinel);

    await vi.advanceTimersByTimeAsync(2);
    const result = await runPromise;
    expect(result.errorCode).toBe('timeout');
  });

  it('a rejection from the timed-out implementation after the fact does not produce an unhandled promise rejection', async () => {
    const definition = makeGreenTool({ timeoutMs: 1_000 });
    const { runner } = makeRunner(definition);

    let rejectLate: (reason: unknown) => void = () => undefined;

    runner.registerImplementation(
      definition.id,
      () =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        })
    );

    const invocation = makeInvocation(definition.id, { value: 'x' });
    const runPromise = runner.run(invocation);

    await vi.advanceTimersByTimeAsync(1_001);
    const result = await runPromise;
    expect(result.errorCode).toBe('timeout');

    let unhandled: unknown;
    const onUnhandledRejection = (reason: unknown) => {
      unhandled = reason;
    };
    process.once('unhandledRejection', onUnhandledRejection);

    /*
     * The implementation's promise is still alive in the background (this
     * is cooperative cancellation, not a hard kill - see runner.ts's
     * ToolExecutionContext docstring). runner.ts attaches a silent catch to
     * it before the race even starts, so this late rejection must never
     * surface as a process-level unhandled rejection.
     */
    rejectLate(new Error('late failure, after the timeout was already reported'));

    // Flush microtasks so a real (unwanted) unhandledRejection would have
    // already fired by the time we assert.
    await Promise.resolve();
    await Promise.resolve();

    process.removeListener('unhandledRejection', onUnhandledRejection);

    expect(unhandled).toBeUndefined();
  });
});

describe('ToolRunner - cancellation', () => {
  it('a pre-aborted signal is rejected immediately, without ever calling the implementation', async () => {
    const definition = makeGreenTool();
    const { runner } = makeRunner(definition);

    const implementation = vi.fn(async () => ({ ok: true }));
    runner.registerImplementation(definition.id, implementation);

    const controller = new AbortController();
    controller.abort();

    const invocation = makeInvocation(definition.id, { value: 'x' });
    const result = await runner.run(invocation, { signal: controller.signal });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('cancelled');
    expect(implementation).not.toHaveBeenCalled();
  });

  it('aborting mid-flight causes run() to report cancelled, distinct from a timeout', async () => {
    const definition = makeGreenTool({ timeoutMs: 60_000 });
    const { runner, audit } = makeRunner(definition);

    runner.registerImplementation(definition.id, makeHangingImplementation());

    const controller = new AbortController();
    const invocation = makeInvocation(definition.id, { value: 'x' });

    const runPromise = runner.run(invocation, { signal: controller.signal });

    controller.abort();

    const result = await runPromise;

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('cancelled');

    const events = audit.events();
    const last = events[events.length - 1];
    expect(last?.executionState).toBe('cancelled');
    expect(last?.resultClassification).toBe('cancelled');
  });

  it('a cooperative implementation receives the signal and can observe it directly', async () => {
    const definition = makeGreenTool();
    const { runner } = makeRunner(definition);

    let observedSignal: AbortSignal | undefined;

    runner.registerImplementation(definition.id, async (_args, context) => {
      observedSignal = context.signal;
      return { ok: true };
    });

    await runner.run(makeInvocation(definition.id, { value: 'x' }));

    expect(observedSignal).toBeInstanceOf(AbortSignal);
    expect(observedSignal?.aborted).toBe(false);
  });

  it('cancellation and timeout produce distinct error codes even when both could apply', async () => {
    const definition = makeGreenTool({ timeoutMs: 60_000 });
    const { runner } = makeRunner(definition);

    runner.registerImplementation(definition.id, makeHangingImplementation());

    const controller = new AbortController();
    const invocation = makeInvocation(definition.id, { value: 'x' });

    const runPromise = runner.run(invocation, { signal: controller.signal });
    controller.abort();

    const result = await runPromise;

    // Cancelled, not timeout, even though a (much longer) timeout was also
    // configured and had not elapsed.
    expect(result.errorCode).toBe('cancelled');
  });
});
