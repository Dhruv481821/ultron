import { randomUUID } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolInvocation } from '@ultron/contracts';
import { findArgumentViolation, MAX_TOOL_ARGUMENT_BYTES } from '../src/tools/argument-schema.js';
import { createPermissionGateway } from '../src/tools/approval.js';
import { createAuditService } from '../src/tools/audit.js';
import { createCapabilityService } from '../src/tools/capability-token.js';
import { createPolicyGateway } from '../src/tools/policy.js';
import { createToolRegistry } from '../src/tools/registry.js';
import {
  createToolRunner,
  DEFAULT_TOOL_TIMEOUT_MS,
  MAX_TOOL_RESULT_BYTES,
  MAX_TOOL_TIMEOUT_MS,
  resolveTimeoutMs
} from '../src/tools/runner.js';

const definition = (properties: Record<string, unknown>, required: string[] = []) =>
  ({
    id: 'test.green',
    name: 'Test',
    description: 'test',
    riskClassification: 'GREEN',
    inputSchema: { type: 'object', properties, required },
    outputDescription: 'test'
  }) as ToolDefinition;

describe('findArgumentViolation', () => {
  const schema = definition(
    {
      s: { type: 'string' },
      n: { type: 'number' },
      i: { type: 'integer' },
      b: { type: 'boolean' },
      a: { type: 'array' },
      o: { type: 'object' },
      z: { type: 'null' },
      e: { type: 'string', enum: ['x', 'y'] }
    },
    ['s']
  );

  it('accepts valid arguments', () => {
    expect(
      findArgumentViolation(schema, {
        s: 'a',
        n: 1.5,
        i: 2,
        b: true,
        a: [],
        o: {},
        z: null,
        e: 'x'
      })
    ).toBeUndefined();
  });

  it.each([
    ['n', 'NaN', Number.NaN],
    ['n', 'string', '1'],
    ['i', 'float', 1.5],
    ['b', 'string', 'true'],
    ['a', 'object', {}],
    ['o', 'array', []],
    ['o', 'null', null],
    ['z', 'number', 0]
  ])('rejects %s given %s', (field, _label, value) => {
    expect(findArgumentViolation(schema, { s: 'a', [field]: value })).toMatchObject({
      code: 'invalid_argument_type',
      field
    });
  });

  it('rejects a value outside the enum, and checks enums with Object.is', () => {
    expect(findArgumentViolation(schema, { s: 'a', e: 'z' })).toMatchObject({
      code: 'invalid_argument_value',
      field: 'e'
    });
  });

  it('rejects a missing required field', () => {
    expect(findArgumentViolation(schema, {})).toEqual({
      code: 'missing_required_argument',
      field: 's'
    });
  });

  it('does not let inherited properties satisfy a requirement', () => {
    const toString = definition({}, ['toString']);
    const proto = definition({}, ['__proto__']);

    expect(findArgumentViolation(toString, {})).toMatchObject({
      code: 'missing_required_argument'
    });
    expect(findArgumentViolation(proto, {})).toMatchObject({ code: 'missing_required_argument' });
  });

  it('does not apply a declared type to an inherited property name', () => {
    expect(findArgumentViolation(schema, { s: 'a', constructor: 5 })).toBeUndefined();
  });

  it('rejects oversized and unserializable arguments', () => {
    expect(findArgumentViolation(schema, { s: 'x'.repeat(MAX_TOOL_ARGUMENT_BYTES + 1) })).toEqual({
      code: 'arguments_too_large'
    });
    expect(findArgumentViolation(schema, { s: 'a', n: 10n as unknown as number })).toEqual({
      code: 'arguments_not_serializable'
    });

    const cyclic: Record<string, unknown> = { s: 'a' };

    cyclic['self'] = cyclic;

    expect(findArgumentViolation(schema, cyclic)).toEqual({ code: 'arguments_not_serializable' });
  });
});

describe('resolveTimeoutMs', () => {
  it.each([undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY])(
    'falls back to the default for %s',
    (value) => {
      expect(resolveTimeoutMs(value)).toBe(DEFAULT_TOOL_TIMEOUT_MS);
    }
  );

  it('honours a sensible value and clamps a huge one', () => {
    expect(resolveTimeoutMs(1500.9)).toBe(1500);
    expect(resolveTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(MAX_TOOL_TIMEOUT_MS);
  });
});

function makeRunner(tool: ToolDefinition) {
  const registry = createToolRegistry();
  const audit = createAuditService();

  registry.register(tool);

  const runner = createToolRunner(
    registry,
    createPolicyGateway(),
    createPermissionGateway(),
    createCapabilityService(),
    audit
  );

  return { runner, audit, registry };
}

const invoke = (args: Record<string, unknown>): ToolInvocation => ({
  invocationId: randomUUID(),
  toolId: 'test.green',
  arguments: args
});

describe('ToolRunner input revalidation', () => {
  it('rejects mistyped arguments that never went through the proposal validator', async () => {
    const { runner, audit } = makeRunner(definition({ n: { type: 'number' } }, ['n']));
    const implementation = vi.fn(async () => ({ ok: true }));

    runner.registerImplementation('test.green', implementation);

    await expect(runner.run(invoke({ n: 'not a number' }))).rejects.toMatchObject({
      code: 'invalid_arguments'
    });
    await expect(runner.run(invoke({}))).rejects.toMatchObject({ code: 'invalid_arguments' });

    expect(implementation).not.toHaveBeenCalled();
    expect(audit.events().map((e) => e.executionState)).toEqual(['blocked', 'blocked']);
  });

  it('rejects oversized arguments before any intent or execution', async () => {
    const { runner, audit } = makeRunner(definition({ s: { type: 'string' } }, ['s']));
    const implementation = vi.fn(async () => ({}));

    runner.registerImplementation('test.green', implementation);

    await expect(
      runner.run(invoke({ s: 'x'.repeat(MAX_TOOL_ARGUMENT_BYTES + 1) }))
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect(implementation).not.toHaveBeenCalled();
    expect(audit.events().some((e) => e.executionState === 'intended')).toBe(false);
  });
});

describe('ToolRunner result and cancellation hardening', () => {
  it.each([
    ['a string', () => 'text'],
    ['an array', () => [1, 2]],
    ['null', () => null],
    ['an unserializable value', () => ({ big: 1n })],
    ['an oversized object', () => ({ blob: 'x'.repeat(MAX_TOOL_RESULT_BYTES + 1) })]
  ])('turns %s into a failed result', async (_label, produce) => {
    const { runner, audit } = makeRunner(definition({}));

    runner.registerImplementation('test.green', (async () => produce()) as never);

    const result = await runner.run(invoke({}));

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(audit.events().map((e) => e.executionState)).toEqual(['intended', 'failed']);
  });

  it('returns cancelled without an intent when the signal is already aborted', async () => {
    const { runner, audit } = makeRunner(definition({}));
    const implementation = vi.fn(async () => ({}));
    const controller = new AbortController();

    runner.registerImplementation('test.green', implementation);
    controller.abort();

    const result = await runner.run(invoke({}), { signal: controller.signal });

    expect(result).toMatchObject({ success: false, errorCode: 'cancelled' });
    expect(implementation).not.toHaveBeenCalled();
    expect(audit.events().some((e) => e.executionState === 'intended')).toBe(false);
  });

  it('a synchronously aborting implementation is reported as cancelled, and the intent is closed', async () => {
    const { runner, audit } = makeRunner(definition({}));
    const controller = new AbortController();

    runner.registerImplementation('test.green', (() => {
      controller.abort();

      return new Promise<Record<string, unknown>>(() => undefined);
    }) as never);

    const result = await runner.run(invoke({}), { signal: controller.signal });

    expect(result).toMatchObject({ success: false, errorCode: 'cancelled' });
    expect(audit.events().map((e) => e.executionState)).toEqual(['intended', 'cancelled']);
  });

  it('removes its abort listener from the signal it listens on once the run is over', async () => {
    const { runner } = makeRunner(definition({}));
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    let during = 0;

    runner.registerImplementation('test.green', async (_args, context) => {
      seen = context.signal;
      await new Promise((resolve) => setTimeout(resolve, 0));
      during = getEventListeners(context.signal, 'abort').length;

      return { ok: true };
    });

    await runner.run(invoke({}), { signal: controller.signal });

    expect(seen).toBeDefined();
    expect(during).toBeGreaterThan(0);
    expect(getEventListeners(seen as AbortSignal, 'abort')).toHaveLength(0);
  });
});
