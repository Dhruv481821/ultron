import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolInvocation } from '@ultron/contracts';
import { createCapabilityService } from '../src/tools/capability-token.js';

function makeInvocation(overrides: Partial<ToolInvocation> = {}): ToolInvocation {
  return {
    invocationId: 'inv-001',
    toolId: 'system.echo',
    arguments: { message: 'hello' },
    ...overrides
  };
}

describe('CapabilityService - happy path', () => {
  it('mints a token bound to the invocation, tool, and argument fingerprint', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();

    const token = service.mint(invocation);

    expect(token.invocationId).toBe(invocation.invocationId);
    expect(token.toolId).toBe(invocation.toolId);
    expect(token.tokenId).toBeTruthy();
    expect(token.secret).toBeTruthy();
    expect(token.version).toBe(1);
  });

  it('a freshly minted token is accepted for the exact same invocation', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();

    const token = service.mint(invocation);
    const result = service.consume(token, invocation);

    expect(result).toEqual({ ok: true });
  });

  it('two different invocations receive tokens with different secrets', () => {
    const service = createCapabilityService();

    const tokenA = service.mint(makeInvocation({ invocationId: 'inv-a' }));
    const tokenB = service.mint(makeInvocation({ invocationId: 'inv-b' }));

    expect(tokenA.tokenId).not.toBe(tokenB.tokenId);
    expect(tokenA.secret).not.toBe(tokenB.secret);
  });
});

describe('CapabilityService - forgery', () => {
  it('rejects a token whose secret was modified', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const forged = { ...token, secret: 'a'.repeat(64) };

    const result = service.consume(forged, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_invalid');
  });

  it('rejects an entirely random, never-minted token', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();

    const random = {
      tokenId: 'not-a-real-token-id',
      secret: 'b'.repeat(64),
      invocationId: invocation.invocationId,
      toolId: invocation.toolId,
      argumentsFingerprint: 'irrelevant',
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 10_000,
      version: 1 as const
    };

    const result = service.consume(random, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_invalid');
  });

  it('rejects a malformed token missing expected shape', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();

    const malformed = {
      tokenId: 'x',
      secret: '',
      invocationId: invocation.invocationId,
      toolId: invocation.toolId,
      argumentsFingerprint: '',
      issuedAtMs: 0,
      expiresAtMs: 0,
      version: 1 as const
    };

    const result = service.consume(malformed, invocation);

    expect(result.ok).toBe(false);
  });

  it('a secret of the wrong length is rejected rather than throwing', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const truncated = { ...token, secret: token.secret.slice(0, 10) };

    expect(() => service.consume(truncated, invocation)).not.toThrow();
    expect(service.consume(truncated, invocation).ok).toBe(false);
  });
});

describe('CapabilityService - scope binding', () => {
  it('a token minted for tool A is rejected when presented against tool B', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation({ toolId: 'system.echo' });
    const token = service.mint(invocation);

    const differentTool = makeInvocation({ toolId: 'finance.transfer' });

    const result = service.consume(token, differentTool);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_scope_mismatch');
  });

  it('a token minted for invocation A is rejected when presented against invocation B', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation({ invocationId: 'inv-a' });
    const token = service.mint(invocation);

    const differentInvocation = makeInvocation({ invocationId: 'inv-b' });

    const result = service.consume(token, differentInvocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_scope_mismatch');
  });

  it('a token minted for one set of arguments is rejected against changed arguments', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation({ arguments: { message: 'original' } });
    const token = service.mint(invocation);

    const changedArguments = makeInvocation({ arguments: { message: 'tampered' } });

    const result = service.consume(token, changedArguments);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_scope_mismatch');
  });

  it('argument key order does not defeat the fingerprint binding (still matches)', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation({ arguments: { a: 1, b: 2 } });
    const token = service.mint(invocation);

    const reordered = makeInvocation({ arguments: { b: 2, a: 1 } });

    const result = service.consume(token, reordered);

    expect(result.ok).toBe(true);
  });

  it('a token cannot be faked into matching a different tool by editing its own toolId field', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation({ toolId: 'system.echo' });
    const token = service.mint(invocation);

    // The runner never trusts the token's own claimed fields for anything
    // other than looking up the stored record by tokenId - consume()
    // revalidates against the actual invocation, not against these claims.
    const relabeled = { ...token, toolId: 'finance.transfer' };

    const result = service.consume(relabeled, makeInvocation({ toolId: 'finance.transfer' }));

    expect(result.ok).toBe(false);
  });
});

describe('CapabilityService - expiration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a token is valid immediately after minting', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const result = service.consume(token, invocation);

    expect(result.ok).toBe(true);
  });

  it('a token is still valid at exactly its expiry timestamp (inclusive boundary)', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    vi.setSystemTime(token.expiresAtMs);

    const result = service.consume(token, invocation);

    expect(result.ok).toBe(true);
  });

  it('a token is rejected as expired one millisecond after its expiry timestamp', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    vi.setSystemTime(token.expiresAtMs + 1);

    const result = service.consume(token, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_expired');
  });

  it('the presented token cannot forge its own expiry to bypass the real, stored expiry', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    vi.setSystemTime(token.expiresAtMs + 1);

    // Falsely claim to expire far in the future - the service must consult
    // only its own stored record, never the presented token's own claim.
    const forged = { ...token, expiresAtMs: Date.now() + 1_000_000_000 };

    const result = service.consume(forged, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_expired');
  });
});

describe('CapabilityService - single use', () => {
  it('a token can be consumed exactly once - the first use succeeds', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const first = service.consume(token, invocation);

    expect(first.ok).toBe(true);
  });

  it('a second consumption of the same token fails, even with identical invocation data', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    service.consume(token, invocation);
    const second = service.consume(token, invocation);

    expect(second.ok).toBe(false);
    expect(second.reason).toBe('capability_consumed');
  });

  it('a token that failed validation on first presentation still cannot be presented again', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const wrongInvocation = makeInvocation({ invocationId: 'different' });

    const first = service.consume(token, wrongInvocation);
    expect(first.ok).toBe(false);
    expect(first.reason).toBe('capability_scope_mismatch');

    // Retry with the CORRECT invocation this time - must still fail, because
    // the token was already spent on the first (failed) presentation.
    const second = service.consume(token, invocation);
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('capability_consumed');
  });
});

describe('CapabilityService - replay', () => {
  it('replaying a token after a successful execution fails', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const firstUse = service.consume(token, invocation);
    expect(firstUse.ok).toBe(true);

    // Simulate the "execution" having happened, then an attacker (or a
    // buggy retry path) replaying the exact same token.
    const replay = service.consume(token, invocation);

    expect(replay.ok).toBe(false);
    expect(replay.reason).toBe('capability_consumed');
  });
});

describe('CapabilityService - concurrency', () => {
  it('of two concurrent consume attempts against the same token, exactly one succeeds', async () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const [resultA, resultB] = await Promise.all([
      Promise.resolve(service.consume(token, invocation)),
      Promise.resolve(service.consume(token, invocation))
    ]);

    const successes = [resultA, resultB].filter((r) => r.ok);
    const failures = [resultA, resultB].filter((r) => !r.ok);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toBe('capability_consumed');
  });

  it('ten concurrent consume attempts against the same token: exactly one succeeds', async () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    const attempts = Array.from({ length: 10 }, () =>
      Promise.resolve(service.consume(token, invocation))
    );

    const results = await Promise.all(attempts);
    const successCount = results.filter((r) => r.ok).length;

    expect(successCount).toBe(1);
  });
});

describe('CapabilityService - revocation', () => {
  it('a revoked token fails when presented, even with a correct invocation match', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    service.revoke(token.tokenId);

    const result = service.consume(token, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_revoked');
  });

  it('revoking an already-consumed token does not un-consume it or authorize anything', () => {
    const service = createCapabilityService();
    const invocation = makeInvocation();
    const token = service.mint(invocation);

    service.consume(token, invocation);
    service.revoke(token.tokenId);

    const result = service.consume(token, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_consumed');
  });

  it('revoking an unknown tokenId is a safe no-op', () => {
    const service = createCapabilityService();

    expect(() => service.revoke('does-not-exist')).not.toThrow();
  });
});

describe('CapabilityService - restart semantics (in-memory, no persistence claim)', () => {
  it('a new service instance has no knowledge of tokens minted by a previous instance', () => {
    const firstService = createCapabilityService();
    const invocation = makeInvocation();
    const token = firstService.mint(invocation);

    // A fresh createCapabilityService() call simulates a process restart -
    // this module makes no restart-survival claim, so a token from "before"
    // must simply be unrecognised "after", not silently valid.
    const secondService = createCapabilityService();

    const result = secondService.consume(token, invocation);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('capability_invalid');
  });
});
