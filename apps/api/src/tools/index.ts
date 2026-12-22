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
  FILE_DELETE_TOOL_ID,
  FILE_LIST_DIRECTORY_TOOL_ID,
  FILE_READ_TOOL_ID,
  FILE_WRITE_TOOL_ID,
  createFileDeleteImplementation,
  createFileDeleteToolDefinition,
  createFileReadImplementation,
  createFileReadToolDefinition,
  createFileWriteImplementation,
  createFileWriteToolDefinition,
  createListDirectoryImplementation,
  createListDirectoryToolDefinition
} from './filesystem.js';
import {
  TASK_CREATE_TOOL_ID,
  TASK_DELETE_TOOL_ID,
  TASK_LIST_TOOL_ID,
  TASK_UPDATE_TOOL_ID,
  createTaskCreateImplementation,
  createTaskCreateToolDefinition,
  createTaskDeleteImplementation,
  createTaskDeleteToolDefinition,
  createTaskListImplementation,
  createTaskListToolDefinition,
  createTaskUpdateImplementation,
  createTaskUpdateToolDefinition
} from './task-tools.js';
import {
  MEMORY_FORGET_TOOL_ID,
  MEMORY_LIST_TOOL_ID,
  MEMORY_REMEMBER_TOOL_ID,
  createMemoryForgetImplementation,
  createMemoryForgetToolDefinition,
  createMemoryListImplementation,
  createMemoryListToolDefinition,
  createMemoryRememberImplementation,
  createMemoryRememberToolDefinition,
  type MemoryLister,
  type MemoryRemover,
  type MemoryWriter
} from './memory-tools.js';
import {
  BROWSER_TOOL_ID,
  browserOpenToolDefinition,
  createBrowserOpenImplementation,
  createBrowserUrlValidator,
  type BrowserToolDependencies
} from './browser-tool.js';
import {
  EMAIL_DRAFT_CREATE_TOOL_ID,
  EMAIL_READ_TOOL_ID,
  EMAIL_SEARCH_TOOL_ID,
  EMAIL_SEND_TOOL_ID,
  createEmailDraftCreateImplementation,
  createEmailDraftCreateToolDefinition,
  createEmailReadImplementation,
  createEmailReadToolDefinition,
  createEmailSearchImplementation,
  createEmailSearchToolDefinition,
  createEmailSendToolDefinition,
  emailSendImplementation,
  type EmailProvider
} from './email.js';
import {
  CALENDAR_LIST_TOOL_ID,
  CALENDAR_GET_TOOL_ID,
  CALENDAR_CREATE_TOOL_ID,
  CALENDAR_UPDATE_TOOL_ID,
  CALENDAR_DELETE_TOOL_ID,
  CALENDAR_PURGE_TOOL_ID,
  createCalendarListToolDefinition,
  createCalendarGetToolDefinition,
  createCalendarCreateToolDefinition,
  createCalendarUpdateToolDefinition,
  createCalendarDeleteToolDefinition,
  createCalendarPurgeToolDefinition,
  createCalendarListImplementation,
  createCalendarGetImplementation,
  createCalendarCreateImplementation,
  createCalendarUpdateImplementation,
  createCalendarDeleteImplementation,
  calendarPurgeImplementation,
  type CalendarProvider
} from './calendar.js';
import {
  SHELL_EXECUTE_TOOL_ID,
  createShellExecuteToolDefinition,
  createShellExecuteImplementation
} from './shell.js';
import {
  CONTENT_DRAFT_TOOL_ID,
  CONTENT_PREVIEW_TOOL_ID,
  CONTENT_PUBLISH_TOOL_ID,
  createContentDraftToolDefinition,
  createContentPreviewToolDefinition,
  createContentPublishToolDefinition,
  createContentBulkPublishToolDefinition,
  createContentAutopostToolDefinition,
  createContentDraftImplementation,
  createContentPreviewImplementation,
  createContentPublishImplementation,
  MockContentPublishProvider,
  type ContentPublishProvider
} from './content.js';
import {
  CRM_LOOKUP_TOOL_ID,
  CRM_INTERACTION_LOG_TOOL_ID,
  CRM_GENERATE_REPORT_TOOL_ID,
  CRM_CLIENT_UPDATE_TOOL_ID,
  createCrmLookupToolDefinition,
  createCrmInteractionLogToolDefinition,
  createCrmGenerateReportToolDefinition,
  createCrmClientUpdateToolDefinition,
  createCrmExportContactsToolDefinition,
  createCrmMassOutreachToolDefinition,
  createCrmLookupToolImplementation,
  createCrmInteractionLogToolImplementation,
  createCrmGenerateReportToolImplementation,
  createCrmClientUpdateToolImplementation
} from './crm.js';
import type { TaskRepository } from '../tasks.js';
import {
  BROWSER_ACT_TOOL_ID,
  CLIPBOARD_READ_TOOL_ID,
  CLIPBOARD_WRITE_TOOL_ID,
  DESKTOP_ACT_TOOL_ID,
  FILE_FIND_TOOL_ID,
  FILE_SEARCH_CONTENT_TOOL_ID,
  MACRO_RUN_TOOL_ID,
  SCREEN_INSPECT_TOOL_ID,
  SYSTEM_BRIEFING_TOOL_ID,
  SYSTEM_DIAGNOSTICS_TOOL_ID,
  createBrowserActImplementation,
  createBrowserActToolDefinition,
  createClipboardReadImplementation,
  createClipboardReadToolDefinition,
  createClipboardWriteImplementation,
  createClipboardWriteToolDefinition,
  createDesktopActImplementation,
  createDesktopActToolDefinition,
  createFileFindImplementation,
  createFileFindToolDefinition,
  createFileSearchContentImplementation,
  createFileSearchContentToolDefinition,
  createMacroRunImplementation,
  createMacroRunToolDefinition,
  createScreenInspectImplementation,
  createScreenInspectToolDefinition,
  createSystemBriefingImplementation,
  createSystemBriefingToolDefinition,
  createSystemDiagnosticsImplementation,
  createSystemDiagnosticsToolDefinition
} from './jarvis-suite.js';
import {
  HANDLES_LIST_TOOL_ID,
  HANDLES_OPEN_TOOL_ID,
  createHandlesListImplementation,
  createHandlesListToolDefinition,
  createHandlesOpenImplementation,
  createHandlesOpenToolDefinition
} from './handles.js';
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
import {
  ANTIGRAVITY_OPEN_TOOL_ID,
  ANTIGRAVITY_COMMAND_TOOL_ID,
  createAntigravityOpenToolDefinition,
  createAntigravityCommandToolDefinition,
  createAntigravityOpenImplementation,
  createAntigravityCommandImplementation
} from './antigravity.js';
import {
  APP_OPEN_TOOL_ID,
  APP_CLOSE_TOOL_ID,
  SYSTEM_CONTROL_TOOL_ID,
  createAppOpenToolDefinition,
  createAppCloseToolDefinition,
  createSystemControlToolDefinition,
  createAppOpenImplementation,
  createAppCloseImplementation,
  createSystemControlImplementation
} from './app-tools.js';
import {
  MEDIA_GENERATE_IMAGE_TOOL_ID,
  MEDIA_GENERATE_VIDEO_TOOL_ID,
  createMediaGenerateImageToolDefinition,
  createMediaGenerateImageImplementation,
  createMediaGenerateVideoToolDefinition,
  createMediaGenerateVideoImplementation
} from './media-tools.js';
import {
  WEB_SEARCH_TOOL_ID,
  createWebSearchToolDefinition,
  createWebSearchImplementation
} from './web-search.js';

export { type AuditService } from './audit.js';
export { type PermissionGateway } from './approval.js';
export { type ToolCapabilityView } from './capability.js';
export { type CapabilityService, type ExecutionCapabilityToken } from './capability-token.js';
export { type PolicyGateway } from './policy.js';
export { type EmergencyStopService, type EmergencyStopTransition } from './emergency-stop.js';
export {
  resolveWorkspacePath,
  FILE_READ_TOOL_ID,
  FILE_LIST_DIRECTORY_TOOL_ID,
  FILE_WRITE_TOOL_ID,
  FILE_DELETE_TOOL_ID
} from './filesystem.js';
export {
  EMAIL_SEARCH_TOOL_ID,
  EMAIL_READ_TOOL_ID,
  EMAIL_DRAFT_CREATE_TOOL_ID,
  EMAIL_SEND_TOOL_ID,
  MockEmailProvider,
  type EmailProvider
} from './email.js';
export {
  CALENDAR_LIST_TOOL_ID,
  CALENDAR_GET_TOOL_ID,
  CALENDAR_CREATE_TOOL_ID,
  CALENDAR_UPDATE_TOOL_ID,
  CALENDAR_DELETE_TOOL_ID,
  CALENDAR_PURGE_TOOL_ID,
  MockCalendarProvider,
  GoogleCalendarProvider,
  buildSafeCalendarUrl,
  type CalendarProvider
} from './calendar.js';
export { SHELL_EXECUTE_TOOL_ID } from './shell.js';
export {
  CONTENT_DRAFT_TOOL_ID,
  CONTENT_PREVIEW_TOOL_ID,
  CONTENT_PUBLISH_TOOL_ID,
  CONTENT_BULK_PUBLISH_TOOL_ID,
  CONTENT_AUTOPOST_TOOL_ID,
  MockContentPublishProvider,
  type ContentPublishProvider
} from './content.js';
export {
  CRM_LOOKUP_TOOL_ID,
  CRM_INTERACTION_LOG_TOOL_ID,
  CRM_GENERATE_REPORT_TOOL_ID,
  CRM_CLIENT_UPDATE_TOOL_ID,
  CRM_EXPORT_CONTACTS_TOOL_ID,
  CRM_MASS_OUTREACH_TOOL_ID
} from './crm.js';
export {
  TASK_CREATE_TOOL_ID,
  TASK_LIST_TOOL_ID,
  TASK_UPDATE_TOOL_ID,
  TASK_DELETE_TOOL_ID
} from './task-tools.js';
export {
  WEB_SEARCH_TOOL_ID,
  createWebSearchToolDefinition,
  createWebSearchImplementation
} from './web-search.js';
export {
  MEMORY_REMEMBER_TOOL_ID,
  MEMORY_FORGET_TOOL_ID,
  MEMORY_LIST_TOOL_ID,
  type MemoryWriter,
  type MemoryRemover,
  type MemoryLister
} from './memory-tools.js';
export {
  ANTIGRAVITY_OPEN_TOOL_ID,
  ANTIGRAVITY_COMMAND_TOOL_ID,
  createAntigravityOpenToolDefinition,
  createAntigravityCommandToolDefinition,
  createAntigravityOpenImplementation,
  createAntigravityCommandImplementation
} from './antigravity.js';
export {
  APP_OPEN_TOOL_ID,
  APP_CLOSE_TOOL_ID,
  SYSTEM_CONTROL_TOOL_ID,
  createAppOpenToolDefinition,
  createAppCloseToolDefinition,
  createSystemControlToolDefinition,
  createAppOpenImplementation,
  createAppCloseImplementation,
  createSystemControlImplementation
} from './app-tools.js';
export {
  MEDIA_GENERATE_IMAGE_TOOL_ID,
  MEDIA_GENERATE_VIDEO_TOOL_ID,
  createMediaGenerateImageToolDefinition,
  createMediaGenerateImageImplementation,
  createMediaGenerateVideoToolDefinition,
  createMediaGenerateVideoImplementation
} from './media-tools.js';
export {
  BROWSER_TOOL_ID,
  browserOpenToolDefinition,
  createBrowserOpenImplementation,
  createBrowserUrlValidator,
  type BrowserToolDependencies
} from './browser-tool.js';
export { ApprovalError, type ApprovalService } from './approval-service.js';
export { type PendingInvocationRecord, type PendingInvocationStore } from './pending-store.js';

export { ProposalValidationError, type ProposalValidator } from './proposal.js';

export {
  InvalidToolDefinitionError,
  ToolRegistrationError,
  type ToolRegistry
} from './registry.js';

export {
  ToolRunnerError,
  type ToolRunner,
  type ArgumentValidator,
  type ArgumentValidationOutcome
} from './runner.js';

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
  /** Optional task repository for task tools. */
  tasks?: TaskRepository | undefined;
  /** Optional memory writer for memory.remember tool. */
  memoryWriter?: MemoryWriter | undefined;
  /** Optional memory remover for memory.forget tool. */
  memoryRemover?: MemoryRemover | undefined;
  /** Optional memory lister for memory.list tool. */
  memoryLister?: MemoryLister | undefined;
  /** Optional browser configuration to enable `browser.open`. Gated and unconstructed by default. */
  browser?: BrowserToolDependencies | undefined;
  /** Optional email provider for Phase 6 email tools (email.search, email.read, email.draft_create). */
  emailProvider?: EmailProvider | undefined;
  /** Optional calendar provider for Phase 7 calendar tools (calendar.list, calendar.create, etc.). */
  calendarProvider?: CalendarProvider | undefined;
  /** Optional content publishing provider for Phase 10 content tools (content.publish). */
  contentPublishProvider?: ContentPublishProvider | undefined;
}

/** Used only when no workspaceDir is supplied (tests, or callers that never touch file tools). */
const DEFAULT_WORKSPACE_DIR = resolve(process.cwd(), 'workspace');

/**
 * Creates the application-owned tool security system.
 */
export function createToolSystem(
  database?: DatabaseSync,
  workspaceDir?: string,
  options: ToolSystemOptions = {}
): ToolSystem {
  const registry = createToolRegistry();
  const resolvedWorkspaceDir = workspaceDir ?? DEFAULT_WORKSPACE_DIR;

  registry.register(echoToolDefinition);
  registry.register(financeTransferToolDefinition);
  registry.register(createFileReadToolDefinition());
  registry.register(createListDirectoryToolDefinition());
  registry.register(createFileWriteToolDefinition());
  registry.register(createFileDeleteToolDefinition());
  registry.register(createCalculatorToolDefinition());
  registry.register(createDateTimeToolDefinition());
  registry.register(createSystemInfoToolDefinition());
  registry.register(createShellExecuteToolDefinition());
  registry.register(createContentDraftToolDefinition());
  registry.register(createContentPreviewToolDefinition());
  registry.register(createContentPublishToolDefinition());
  registry.register(createContentBulkPublishToolDefinition());
  registry.register(createContentAutopostToolDefinition());
  registry.register(createCrmLookupToolDefinition());
  registry.register(createCrmInteractionLogToolDefinition());
  registry.register(createCrmGenerateReportToolDefinition());
  registry.register(createCrmClientUpdateToolDefinition());
  registry.register(createCrmExportContactsToolDefinition());
  registry.register(createCrmMassOutreachToolDefinition());
  registry.register(createAntigravityOpenToolDefinition());
  registry.register(createAntigravityCommandToolDefinition());
  registry.register(createAppOpenToolDefinition());
  registry.register(createAppCloseToolDefinition());
  registry.register(createSystemControlToolDefinition());
  registry.register(createWebSearchToolDefinition());
  registry.register(createMediaGenerateImageToolDefinition());
  registry.register(createMediaGenerateVideoToolDefinition());
  registry.register(createScreenInspectToolDefinition());
  registry.register(createClipboardReadToolDefinition());
  registry.register(createClipboardWriteToolDefinition());
  registry.register(createMacroRunToolDefinition());
  registry.register(createSystemBriefingToolDefinition());
  registry.register(createSystemDiagnosticsToolDefinition());
  registry.register(createFileFindToolDefinition());
  registry.register(createFileSearchContentToolDefinition());
  registry.register(createDesktopActToolDefinition());
  registry.register(createBrowserActToolDefinition());
  registry.register(createHandlesListToolDefinition());
  registry.register(createHandlesOpenToolDefinition());

  if (options.tasks) {
    registry.register(createTaskCreateToolDefinition());
    registry.register(createTaskListToolDefinition());
    registry.register(createTaskUpdateToolDefinition());
    registry.register(createTaskDeleteToolDefinition());
  }

  if (options.memoryWriter) {
    registry.register(createMemoryRememberToolDefinition());
  }

  if (options.memoryRemover) {
    registry.register(createMemoryForgetToolDefinition());
  }

  if (options.memoryLister) {
    registry.register(createMemoryListToolDefinition());
  }

  if (options.browser) {
    registry.register(browserOpenToolDefinition);
  }

  if (options.emailProvider) {
    registry.register(createEmailSearchToolDefinition());
    registry.register(createEmailReadToolDefinition());
    registry.register(createEmailDraftCreateToolDefinition());
    registry.register(createEmailSendToolDefinition());
  }

  if (options.calendarProvider) {
    registry.register(createCalendarListToolDefinition());
    registry.register(createCalendarGetToolDefinition());
    registry.register(createCalendarCreateToolDefinition());
    registry.register(createCalendarUpdateToolDefinition());
    registry.register(createCalendarDeleteToolDefinition());
    registry.register(createCalendarPurgeToolDefinition());
  }

  const policy = createPolicyGateway();
  const permissions = createPermissionGateway();
  const capabilityTokens = createCapabilityService();
  const audit = database
    ? createSqliteAuditService(database, { auditKey: options.auditKey })
    : createAuditService();

  let pendingDatabase = database;

  if (pendingDatabase === undefined) {
    pendingDatabase = new DatabaseSync(':memory:');
    pendingDatabase.exec(PENDING_INVOCATIONS_SCHEMA_SQL);
    pendingDatabase.exec(EMERGENCY_STOP_SCHEMA_SQL);
  }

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

  runner.registerImplementation(echoToolDefinition.id, echoToolImplementation);
  runner.registerImplementation(
    FILE_READ_TOOL_ID,
    createFileReadImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    FILE_LIST_DIRECTORY_TOOL_ID,
    createListDirectoryImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    FILE_WRITE_TOOL_ID,
    createFileWriteImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    FILE_DELETE_TOOL_ID,
    createFileDeleteImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(CALCULATOR_TOOL_ID, calculatorToolImplementation);
  runner.registerImplementation(DATE_TIME_TOOL_ID, dateTimeToolImplementation);
  runner.registerImplementation(SYSTEM_INFO_TOOL_ID, systemInfoToolImplementation);
  runner.registerImplementation(
    SHELL_EXECUTE_TOOL_ID,
    createShellExecuteImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    CONTENT_DRAFT_TOOL_ID,
    createContentDraftImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    CONTENT_PREVIEW_TOOL_ID,
    createContentPreviewImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    CONTENT_PUBLISH_TOOL_ID,
    createContentPublishImplementation(
      pendingDatabase,
      options.contentPublishProvider ?? new MockContentPublishProvider()
    )
  );
  runner.registerImplementation(
    CRM_LOOKUP_TOOL_ID,
    createCrmLookupToolImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    CRM_INTERACTION_LOG_TOOL_ID,
    createCrmInteractionLogToolImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    CRM_GENERATE_REPORT_TOOL_ID,
    createCrmGenerateReportToolImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    CRM_CLIENT_UPDATE_TOOL_ID,
    createCrmClientUpdateToolImplementation(pendingDatabase)
  );
  runner.registerImplementation(
    ANTIGRAVITY_OPEN_TOOL_ID,
    createAntigravityOpenImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    ANTIGRAVITY_COMMAND_TOOL_ID,
    createAntigravityCommandImplementation()
  );
  runner.registerImplementation(APP_OPEN_TOOL_ID, createAppOpenImplementation());
  runner.registerImplementation(APP_CLOSE_TOOL_ID, createAppCloseImplementation());
  runner.registerImplementation(SYSTEM_CONTROL_TOOL_ID, createSystemControlImplementation());
  runner.registerImplementation(WEB_SEARCH_TOOL_ID, createWebSearchImplementation());
  runner.registerImplementation(
    MEDIA_GENERATE_IMAGE_TOOL_ID,
    createMediaGenerateImageImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    MEDIA_GENERATE_VIDEO_TOOL_ID,
    createMediaGenerateVideoImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    SCREEN_INSPECT_TOOL_ID,
    createScreenInspectImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(CLIPBOARD_READ_TOOL_ID, createClipboardReadImplementation());
  runner.registerImplementation(CLIPBOARD_WRITE_TOOL_ID, createClipboardWriteImplementation());
  runner.registerImplementation(MACRO_RUN_TOOL_ID, createMacroRunImplementation());
  runner.registerImplementation(
    SYSTEM_BRIEFING_TOOL_ID,
    createSystemBriefingImplementation(options.tasks)
  );
  runner.registerImplementation(
    SYSTEM_DIAGNOSTICS_TOOL_ID,
    createSystemDiagnosticsImplementation()
  );
  runner.registerImplementation(
    FILE_FIND_TOOL_ID,
    createFileFindImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    FILE_SEARCH_CONTENT_TOOL_ID,
    createFileSearchContentImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    DESKTOP_ACT_TOOL_ID,
    createDesktopActImplementation(resolvedWorkspaceDir)
  );
  runner.registerImplementation(
    BROWSER_ACT_TOOL_ID,
    createBrowserActImplementation()
  );
  runner.registerImplementation(HANDLES_LIST_TOOL_ID, createHandlesListImplementation());
  runner.registerImplementation(HANDLES_OPEN_TOOL_ID, createHandlesOpenImplementation());

  if (options.tasks) {
    runner.registerImplementation(
      TASK_CREATE_TOOL_ID,
      createTaskCreateImplementation(options.tasks)
    );
    runner.registerImplementation(TASK_LIST_TOOL_ID, createTaskListImplementation(options.tasks));
    runner.registerImplementation(
      TASK_UPDATE_TOOL_ID,
      createTaskUpdateImplementation(options.tasks)
    );
    runner.registerImplementation(
      TASK_DELETE_TOOL_ID,
      createTaskDeleteImplementation(options.tasks)
    );
  }

  if (options.memoryWriter) {
    runner.registerImplementation(
      MEMORY_REMEMBER_TOOL_ID,
      createMemoryRememberImplementation(options.memoryWriter)
    );
  }

  if (options.memoryRemover) {
    runner.registerImplementation(
      MEMORY_FORGET_TOOL_ID,
      createMemoryForgetImplementation(options.memoryRemover)
    );
  }

  if (options.memoryLister) {
    runner.registerImplementation(
      MEMORY_LIST_TOOL_ID,
      createMemoryListImplementation(options.memoryLister)
    );
  }

  if (options.browser) {
    runner.registerArgumentValidator(BROWSER_TOOL_ID, createBrowserUrlValidator(), 4096);
    runner.registerImplementation(
      BROWSER_TOOL_ID,
      createBrowserOpenImplementation(options.browser)
    );
  }

  if (options.emailProvider) {
    runner.registerImplementation(
      EMAIL_SEARCH_TOOL_ID,
      createEmailSearchImplementation(options.emailProvider)
    );
    runner.registerImplementation(
      EMAIL_READ_TOOL_ID,
      createEmailReadImplementation(options.emailProvider)
    );
    runner.registerImplementation(
      EMAIL_DRAFT_CREATE_TOOL_ID,
      createEmailDraftCreateImplementation(options.emailProvider)
    );
    runner.registerImplementation(EMAIL_SEND_TOOL_ID, emailSendImplementation);
  }

  if (options.calendarProvider) {
    runner.registerImplementation(
      CALENDAR_LIST_TOOL_ID,
      createCalendarListImplementation(options.calendarProvider)
    );
    runner.registerImplementation(
      CALENDAR_GET_TOOL_ID,
      createCalendarGetImplementation(options.calendarProvider)
    );
    runner.registerImplementation(
      CALENDAR_CREATE_TOOL_ID,
      createCalendarCreateImplementation(options.calendarProvider)
    );
    runner.registerImplementation(
      CALENDAR_UPDATE_TOOL_ID,
      createCalendarUpdateImplementation(options.calendarProvider)
    );
    runner.registerImplementation(
      CALENDAR_DELETE_TOOL_ID,
      createCalendarDeleteImplementation(options.calendarProvider)
    );
    runner.registerImplementation(CALENDAR_PURGE_TOOL_ID, calendarPurgeImplementation);
  }

  const capability = createCapabilityView(registry);
  const proposalValidator = createProposalValidator(registry);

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
