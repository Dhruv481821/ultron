import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ToolInvocation } from '@ultron/contracts';
import { fingerprintArguments } from './approval.js';

/**
 * Execution capability tokens (ADR-013).
 *
 * SECURITY BOUNDARY:
 * A capability token is a narrower, execution-scoped authorization that sits
 * strictly AFTER policy and approval, and strictly BEFORE the trusted
 * implementation is called. It answers a different question than approval:
 *
 *   Approval:   "Did the owner authorize this exact proposed invocation?"
 *   Capability: "Is THIS SPECIFIC execution attempt, right now, authorized
 *                to actually call the implementation?"
 *
 * A capability token must never:
 * - replace policy evaluation
 * - replace approval
 * - be mintable for a BLOCKED tool
 * - be mintable for a RED/YELLOW tool that lacks approval
 * - be reusable across a different tool, invocation, or argument set
 * - be reusable after it has already been presented once (valid or not)
 * - outlive its short, fixed expiry
 *
 * Named `ExecutionCapabilityToken` and filed under capability-token.ts, not
 * capability.ts, to avoid confusion with the pre-existing, unrelated
 * `ToolCapability` / `ToolCapabilityView` (the safe, read-only registry
 * metadata projection exposed toward the LLM, see capability.ts). The two
 * concepts share the English word "capability" but nothing else.
 *
 * PERSISTENCE (deliberate, documented tradeoff - see ADR-013):
 * In-memory only, matching PermissionGateway's own precedent. A token's
 * entire legitimate lifetime is a handful of synchronous statements inside
 * one ToolRunner.run() call; a process restart mid-call loses the JS call
 * stack that would consume it regardless of what durable state exists, so
 * persisting it would add overhead without adding any real guarantee. This
 * module makes no restart-survival claim of any kind.
 *
 * CONCURRENCY:
 * mint(), consume(), and revoke() are fully synchronous with no `await`
 * anywhere inside them. Under Node's single-threaded execution model this
 * means no two calls into this module can ever interleave - the same
 * guarantee PermissionGateway.consume() already relies on. This is what
 * makes single-use enforcement atomic without needing a database
 * transaction: whichever call reaches consume() first, in event-loop order,
 * is the only one that can transition a token out of 'minted'.
 */

const TOKEN_TTL_MS = 10_000;

/** How long a spent/expired entry is kept before mint() sweeps it, purely to bound memory. */
const SWEEP_AFTER_MS = 60_000;

export interface ExecutionCapabilityToken {
  readonly tokenId: string;
  readonly secret: string;
  readonly invocationId: string;
  readonly toolId: string;
  readonly argumentsFingerprint: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly version: 1;
}

export type CapabilityFailureReason =
  | 'capability_invalid'
  | 'capability_expired'
  | 'capability_revoked'
  | 'capability_consumed'
  | 'capability_scope_mismatch';

export interface CapabilityValidationResult {
  ok: boolean;
  reason?: CapabilityFailureReason;
}

export interface CapabilityService {
  /**
   * Mint a new, single-use token scoped to exactly this invocation. Must
   * only be called by ToolRunner, after policy and approval have already
   * passed - minting is not itself an authorization decision.
   */
  mint(invocation: ToolInvocation): ExecutionCapabilityToken;

  /**
   * Validate and atomically consume a token in one step. A token can be
   * presented at most once, successfully or not - a second presentation of
   * the same tokenId is always rejected as 'capability_consumed', even if
   * the first presentation itself failed.
   */
  consume(token: ExecutionCapabilityToken, invocation: ToolInvocation): CapabilityValidationResult;

  /**
   * Revoke a minted-but-not-yet-consumed token. Documented limitation: in
   * the current single synchronous mint-then-consume runner flow, nothing
   * can call revoke() between mint and consume, so this has no reachable
   * trigger path today. It exists because a future caller across an
   * asynchronous or cross-process boundary (e.g. a sandboxed runner in a
   * later phase) will need it, and because the security property itself
   * - a revoked token must fail closed - needs to be provably correct now,
   * not assumed correct later.
   */
  revoke(tokenId: string): void;
}

type StoredStatus = 'minted' | 'consumed' | 'revoked';

interface StoredCapability {
  secret: string;
  invocationId: string;
  toolId: string;
  argumentsFingerprint: string;
  expiresAtMs: number;
  status: StoredStatus;
}

function secretsMatch(storedHex: string, presentedHex: string): boolean {
  const storedBuffer = Buffer.from(storedHex, 'hex');
  const presentedBuffer = Buffer.from(presentedHex, 'hex');

  // timingSafeEqual throws on length mismatch rather than returning false;
  // a forged/truncated secret must fail closed, not throw past this boundary.
  if (storedBuffer.length !== presentedBuffer.length) {
    return false;
  }

  return timingSafeEqual(storedBuffer, presentedBuffer);
}

export function createCapabilityService(): CapabilityService {
  const tokens = new Map<string, StoredCapability>();

  function sweepStaleEntries(nowMs: number): void {
    for (const [tokenId, stored] of tokens) {
      if (stored.status !== 'minted' && nowMs - stored.expiresAtMs > SWEEP_AFTER_MS) {
        tokens.delete(tokenId);
      }
    }
  }

  return {
    mint(invocation): ExecutionCapabilityToken {
      const issuedAtMs = Date.now();

      sweepStaleEntries(issuedAtMs);

      const tokenId = randomUUID();
      const secret = randomBytes(32).toString('hex');
      const expiresAtMs = issuedAtMs + TOKEN_TTL_MS;
      const argumentsFingerprint = fingerprintArguments(invocation.arguments);

      tokens.set(tokenId, {
        secret,
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        argumentsFingerprint,
        expiresAtMs,
        status: 'minted'
      });

      return Object.freeze({
        tokenId,
        secret,
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        argumentsFingerprint,
        issuedAtMs,
        expiresAtMs,
        version: 1 as const
      });
    },

    consume(token, invocation): CapabilityValidationResult {
      const stored = tokens.get(token.tokenId);

      if (!stored) {
        return { ok: false, reason: 'capability_invalid' };
      }

      if (stored.status === 'consumed') {
        return { ok: false, reason: 'capability_consumed' };
      }

      if (stored.status === 'revoked') {
        return { ok: false, reason: 'capability_revoked' };
      }

      /*
       * Transition to 'consumed' NOW, before any further check, so this
       * token can never be presented again regardless of whether the
       * checks below ultimately pass. Single-use means "presented at most
       * once", not "presented until it succeeds". This line, combined with
       * the fully-synchronous nature of this function, is the entire
       * atomicity guarantee: no concurrent caller can observe 'minted'
       * for this tokenId after this statement runs.
       */
      stored.status = 'consumed';

      if (!secretsMatch(stored.secret, token.secret)) {
        return { ok: false, reason: 'capability_invalid' };
      }

      if (Date.now() > stored.expiresAtMs) {
        return { ok: false, reason: 'capability_expired' };
      }

      const currentFingerprint = fingerprintArguments(invocation.arguments);

      if (
        stored.invocationId !== invocation.invocationId ||
        stored.toolId !== invocation.toolId ||
        stored.argumentsFingerprint !== currentFingerprint
      ) {
        return { ok: false, reason: 'capability_scope_mismatch' };
      }

      return { ok: true };
    },

    revoke(tokenId): void {
      const stored = tokens.get(tokenId);

      if (stored && stored.status === 'minted') {
        stored.status = 'revoked';
      }
    }
  };
}
