import { createAuditService, type AuditService } from './audit.js';
import { createPermissionGateway, type PermissionGateway } from './approval.js';
import { createCapabilityView, type ToolCapabilityView } from './capability.js';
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

/**
 * The assembled tool system, exposing each security boundary independently.
 *
 * All components are dependency-injected so they can be tested in isolation
 * or replaced with alternative implementations.
 *
 * Phase 2B additions:
 *   capability       — read-only projection of registered tool metadata
 *   proposalValidator — converts untrusted ToolProposals into trusted ToolInvocations
 */
export interface ToolSystem {
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  audit: AuditService;
  runner: ToolRunner;
  /** Read-only projection of registered tools. Safe to share with model reasoning. */
  capability: ToolCapabilityView;
  /** Validates untrusted ToolProposals and produces trusted ToolInvocations. */
  proposalValidator: ProposalValidator;
}

/**
 * Construct the complete tool system with all security boundaries wired.
 *
 * Callers should register tool definitions and implementations after
 * construction, before accepting any invocations.
 */
export function createToolSystem(): ToolSystem {
  const registry = createToolRegistry();
  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const audit = createAuditService();
  const runner = createToolRunner(registry, policy, permissions, audit);
  const capability = createCapabilityView(registry);
  const proposalValidator = createProposalValidator(registry);

  return { registry, policy, permissions, audit, runner, capability, proposalValidator };
}
