import { createAuditService, type AuditService } from './audit.js';
import { createPermissionGateway, type PermissionGateway } from './approval.js';
import { createPolicyGateway, type PolicyGateway } from './policy.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createToolRunner, type ToolRunner } from './runner.js';

export { AuditService } from './audit.js';
export { PermissionGateway } from './approval.js';
export { PolicyGateway } from './policy.js';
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
 */
export interface ToolSystem {
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  audit: AuditService;
  runner: ToolRunner;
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

  return { registry, policy, permissions, audit, runner };
}
