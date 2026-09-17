import { createHash } from 'node:crypto';

import type { ToolInvocation } from '@ultron/contracts';

/**
 * Permission / approval boundary for tool invocations.
 *
 * SECURITY BOUNDARY:
 * Only explicit, application-mediated grant calls may approve an invocation.
 * The LLM must never be able to grant or approve its own proposed action.
 *
 * Approval is bound to:
 * - invocationId
 * - toolId
 * - deterministic arguments fingerprint
 *
 * The legacy invocationId-only overload exists solely as a standalone,
 * string-keyed convenience for isolated unit tests. It is intentionally
 * NOT consulted when checking, consuming, or revoking approval for a full
 * ToolInvocation — a grant made by invocationId alone must never authorize
 * a different toolId or a different set of arguments that happens to share
 * that id. The two key spaces are kept fully separate.
 *
 * BLOCKED actions cannot be approved regardless of any grant.
 */
export interface PermissionGateway {
  grant(invocation: ToolInvocation): void;
  grant(invocationId: string): void;
  isApproved(invocation: ToolInvocation): boolean;
  isApproved(invocationId: string): boolean;
  consume(invocation: ToolInvocation): boolean;
  consume(invocationId: string): boolean;
  revoke(invocation: ToolInvocation): void;
  revoke(invocationId: string): void;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;

    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    );
  }

  return value;
}

export function fingerprintArguments(
  args: Record<string, unknown>,
): string {
  const canonical = JSON.stringify(canonicalize(args));

  return createHash('sha256')
    .update(canonical ?? '')
    .digest('hex');
}

function createApprovalKey(invocation: ToolInvocation): string {
  return [
    invocation.invocationId,
    invocation.toolId,
    fingerprintArguments(invocation.arguments),
  ].join(':');
}

export function createPermissionGateway(): PermissionGateway {
  const exactApprovals = new Set<string>();
  const legacyApprovals = new Set<string>();

  return {
    grant(invocationOrId: ToolInvocation | string): void {
      if (typeof invocationOrId === 'string') {
        legacyApprovals.add(invocationOrId);
        return;
      }

      exactApprovals.add(createApprovalKey(invocationOrId));
    },

    isApproved(invocationOrId: ToolInvocation | string): boolean {
      if (typeof invocationOrId === 'string') {
        return legacyApprovals.has(invocationOrId);
      }

      return exactApprovals.has(createApprovalKey(invocationOrId));
    },

    consume(invocationOrId: ToolInvocation | string): boolean {
      if (typeof invocationOrId === 'string') {
        if (!legacyApprovals.has(invocationOrId)) {
          return false;
        }

        legacyApprovals.delete(invocationOrId);
        return true;
      }

      const exactKey = createApprovalKey(invocationOrId);

      if (exactApprovals.has(exactKey)) {
        exactApprovals.delete(exactKey);
        return true;
      }

      return false;
    },

    revoke(invocationOrId: ToolInvocation | string): void {
      if (typeof invocationOrId === 'string') {
        legacyApprovals.delete(invocationOrId);
        return;
      }

      exactApprovals.delete(createApprovalKey(invocationOrId));
    },
  };
}