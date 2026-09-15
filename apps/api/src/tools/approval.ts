/**
 * Permission / approval boundary for tool invocations.
 *
 * SECURITY BOUNDARY: Only explicit, application-mediated grant calls may
 * approve an invocation. The LLM must never be able to call grant() or
 * approve its own proposed action. BLOCKED actions cannot be approved
 * regardless of any grant.
 *
 * For this milestone the approval store is in-memory. Persistence is
 * deferred per ADR-008; the interface is designed to be replaceable.
 */
export interface PermissionGateway {
  /**
   * Record explicit owner approval for an invocation.
   *
   * Must only be called through a trusted application path (e.g. an owner
   * action in the UI). Must never be called as a consequence of LLM output.
   */
  grant(invocationId: string): void;

  /**
   * Check whether an invocation has been explicitly approved.
   *
   * Returns true only if grant() was previously called for this invocationId.
   */
  isApproved(invocationId: string): boolean;

  /**
   * Revoke a previously granted approval.
   *
   * Once revoked the invocation must not proceed.
   */
  revoke(invocationId: string): void;
}

/**
 * Create an in-memory permission gateway.
 *
 * Approvals do not persist across process restarts. This is acceptable for
 * the Phase 2A simulation boundary; persistent grants are deferred.
 */
export function createPermissionGateway(): PermissionGateway {
  const approvals = new Set<string>();

  return {
    grant(invocationId: string): void {
      approvals.add(invocationId);
    },

    isApproved(invocationId: string): boolean {
      return approvals.has(invocationId);
    },

    revoke(invocationId: string): void {
      approvals.delete(invocationId);
    }
  };
}
