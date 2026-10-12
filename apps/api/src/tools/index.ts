import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EMERGENCY_STOP_SCHEMA_SQL, PENDING_INVOCATIONS_SCHEMA_SQL } from '../database.js';
import { createApprovalService, type ApprovalService } from './approval-service.js';
import { createAuditService, withTrustedMetadata, type AuditService } from './audit.js';
import type { AuditKeyMaterial } from '../security/audit-key.js';
import { createSqliteAuditService } from './audit-sqlite.js';
import { createPermissionGateway, type PermissionGateway } from './approval.js';
import { createEmergencyStopService, type EmergencyStopService } from './emergency-stop.js';
import { createCapabilityView, type ToolCapabilityView } from './capability.js';
import { createCapabilityService, type CapabilityService } from './capability-token.js';
import {
  CALCULATOR_TOOL_ID,
  calculatorToolImplementation,
  createCalculatorToolDefinition
} from './calculator.js';
import {
  DATE_TIME_TOOL_ID,
  createDateTimeToolDefinition,
  dateTimeToolImplementation
} from './datetime.js';
import {
  echoToolDefinition,
  echoToolImplementation,
  financeTransferToolDefinition
} from './echo.js';
import {
  FILE_LIST_DIRECTORY_TOOL_ID,
  FILE_READ_TOOL_ID,
  createFileReadImplementation,
  createFileReadToolDefinition,
  createListDirectoryImplementation,
  createListDirectoryToolDefinition
} from './filesystem.js';
import { createPendingInvocationStore, type PendingInvocationStore } from './pending-store.js';
import { createPolicyGateway, type PolicyGateway } from './policy.js';
import { createProposalValidator, type ProposalValidator } from './proposal.js';
import { createToolRegistry, type ToolRegistry } from './registry.js';
import { createToolRunner, type ToolRunner } from './runner.js';
import {
  SYSTEM_INFO_TOOL_ID,
  createSystemInfoToolDefinition,
  systemInfoToolImplementation
} from './sysinfo.js';

export { type AuditService } from './audit.js';
export { type PermissionGateway } from './approval.js';
export { type ToolCapabilityView } from './capability.js';
export { type CapabilityService, type ExecutionCapabilityToken } from './capability-token.js';
export { type PolicyGateway } from './policy.js';
export { type EmergencyStopService, type EmergencyStopTransition } from './emergency-stop.js';
export { resolveWorkspacePath } from './filesystem.js';
export { ApprovalError, type ApprovalService } from './approval-service.js';
export { type PendingInvocationRecord, type PendingInvocationStore } from './pending-store.js';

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
  /** Owner decisions on pending invocations (ADR-018). */
  approvals: ApprovalService;
  /** Backing store for pending invocations; exposed for tests and diagnostics. */
  pendingInvocations: PendingInvocationStore;
  /** Application-wide emergency stop gating every execution (ADR-024). */
  emergencyStop: EmergencyStopService;
}

export interface ToolSystemOptions {
  /** How long an invocation may wait for an owner decision. */
  approvalTtlMs?: number;
  /** Clock override (epoch ms) for deterministic expiry tests. */
  now?: () => number;
  /**
   * Key authenticating the audit chain heads (ADR-022). Required for a
   * persistent database in production; omitted, the chain heads are not
   * authenticated (the hash chain and append-only triggers still apply).
   */
  auditKey?: AuditKeyMaterial | undefined;
}

/** Used only when no workspaceDir is supplied (tests, or callers that never touch file tools). */
const DEFAULT_WORKSPACE_DIR = resolve(process.cwd(), 'workspace');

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
 *
 * If a `workspaceDir` is supplied, file.read and file.listDirectory
 * (ADR-016) are sandboxed to it - see filesystem.ts's resolveWorkspacePath().
 * Without one, a default under process.cwd() is used; this only matters to
 * callers that actually invoke those two tools, since registering a
 * ToolDefinition does not require the directory to exist.
 */
export function createToolSystem(
  database?: DatabaseSync,
  workspaceDir?: string,
  options: ToolSystemOptions = {}
): ToolSystem {
  const registry = createToolRegistry();
  const resolvedWorkspaceDir = workspaceDir ?? DEFAULT_WORKSPACE_DIR;

  /*
   * Register trusted application-owned tool definitions.
   *
   * system.echo: GREEN + executable implementation.
   * finance.transfer: BLOCKED + deliberately no implementation.
   * file.read: YELLOW, sandboxed to resolvedWorkspaceDir.
   * file.listDirectory: GREEN, sandboxed to resolvedWorkspaceDir.
   * math.calculate: GREEN, no eval - see calculator.ts.
   * system.dateTime: GREEN, trivial.
   * system.info: GREEN, redacted - see sysinfo.ts.
   *
   * Registering the blocked definition allows the proposal to reach the
   * policy layer, where the BLOCKED classification prevents execution.
   */
  registry.register(echoToolDefinition);
  registry.register(financeTransferToolDefinition);
  registry.register(createFileReadToolDefinition());
  registry.register(createListDirectoryToolDefinition());
  registry.register(createCalculatorToolDefinition());
  registry.register(createDateTimeToolDefinition());
  registry.register(createSystemInfoToolDefinition());

  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const capabilityTokens = createCapabilityService();
  const audit = database
    ? createSqliteAuditService(database, { auditKey: options.auditKey })
    : createAuditService();

  /*
   * Pending invocations persist alongside the audit trail when a database is
   * supplied. Without one they live in a private in-memory database that has
   * the same schema, so the approval lifecycle behaves identically.
   */
  let pendingDatabase = database;

  if (pendingDatabase === undefined) {
    pendingDatabase = new DatabaseSync(':memory:');
    pendingDatabase.exec(PENDING_INVOCATIONS_SCHEMA_SQL);
    pendingDatabase.exec(EMERGENCY_STOP_SCHEMA_SQL);
  }

  // Persistent with the database when there is one (STOPPED survives a
  // restart); otherwise it lives in the same private in-memory database.
  const emergencyStop = createEmergencyStopService(pendingDatabase);

  const pendingInvocations = createPendingInvocationStore(pendingDatabase, {
    ...(options.approvalTtlMs === undefined ? {} : { ttlMs: options.approvalTtlMs }),
    ...(options.now === undefined ? {} : { now: options.now })
  });

  const runner = createToolRunner(
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    pendingInvocations,
    emergencyStop
  );

  /*
   * Only trusted application startup code can register executable
   * implementations. finance.transfer intentionally has no implementation.
   */
  runner.registerImplementation(echoToolDefinition.id, echoToolImplementation);
  runner.registerImplementation(
    FILE_READ_TOOL_ID,
    createFileReadImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    FILE_LIST_DIRECTORY_TOOL_ID,
    createListDirectoryImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(CALCULATOR_TOOL_ID, calculatorToolImplementation);
  runner.registerImplementation(DATE_TIME_TOOL_ID, dateTimeToolImplementation);
  runner.registerImplementation(SYSTEM_INFO_TOOL_ID, systemInfoToolImplementation);

  const capability = createCapabilityView(registry);
  const proposalValidator = createProposalValidator(registry);

  // Approval decisions are recorded with a fixed, trusted actor and the
  // policy version in force (ADR-022); the runner stamps its own events.
  const approvals = createApprovalService({
    store: pendingInvocations,
    registry,
    policy,
    permissions,
    audit: withTrustedMetadata(audit, {
      actor: 'approval_service',
      policyVersion: policy.version
    }),
    runner,
    emergencyStop
  });

  return {
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit,
    runner,
    capability,
    proposalValidator,
    approvals,
    pendingInvocations,
    emergencyStop
  };
}
