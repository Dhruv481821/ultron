import type { DatabaseSync } from 'node:sqlite';
import { createAuditService, type AuditService } from './audit.js';
import { createSqliteAuditService } from './audit-sqlite.js';
import { createPermissionGateway, type PermissionGateway } from './approval.js';
import { createCapabilityView, type ToolCapabilityView } from './capability.js';
import { createCapabilityService, type CapabilityService } from './capability-token.js';
import {
  echoToolDefinition,
  echoToolImplementation,
  financeTransferToolDefinition
} from './echo.js';
import { createPolicyGateway, type PolicyGateway } from './policy.js';
import { createProposalValidator, type ProposalValidator } from './proposal.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createToolRunner, type ToolRunner } from './runner.js';

export { type AuditService } from './audit.js';
export { type PermissionGateway } from './approval.js';
export { type ToolCapabilityView } from './capability.js';
export { type CapabilityService, type ExecutionCapabilityToken } from './capability-token.js';
export { type PolicyGateway } from './policy.js';

export { ProposalValidationError, type ProposalValidator } from './proposal.js';

export {
  InvalidToolDefinitionError,
  ToolRegistrationError,
  type ToolRegistry
} from './registry.js';

export { ToolRunnerError, type ToolRunner } from './runner.js';

export interface ToolSystem {
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  capabilityTokens: CapabilityService;
  audit: AuditService;
  runner: ToolRunner;
  capability: ToolCapabilityView;
  proposalValidator: ProposalValidator;
}

/**
 * Creates the application-owned tool security system.
 *
 * Built-in tool definitions are registered by trusted application startup
 * code. The LLM never controls registration, definitions, risk classification,
 * or executable implementations.
 *
 * Execution path:
 *
 *   LLM proposal
 *        |
 *   ProposalValidator
 *        |
 *   Trusted ToolRegistry
 *        |
 *   ToolRunner
 *        |
 *   Policy
 *        |
 *   Permission
 *        |
 *   Capability token (mint -> validate -> consume; ADR-013)
 *        |
 *   Audit
 *        |
 *   Application-owned implementation
 *
 * If a `database` is supplied, the audit trail persists to SQLite
 * (tool_audit_events / approval_audit_events - see database.ts migration
 * 003-audit) and survives a restart. Without one, the audit trail is
 * in-memory only and is lost when the process exits - this is the default
 * so that tests and other callers that don't need persistence don't have
 * to open a database.
 */
export function createToolSystem(database?: DatabaseSync): ToolSystem {
  const registry = createToolRegistry();

  /*
   * Register trusted application-owned tool definitions.
   *
   * system.echo:
   *   GREEN + executable implementation.
   *
   * finance.transfer:
   *   BLOCKED + deliberately no implementation.
   *
   * Registering the blocked definition allows the proposal to reach the
   * policy layer, where the BLOCKED classification prevents execution.
   */
  registry.register(echoToolDefinition);
  registry.register(financeTransferToolDefinition);

  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const capabilityTokens = createCapabilityService();
  const audit = database ? createSqliteAuditService(database) : createAuditService();

  const runner = createToolRunner(registry, policy, permissions, capabilityTokens, audit);

  /*
   * Only trusted application startup code can register executable
   * implementations.
   *
   * finance.transfer intentionally has no implementation.
   */
  runner.registerImplementation(echoToolDefinition.id, echoToolImplementation);

  const capability = createCapabilityView(registry);
  const proposalValidator = createProposalValidator(registry);

  return {
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    runner,
    capability,
    proposalValidator
  };
}
