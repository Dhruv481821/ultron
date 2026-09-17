import type { DatabaseSync } from 'node:sqlite';
import { createAuditService, type AuditService } from './audit.js';
import { createSqliteAuditService } from './audit-sqlite.js';
import { createPermissionGateway, type PermissionGateway } from './approval.js';
import { createCapabilityView, type ToolCapabilityView } from './capability.js';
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
 *        ↓
 *   ProposalValidator
 *        ↓
 *   Trusted ToolRegistry
 *        ↓
 *   ToolRunner
 *        ↓
 *   Policy
 *        ↓
 *   Permission
 *        ↓
 *   Audit
 *        ↓
 *   Application-owned implementation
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
  const audit = database ? createSqliteAuditService(database) : createAuditService();

  const runner = createToolRunner(registry, policy, permissions, audit);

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
    audit,
    runner,
    capability,
    proposalValidator
  };
}
