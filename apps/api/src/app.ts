import type {
  ApprovalAuditEventList,
  ApprovalErrorCode,
  ApprovalRequest,
  ApprovalResponse,
  AuditChainVerificationResult,
  AuditEventList,
  AuditVerificationReport,
  ContentDraftV1,
  CorrectMemoryRequest,
  CreateMemoryRequest,
  CreateScheduledRoutineRequest,
  CreateTaskRequest,
  DraftContentInput,
  EmergencyStopStatus,
  MemoryExport,
  MemoryForgetResult,
  MemoryItem,
  MemoryItemList,
  MemoryRetrievalSensitivity,
  MemoryScope,
  MemoryType,
  OrchestrateRequest,
  OrchestrateResponse,
  PendingInvocation,
  PendingInvocationList,
  PlanExecutionReportV1,
  ScheduledRoutineV1,
  ServiceStatus,
  Task,
  TaskList,
  TaskStatus,
  UpdateScheduledRoutineRequest,
  UpdateTaskRequest,
  WorkflowRoutineV1,
  WorkspaceFileContent,
  WorkspaceFileEntry,
  WorkspaceFileList,
  ClientLifecycleStage,
  ClientRecordV1,
  ClientInteractionV1,
  ActiveModelOption,
  LLMProviderType,
  LLMProvidersStatusResponse
} from '@ultron/contracts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import { indexVectorDocument, searchVectorRag } from './memory/vector-rag.js';
import {
  analyzePageTeardownFromHtml,
  auditWebsiteLink,
  fetchPageHtml,
  generateSeoKeywords,
  inspectTrackingTagsFromHtml,
  triggerHandleWebhook
} from './tools/handles-intel.js';
import {
  buildUtmUrl,
  checkAllHandlesHealth,
  createHandlesOpenImplementation,
  deleteSocialHandle,
  dispatchCampaignBrief,
  getHandlesAnalytics,
  incrementHandleClick,
  loadHandleSnapshots,
  loadSocialHandles,
  snapshotHandlePage,
  upsertSocialHandle,
  type HandleCategory
} from './tools/handles.js';
import { z } from 'zod';
import { AUTHORIZED_BROWSER_REVIEW_TOKEN, type AppConfig } from './config.js';
import { openDatabase, type DatabaseConnection } from './database.js';
import { createLLMProvider, MultiProviderRouter } from './llm/index.js';
import type { LLMProvider } from './llm/provider.js';
import {
  createMemoryPromptContext,
  createMemoryRepository,
  createMemoryRetrievalService,
  MemoryError,
  type MemoryErrorCode,
  type MemoryPromptContext
} from './memory/index.js';
import {
  createOrchestrator,
  MAX_INPUT_LENGTH,
  MAX_PROMPT_MEMORY_ITEMS,
  OrchestrationError
} from './orchestrator/index.js';
import { PlanExecutionEngine } from './orchestrator/planner.js';
import { RoutineManager } from './orchestrator/routines.js';
import { RoutineScheduler } from './orchestrator/scheduler.js';
import {
  CONTENT_DRAFT_TOOL_ID,
  CONTENT_PREVIEW_TOOL_ID,
  CONTENT_PUBLISH_TOOL_ID
} from './tools/content.js';
import {
  CRM_LOOKUP_TOOL_ID,
  CRM_INTERACTION_LOG_TOOL_ID,
  CRM_GENERATE_REPORT_TOOL_ID,
  CRM_CLIENT_UPDATE_TOOL_ID
} from './tools/crm.js';
import { SqliteEncryptedTokenVault } from './security/token-vault.js';
import { GoogleOAuthService } from './auth/google-oauth.js';
import { API_TOKEN_PATTERN, loadOrCreateApiToken } from './security/api-token.js';
import {
  createEphemeralAuditKey,
  loadOrCreateAuditKey,
  type AuditKeyMaterial
} from './security/audit-key.js';
import { buildHostAllowlist } from './security/network.js';
import { registerRequestGuard } from './security/request-guard.js';
import { createTaskRepository } from './tasks.js';
import { reconcileUnresolvedIntents, type AuditService } from './tools/audit.js';
import { auditHistoryIsSealed } from './tools/audit-sqlite.js';
import {
  ApprovalError,
  createToolSystem,
  resolveWorkspacePath,
  type PendingInvocationRecord,
  type BrowserToolDependencies,
  type EmailProvider,
  type CalendarProvider,
  MockEmailProvider,
  MockCalendarProvider,
  GoogleCalendarProvider
} from './tools/index.js';
import { CliDockerExecutor, BrowserSupervisor, type DockerExecutor } from './browser/index.js';
import { runBrowserStartupSelfChecks } from './browser/self-check.js';
import {
  BROWSER_TOOL_ID,
  browserOpenToolDefinition,
  createBrowserOpenImplementation,
  createBrowserUrlValidator
} from './tools/browser-tool.js';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { isProhibitedCommand } from './tools/shell.js';

export interface UltronApp {
  app: FastifyInstance;
  close(): Promise<void>;
}

/**
 * Optional collaborators, so tests and embedders can supply their own without
 * touching global state. Production startup passes none of them.
 */
export interface AppDependencies {
  /**
   * A pre-made API token. When omitted, the per-install token is loaded from
   * (or created at) config.apiTokenPath. Must match the 43-character format.
   */
  apiToken?: string;
  /** Replaces the provider selected by config - used by tests to script model output. */
  llmProvider?: LLMProvider;
  /**
   * A pre-made audit key (ADR-022). When omitted, the key is loaded from (or
   * created at) config.auditKeyPath, or generated in memory for an in-memory database.
   */
  auditKey?: AuditKeyMaterial;
  /**
   * Opt in to retrieved memory in prompts (ADR-027). `scope` is the
   * application-owned owner/workspace whose memory may be used; there is no
   * authenticated identity yet, so production startup passes nothing and
   * prompts contain no memory. `sensitivity` defaults to `normal_only`.
   * Neither value can come from a request, the model or memory content.
   * Refused together with ULTRON_ALLOW_REMOTE_LLM, because memory must not be
   * sent off this machine without a consent mechanism that does not exist yet.
   */
  memory?: { scope: MemoryScope; sensitivity?: MemoryRetrievalSensitivity };
  /** Optional browser dependencies to inject browser.open. Closed by default. */
  browser?: BrowserToolDependencies | undefined;
  /** Optional DockerExecutor collaborator (used by tests to inject fake docker). */
  docker?: DockerExecutor | undefined;
  /** Optional email provider for Phase 6 email tools. Defaults to mock provider. */
  emailProvider?: EmailProvider | undefined;
  /** Optional calendar provider for Phase 7 calendar tools. Defaults to mock provider. */
  calendarProvider?: CalendarProvider | undefined;
}

const VERIFICATION_FAILED: AuditChainVerificationResult = Object.freeze({
  valid: false,
  brokenAtIndex: null,
  reason: 'the chain could not be verified',
  category: 'internal_error'
});

/** Verification must never throw into the route or startup: an error is an invalid result. */
function safeVerify(verify: () => AuditChainVerificationResult): AuditChainVerificationResult {
  try {
    return verify();
  } catch {
    return VERIFICATION_FAILED;
  }
}

function verifyBothAuditChains(audit: AuditService): {
  valid: boolean;
  tool: { valid: boolean; category?: string; reason?: string };
  approval: { valid: boolean; category?: string; reason?: string };
} {
  const summarise = (
    result: AuditChainVerificationResult
  ): { valid: boolean; category?: string; reason?: string } =>
    result.valid
      ? { valid: true }
      : {
          valid: false,
          ...(result.category === undefined ? {} : { category: result.category }),
          reason: result.reason ?? 'unknown'
        };
  const tool = summarise(safeVerify(() => audit.verifyEvents()));
  const approval = summarise(safeVerify(() => audit.verifyApprovalEvents()));

  return { valid: tool.valid && approval.valid, tool, approval };
}

function resolveAuditKey(
  config: AppConfig,
  dependencies: AppDependencies,
  database: DatabaseConnection
): AuditKeyMaterial {
  if (dependencies.auditKey !== undefined) {
    return dependencies.auditKey;
  }

  // A missing key is regenerated only for a history that was never sealed.
  return config.auditKeyPath === undefined
    ? createEphemeralAuditKey()
    : loadOrCreateAuditKey(config.auditKeyPath, {
        allowCreate: !auditHistoryIsSealed(database.db)
      });
}

function resolveApiToken(
  config: AppConfig,
  dependencies: AppDependencies
): { token: string; permissionsRestricted: boolean } {
  if (dependencies.apiToken !== undefined) {
    if (!API_TOKEN_PATTERN.test(dependencies.apiToken)) {
      throw new Error('The supplied API token does not have the required format.');
    }

    return { token: dependencies.apiToken, permissionsRestricted: true };
  }

  const loaded = loadOrCreateApiToken(config.apiTokenPath);

  return { token: loaded.token, permissionsRestricted: loaded.permissionsRestricted };
}

const createTaskSchema = z.object({
  title: z
    .string()
    .min(1, 'title must not be empty')
    .max(500, 'title must not exceed 500 characters'),
  description: z.string().max(5000, 'description must not exceed 5000 characters').optional()
});

const updateTaskSchema = z.object({
  title: z
    .string()
    .min(1, 'title must not be empty')
    .max(500, 'title must not exceed 500 characters')
    .optional(),
  description: z.string().max(5000, 'description must not exceed 5000 characters').optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']).optional()
});

const imageAttachmentSchema = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  data: z
    .string()
    .min(1, 'image data must not be empty')
    .max(7 * 1024 * 1024, 'image base64 data must not exceed 7MB'),
  name: z.string().max(256).optional()
});

const chatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(MAX_INPUT_LENGTH),
  images: z.array(imageAttachmentSchema).max(5).optional()
});

const orchestrateSchema = z.object({
  input: z
    .string()
    .min(1, 'input must not be empty')
    .max(MAX_INPUT_LENGTH, `input must not exceed ${MAX_INPUT_LENGTH.toString()} characters`)
    .refine((s) => s.trim().length > 0, 'input must not be whitespace only'),
  history: z.array(chatMessageSchema).max(20).optional(),
  model: z.string().max(128).optional(),
  images: z.array(imageAttachmentSchema).max(5).optional(),
  conversationId: z.string().max(128).optional()
});

/*
 * A decision names the pending invocation by id (ADR-018). toolId and
 * arguments are optional consistency checks: if present they must match the
 * stored invocation exactly, otherwise the request is refused. They are never
 * used to choose what runs. The schema is strict, so a client cannot smuggle
 * in policy, risk, capability or replacement-argument fields.
 */
/** Characters an invocation id may contain (the application generates UUIDs). */
const INVOCATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Approval bodies carry an id and, optionally, the arguments being confirmed. */
const APPROVAL_BODY_LIMIT_BYTES = 32 * 1024;

const decisionSchema = z
  .object({
    invocationId: z
      .string()
      .min(1, 'invocationId must not be empty')
      .regex(INVOCATION_ID_PATTERN, 'invocationId has an invalid format'),
    toolId: z.string().min(1).max(128).optional(),
    arguments: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const APPROVAL_ERROR_STATUS: Record<ApprovalErrorCode, number> = {
  unknown_invocation: 404,
  invocation_mismatch: 409,
  invocation_expired: 410,
  invocation_not_pending: 409,
  tool_blocked: 403,
  unknown_tool: 409,
  approval_not_required: 409,
  integrity_error: 500,
  execution_unavailable: 500,
  emergency_stopped: 423
};

const MEMORY_ERROR_STATUS: Record<MemoryErrorCode, number> = {
  invalid_input: 400,
  sensitive_opt_in_required: 400,
  duplicate_memory: 409,
  not_found: 404,
  already_superseded: 409,
  immutable_field: 400,
  integrity_error: 500,
  limit_exceeded: 413,
  storage_error: 500
};

function toPendingInvocation(record: PendingInvocationRecord): PendingInvocation {
  return {
    invocationId: record.invocationId,
    toolId: record.toolId,
    arguments: record.arguments,
    argumentsFingerprint: record.argumentsFingerprint,
    status: record.status,
    createdAt: new Date(record.createdAtMs).toISOString(),
    expiresAt: new Date(record.expiresAtMs).toISOString(),
    ...(record.decidedAtMs === null
      ? {}
      : { decidedAt: new Date(record.decidedAtMs).toISOString() }),
    ...(record.completedAtMs === null
      ? {}
      : { completedAt: new Date(record.completedAtMs).toISOString() })
  };
}

export function buildApp(config: AppConfig, dependencies: AppDependencies = {}): UltronApp {
  // Resolve the credential first: a bad token file must fail startup before
  // any other resource (such as the database handle) is opened.
  const apiToken = resolveApiToken(config, dependencies);

  const database: DatabaseConnection = openDatabase(config.databasePath);
  const tasks = createTaskRepository(database.db);
  const memoryRepository = createMemoryRepository(database.db);
  const memoryScope: MemoryScope = dependencies.memory?.scope ?? {
    ownerId: 'default-owner',
    workspaceId: 'default-workspace'
  };
  const llmProvider = dependencies.llmProvider ?? createLLMProvider(config);

  /*
   * Memory composition (ADR-027). The concrete repository and retrieval
   * service are built here and only a narrow, scoped prompt context is handed
   * to the orchestrator. A bad scope or policy fails startup (fail closed).
   */
  let memoryContext: MemoryPromptContext | undefined;

  if (dependencies.memory !== undefined) {
    try {
      if (config.allowRemoteLlm) {
        throw new Error(
          'memory in prompts cannot be combined with ULTRON_ALLOW_REMOTE_LLM: ' +
            'retrieved memory must not leave this machine without a consent mechanism'
        );
      }

      memoryContext = createMemoryPromptContext({
        retrieval: createMemoryRetrievalService(memoryRepository),
        scope: dependencies.memory.scope,
        limit: MAX_PROMPT_MEMORY_ITEMS,
        ...(dependencies.memory.sensitivity === undefined
          ? {}
          : { sensitivity: dependencies.memory.sensitivity })
      });
    } catch (error) {
      database.close();
      throw error;
    }
  }

  /*
   * The tool system is application-owned.
   *
   * The LLM receives no direct access to tool implementations.
   * Tool proposals must pass through:
   *
   *   proposal validation
   *        |
   *   trusted registry
   *        |
   *   policy
   *        |
   *   permission
   *        |
   *   audit
   *        |
   *   tool runner
   *
   * This keeps the model outside the security boundary.
   */
  let auditKey: AuditKeyMaterial;

  try {
    auditKey = resolveAuditKey(config, dependencies, database);
  } catch (error) {
    // Do not leave the database open when the audit key cannot be established.
    database.close();
    throw error;
  }

  /* Google OAuth 2.0 PKCE & Encrypted Token Vault (Phase 6b & Phase 7) */
  const tokenVault = new SqliteEncryptedTokenVault(database.db, apiToken.token);
  const googleOAuth = new GoogleOAuthService(
    {
      clientId: process.env['GOOGLE_CLIENT_ID'] || 'ultron-local.apps.googleusercontent.com',
      clientSecret: process.env['GOOGLE_CLIENT_SECRET'] || 'local-secret',
      redirectUri: process.env['GOOGLE_REDIRECT_URI'] || 'http://localhost:5173/auth/callback'
    },
    tokenVault
  );

  const emailProvider = dependencies.emailProvider ?? new MockEmailProvider();
  const calendarProvider =
    dependencies.calendarProvider ??
    new GoogleCalendarProvider(
      () => googleOAuth.getValidAccessToken(),
      new MockCalendarProvider()
    );

  const toolSystem = createToolSystem(database.db, config.workspaceDir, {
    approvalTtlMs: config.approvalTtlMs,
    auditKey,
    tasks,
    browser: dependencies.browser,
    emailProvider,
    calendarProvider,
    memoryWriter: (content, type) => {
      const lower = content.toLowerCase();
      // Auto-supersede previous conflicting statements (e.g. name update)
      if (lower.includes('name is') || lower.startsWith('my name is')) {
        const existing = memoryRepository.search(memoryScope, {
          phrase: 'name',
          terms: ['name'],
          types: null,
          includeSensitive: false,
          pinnedOnly: false,
          limit: 10
        });
        const nameItems = existing.filter((m) => m.item.content.toLowerCase().includes('name is'));
        if (nameItems.length > 0) {
          const primary = nameItems[0]!;
          const updated = memoryRepository.correct(memoryScope, primary.item.id, {
            type: (type ?? 'fact') as MemoryType,
            content,
            confidence: 0.95,
            source: { kind: 'user', reference: null },
            pinned: true
          });
          for (let i = 1; i < nameItems.length; i++) {
            try {
              memoryRepository.forget(memoryScope, nameItems[i]!.item.id);
            } catch {
              // ignore
            }
          }
          return {
            id: updated.id,
            content: updated.content,
            type: updated.type,
            status: 'superseded_and_stored'
          };
        }
      }

      try {
        const item = memoryRepository.create(memoryScope, {
          type: (type ?? 'fact') as MemoryType,
          content,
          confidence: 0.95,
          source: { kind: 'user', reference: null },
          pinned: true
        });
        return { id: item.id, content: item.content, type: item.type, status: 'stored' };
      } catch (err) {
        if (err instanceof MemoryError && err.code === 'duplicate_memory') {
          return { content, type: type ?? 'fact', status: 'already_stored' };
        }
        throw err;
      }
    },
    memoryRemover: ({ id, query }) => {
      if (id) {
        const deleted = memoryRepository.forget(memoryScope, id);
        return { deleted, status: deleted > 0 ? 'forgotten' : 'not_found' };
      }
      if (query) {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        const matches = memoryRepository.search(memoryScope, {
          phrase: query,
          terms: terms.length > 0 ? terms : [query.toLowerCase()],
          types: null,
          includeSensitive: false,
          pinnedOnly: false,
          limit: 10
        });
        let totalDeleted = 0;
        for (const m of matches) {
          totalDeleted += memoryRepository.forget(memoryScope, m.item.id);
        }
        return { deleted: totalDeleted, status: totalDeleted > 0 ? 'forgotten' : 'not_found' };
      }
      return { deleted: 0, status: 'not_found' };
    },
    memoryLister: ({ query, type }) => {
      if (query) {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        const matches = memoryRepository.search(memoryScope, {
          phrase: query,
          terms: terms.length > 0 ? terms : [query.toLowerCase()],
          types: type ? [type as MemoryType] : null,
          includeSensitive: false,
          pinnedOnly: false,
          limit: 20
        });
        return {
          count: matches.length,
          memories: matches.map((m) => ({
            id: m.item.id,
            type: m.item.type,
            content: m.item.content
          }))
        };
      }
      const list = memoryRepository.list(memoryScope, {
        ...(type ? { type: type as MemoryType } : {}),
        limit: 20
      });
      return {
        count: list.length,
        memories: list.map((item) => ({ id: item.id, type: item.type, content: item.content }))
      };
    }
  });

  /*
   * Any invocation still 'executing' belongs to a previous process that died
   * mid-run. Its outcome is unknown, so it is marked interrupted and never
   * retried (ADR-018).
   */
  toolSystem.approvals.recoverInterruptedOnStartup();

  const orchestrator = createOrchestrator(
    llmProvider,
    toolSystem.proposalValidator,
    toolSystem.runner,
    toolSystem.capability,
    memoryContext,
    toolSystem.permissions
  );

  const app = Fastify({
    bodyLimit: 50 * 1024 * 1024, // 50MB limit to support multimodal images, screenshots, and workspace files
    logger: {
      level: config.logLevel,
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.token',
        '*.secret'
      ]
    }
  });

  /*
   * Verify both audit chains at startup (ADR-023). A failure is logged by
   * category and fixed reason text only - never with stored values or key material - and execution
   * intents are not reconciled, because that would append to a chain that
   * cannot be trusted. The runner and approval service independently refuse
   * to write while the head fails verification, so the service fails closed.
   */
  const startupVerification = verifyBothAuditChains(toolSystem.audit);

  if (!startupVerification.valid) {
    app.log.error(
      { tool: startupVerification.tool, approval: startupVerification.approval },
      'Audit verification failed at startup; audit writes are refused until the log is restored.'
    );
  }

  /*
   * Close execution intents left unresolved by a crash or restart (ADR-021).
   * A failure here must not stop the service: the runner already refuses to
   * execute when it cannot write audit events, and the next start retries.
   */
  try {
    const closed = startupVerification.valid ? reconcileUnresolvedIntents(toolSystem.audit) : 0;

    if (closed > 0) {
      app.log.warn(
        { interruptedIntents: closed },
        'Closed unresolved execution intents from a previous run as interrupted.'
      );
    }
  } catch (error) {
    app.log.error({ err: error }, 'Could not reconcile unresolved execution intents.');
  }

  /*
   * Local API trust boundary (ADR-017). Registered before any route so the
   * Host/Origin/token checks run first for every request, including requests
   * for unknown routes.
   */
  registerRequestGuard(app, {
    apiToken: apiToken.token,
    allowedHosts: buildHostAllowlist(config.allowedHosts),
    allowedOrigins: new Set(config.allowedOrigins)
  });

  if (!apiToken.permissionsRestricted) {
    app.log.warn(
      'Could not confirm that the API token file is readable only by the current user. ' +
        'Check the file permissions manually.'
    );
  }

  /*
   * Sandboxed browser capability dual-key enablement gate (ADR-029 M10, OP-6, OD-9).
   *
   * Both conditions are strictly required:
   * 1. ULTRON_ENABLE_BROWSER=true
   * 2. ULTRON_BROWSER_REVIEW_TOKEN matching AUTHORIZED_BROWSER_REVIEW_TOKEN
   *
   * When enabled, fail-closed startup self-checks verify:
   * - Docker daemon is available
   * - Supervisor is not in persistent POISONED state
   * - Orphan container sweep succeeds with zero lingering containers
   *
   * Any failure leaves the capability unregistered.
   */
  const browserGateOpen =
    config.enableBrowser && config.browserReviewToken === AUTHORIZED_BROWSER_REVIEW_TOKEN;

  app.addHook('onReady', async () => {
    if (!dependencies.browser && browserGateOpen) {
      const docker = dependencies.docker ?? new CliDockerExecutor();
      const supervisor = new BrowserSupervisor({
        database: database.db,
        docker,
        audit: toolSystem.audit
      });

      const check = await runBrowserStartupSelfChecks({ supervisor, docker });

      if (!check.ok) {
        app.log.warn(
          { code: check.code, reason: check.reason },
          'Browser capability gate is open but startup self-check failed; tool unregistered.'
        );
        return;
      }

      toolSystem.registry.register(browserOpenToolDefinition);
      toolSystem.runner.registerArgumentValidator(
        BROWSER_TOOL_ID,
        createBrowserUrlValidator(),
        4096
      );
      toolSystem.runner.registerImplementation(
        BROWSER_TOOL_ID,
        createBrowserOpenImplementation({ supervisor })
      );

      app.log.info('Browser capability (browser.open) enabled and registered successfully.');
    }
  });

  /*
   * The only route reachable without the API token. It reveals liveness and a
   * timestamp, nothing else, and is still subject to the Host/Origin checks.
   */
  app.get('/v1/status', { config: { public: true } }, async (): Promise<ServiceStatus> => ({
    status: 'ok',
    service: 'ultron-api',
    timestamp: new Date().toISOString()
  }));

  app.get('/v1/daemon/status', async () => {
    const candidates = [
      resolve(process.cwd(), 'data', 'daemon_heartbeat.json'),
      resolve(process.cwd(), '..', '..', 'data', 'daemon_heartbeat.json')
    ];
    for (const p of candidates) {
      if (existsSync(p)) {
        try {
          const data = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
          const ts = typeof data['timestamp'] === 'number' ? data['timestamp'] : 0;
          const alive = Date.now() / 1000 - ts < 30;
          return { online: alive, ...data };
        } catch {
          // ignore malformed heartbeat
        }
      }
    }
    return { online: false };
  });

  app.get('/v1/handles', async () => {
    return { handles: loadSocialHandles() };
  });

  app.put<{
    Body: {
      platform: string;
      label?: string;
      handle?: string;
      url?: string;
      enabled?: boolean;
      category?: HandleCategory;
      pinned?: boolean;
    };
  }>('/v1/handles', async (request, reply) => {
    const body = request.body;
    if (!body || typeof body.platform !== 'string' || !body.platform.trim()) {
      return reply.status(400).send({ error: { code: 'invalid_input', message: 'platform is required' } });
    }
    const handles = upsertSocialHandle(body);
    return { handles };
  });

  app.post<{ Params: { platform: string } }>('/v1/handles/:platform/open', async (request) => {
    incrementHandleClick(request.params.platform);
    const impl = createHandlesOpenImplementation();
    return impl(
      { platform: request.params.platform },
      { invocationId: `handle-${Date.now()}`, signal: new AbortController().signal }
    );
  });

  app.delete<{ Params: { platform: string } }>('/v1/handles/:platform', async (request) => {
    const handles = deleteSocialHandle(request.params.platform);
    return { handles };
  });

  app.get('/v1/handles/health', async () => {
    const health = await checkAllHandlesHealth();
    return { health };
  });

  app.get('/v1/handles/snapshots', async () => {
    return { snapshots: loadHandleSnapshots() };
  });

  app.post<{ Params: { platform: string } }>('/v1/handles/:platform/snapshot', async (request, reply) => {
    try {
      const snapshot = await snapshotHandlePage(request.params.platform);
      return { snapshot };
    } catch (err) {
      return reply.status(400).send({
        error: { code: 'snapshot_failed', message: err instanceof Error ? err.message : 'Snapshot failed' }
      });
    }
  });

  app.get('/v1/handles/analytics', async () => {
    return getHandlesAnalytics();
  });

  app.post<{
    Body: { url: string; source?: string; medium?: string; campaign?: string; content?: string };
  }>('/v1/handles/utm', async (request, reply) => {
    const body = request.body;
    if (!body?.url?.trim()) {
      return reply.status(400).send({ error: { code: 'invalid_input', message: 'url is required' } });
    }
    try {
      return { utmUrl: buildUtmUrl(body.url, body) };
    } catch {
      return reply.status(400).send({ error: { code: 'invalid_url', message: 'Invalid base URL' } });
    }
  });

  app.post<{ Body: { brief: string; platforms?: string[] } }>(
    '/v1/handles/dispatch',
    async (request, reply) => {
      const body = request.body;
      if (!body?.brief?.trim()) {
        return reply.status(400).send({ error: { code: 'invalid_input', message: 'brief is required' } });
      }
      return { dispatches: dispatchCampaignBrief(body.brief, body.platforms ?? []) };
    }
  );

  // Ideas 11, 12, 15, 17, 19: Marketing Intelligence Endpoints
  app.post<{ Body: { url: string } }>('/v1/handles/teardown', async (request, reply) => {
    const url = request.body?.url?.trim();
    if (!url) return reply.status(400).send({ error: { code: 'invalid_input', message: 'url is required' } });
    try {
      const { html, finalUrl } = await fetchPageHtml(url);
      return { teardown: analyzePageTeardownFromHtml(finalUrl, html) };
    } catch (err) {
      return reply.status(400).send({ error: { code: 'teardown_failed', message: err instanceof Error ? err.message : 'Failed' } });
    }
  });

  app.post<{ Body: { url: string } }>('/v1/handles/inspect-tags', async (request, reply) => {
    const url = request.body?.url?.trim();
    if (!url) return reply.status(400).send({ error: { code: 'invalid_input', message: 'url is required' } });
    try {
      const { html, finalUrl } = await fetchPageHtml(url);
      return { tags: inspectTrackingTagsFromHtml(finalUrl, html) };
    } catch (err) {
      return reply.status(400).send({ error: { code: 'inspect_failed', message: err instanceof Error ? err.message : 'Failed' } });
    }
  });

  app.post<{ Body: { url: string } }>('/v1/handles/audit-links', async (request, reply) => {
    const url = request.body?.url?.trim();
    if (!url) return reply.status(400).send({ error: { code: 'invalid_input', message: 'url is required' } });
    try {
      return { audit: await auditWebsiteLink(url) };
    } catch (err) {
      return reply.status(400).send({ error: { code: 'audit_failed', message: err instanceof Error ? err.message : 'Failed' } });
    }
  });

  app.post<{ Body: { topic: string } }>('/v1/handles/seo-keywords', async (request, reply) => {
    const topic = request.body?.topic?.trim();
    if (!topic) return reply.status(400).send({ error: { code: 'invalid_input', message: 'topic is required' } });
    return { keywords: generateSeoKeywords(topic) };
  });

  app.post<{ Body: { webhookUrl: string; payload?: Record<string, unknown> } }>(
    '/v1/handles/webhook',
    async (request, reply) => {
      const webhookUrl = request.body?.webhookUrl?.trim();
      if (!webhookUrl || !/^https?:\/\//i.test(webhookUrl)) {
        return reply.status(400).send({ error: { code: 'invalid_input', message: 'Valid http/https webhookUrl is required' } });
      }
      return await triggerHandleWebhook(webhookUrl, request.body?.payload ?? { source: 'ultron-handles' });
    }
  );

  app.post<{ Body: { id?: string; source?: string; text: string } }>(
    '/v1/rag/index',
    async (request, reply) => {
      const body = request.body;
      if (!body?.text?.trim()) {
        return reply.status(400).send({ error: { code: 'invalid_input', message: 'text is required' } });
      }
      const chunk = await indexVectorDocument(
        {
          id: body.id?.trim() || `doc-${Date.now()}`,
          source: body.source?.trim() || 'user',
          text: body.text
        },
        { ollamaBaseUrl: config.ollamaBaseUrl }
      );
      return { chunk: { id: chunk.id, source: chunk.source, dims: chunk.embedding.length, updatedAt: chunk.updatedAt } };
    }
  );

  app.get<{ Querystring: { q?: string; topK?: string } }>(
    '/v1/rag/search',
    async (request, reply) => {
      const q = (request.query?.q ?? '').trim();
      if (!q) {
        return reply.status(400).send({ error: { code: 'invalid_input', message: 'q query parameter is required' } });
      }
      const topK = request.query?.topK ? Math.min(10, Math.max(1, parseInt(request.query.topK, 10) || 4)) : 4;
      const hits = await searchVectorRag(q, { topK, ollamaBaseUrl: config.ollamaBaseUrl });
      return { hits };
    }
  );

  app.post('/v1/power/sleep', async () => {
    const transition = toolSystem.emergencyStop.stop();
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const ps = spawn(
        'powershell',
        [
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          '& scripts/stop-daemon.ps1; taskkill /F /IM ollama.exe 2>$null; taskkill /F /IM llama-server.exe 2>$null'
        ],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      ps.unref();
    }
    return {
      ok: true,
      mode: 'sleep',
      status: { state: 'stopped', stopped: true, generation: transition.generation }
    };
  });

  app.post<{ Body?: { withVoice?: boolean } }>('/v1/power/wake', async (request) => {
    const transition = toolSystem.emergencyStop.clear();
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const ollamaProc = spawn('ollama', ['serve'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      ollamaProc.unref();
      if (request.body?.withVoice) {
        const daemonProc = spawn(
          'powershell',
          ['-ExecutionPolicy', 'Bypass', '-File', 'scripts/start-daemon.ps1'],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        daemonProc.unref();
      }
    }
    return {
      ok: true,
      mode: 'awake',
      status: { state: 'running', stopped: false, generation: transition.generation }
    };
  });

  app.post<{ Body: CreateTaskRequest }>('/v1/tasks', async (request, reply): Promise<Task> => {
    const parsed = createTaskSchema.safeParse(request.body);

    if (!parsed.success) {
      const details = parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message
      }));

      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: 'Request body is invalid.',
          requestId: request.id,
          details
        }
      });
    }

    const task = tasks.create({
      title: parsed.data.title,
      description: parsed.data.description ?? ''
    });

    return reply.status(201).send(task);
  });

  app.get<{ Querystring: { status?: TaskStatus } }>(
    '/v1/tasks',
    async (request): Promise<TaskList> => {
      const status = request.query?.status;
      return {
        tasks: tasks.list(status)
      };
    }
  );

  app.get<{ Params: { id: string } }>(
    '/v1/tasks/:id',
    async (request, reply): Promise<Task | unknown> => {
      const task = tasks.get(request.params.id);
      if (!task) {
        return reply.status(404).send({
          error: { code: 'not_found', message: 'Task not found.', requestId: request.id }
        });
      }
      return task;
    }
  );

  app.patch<{ Params: { id: string }; Body: UpdateTaskRequest }>(
    '/v1/tasks/:id',
    async (request, reply): Promise<Task | unknown> => {
      const parsed = updateTaskSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details: parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message
            }))
          }
        });
      }

      const updated = tasks.update(request.params.id, parsed.data);
      if (!updated) {
        return reply.status(404).send({
          error: { code: 'not_found', message: 'Task not found.', requestId: request.id }
        });
      }
      return updated;
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/v1/tasks/:id',
    async (request, reply): Promise<{ deleted: boolean } | unknown> => {
      const deleted = tasks.delete(request.params.id);
      if (!deleted) {
        return reply.status(404).send({
          error: { code: 'not_found', message: 'Task not found.', requestId: request.id }
        });
      }
      return { deleted: true };
    }
  );

  // ---------------------------------------------------------------------------
  // Workspace File Routes (ADR-016 single-user owner boundary)
  // ---------------------------------------------------------------------------

  app.get('/v1/workspace/files', async (request, reply): Promise<WorkspaceFileList | unknown> => {
    try {
      await mkdir(config.workspaceDir, { recursive: true });
      const entries = await readdir(config.workspaceDir, { withFileTypes: true, recursive: true });
      const files: WorkspaceFileEntry[] = [];

      for (const entry of entries) {
        // Safe relative path computation
        const parent = (entry as { parentPath?: string }).parentPath ?? config.workspaceDir;
        const entryPath = relative(config.workspaceDir, resolve(parent, entry.name)).replace(
          /\\/g,
          '/'
        );
        const fullPath = resolve(config.workspaceDir, entryPath);
        const st = await stat(fullPath).catch(() => null);

        files.push({
          name: entry.name,
          path: entryPath,
          type: entry.isDirectory() ? 'directory' : 'file',
          sizeBytes: st?.size ?? 0,
          updatedAt: st?.mtime.toISOString() ?? new Date().toISOString()
        });
      }

      return reply.send({ root: config.workspaceDir, files });
    } catch {
      return reply.send({ root: config.workspaceDir, files: [] });
    }
  });

  app.get<{ Querystring: { path?: string } }>(
    '/v1/workspace/files/content',
    async (request, reply): Promise<WorkspaceFileContent | unknown> => {
      const requestedPath = request.query.path;
      if (!requestedPath || typeof requestedPath !== 'string') {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: "Query parameter 'path' is required.",
            requestId: request.id
          }
        });
      }

      try {
        const fullPath = resolveWorkspacePath(config.workspaceDir, requestedPath);
        const content = await readFile(fullPath, 'utf8');
        const st = await stat(fullPath);
        return reply.send({
          path: requestedPath,
          content,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString()
        });
      } catch {
        return reply.status(404).send({
          error: {
            code: 'not_found',
            message: 'File not found or inaccessible.',
            requestId: request.id
          }
        });
      }
    }
  );

  app.post<{ Body: { path?: string; content?: string } }>(
    '/v1/workspace/files',
    async (request, reply): Promise<WorkspaceFileContent | unknown> => {
      const { path: requestedPath, content } = request.body ?? {};
      if (!requestedPath || typeof requestedPath !== 'string' || typeof content !== 'string') {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: "Body must contain 'path' and 'content' strings.",
            requestId: request.id
          }
        });
      }

      try {
        const fullPath = resolveWorkspacePath(config.workspaceDir, requestedPath);
        const dir = dirname(fullPath);
        await mkdir(dir, { recursive: true });
        await writeFile(fullPath, content, 'utf8');
        const st = await stat(fullPath);
        return reply.send({
          path: requestedPath,
          content,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString()
        });
      } catch {
        return reply.status(500).send({
          error: {
            code: 'storage_error',
            message: 'Failed to write file to workspace.',
            requestId: request.id
          }
        });
      }
    }
  );

  app.delete<{ Querystring: { path?: string } }>(
    '/v1/workspace/files',
    async (request, reply): Promise<{ deleted: boolean; path: string } | unknown> => {
      const requestedPath = request.query.path;
      if (!requestedPath || typeof requestedPath !== 'string') {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: "Query parameter 'path' is required.",
            requestId: request.id
          }
        });
      }

      try {
        const fullPath = resolveWorkspacePath(config.workspaceDir, requestedPath);
        await unlink(fullPath);
        return reply.send({ deleted: true, path: requestedPath });
      } catch {
        return reply.status(404).send({
          error: {
            code: 'not_found',
            message: 'File not found or cannot be deleted.',
            requestId: request.id
          }
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Workspace Terminal Execution Endpoint
  // ---------------------------------------------------------------------------

  app.post<{ Body: { command?: string; cwd?: string } }>(
    '/v1/workspace/terminal',
    async (request, reply) => {
      const rawCommand = request.body?.command;
      if (!rawCommand || typeof rawCommand !== 'string' || !rawCommand.trim()) {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: "Body must contain a non-empty 'command' string.",
            requestId: request.id
          }
        });
      }

      const trimmed = rawCommand.trim();
      const parts = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [trimmed];
      const binary = (parts[0] || '').replace(/^["']|["']$/g, '');
      const args = parts.slice(1).map((p) => p.replace(/^["']|["']$/g, ''));

      if (isProhibitedCommand(binary, args)) {
        return reply.status(403).send({
          error: {
            code: 'prohibited_command',
            message: `Command '${binary}' is blocked by security policy due to high-risk destructive patterns.`,
            requestId: request.id
          }
        });
      }

      const userCwd = typeof request.body?.cwd === 'string' ? request.body.cwd : '';
      const resolvedCwd = resolveWorkspacePath(config.workspaceDir, userCwd || '.');

      const startMs = Date.now();
      let stdout = '';
      let stderr = '';

      const isWindows = process.platform === 'win32';
      const isDirectExe = isWindows && /^(node|python|py|git)$/i.test(binary);
      const spawnBin = isWindows && !isDirectExe ? 'cmd.exe' : binary;
      const spawnArgs = isWindows && !isDirectExe ? ['/d', '/s', '/c', trimmed] : args;

      return new Promise((resolveResult) => {
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(spawnBin, spawnArgs, {
            cwd: resolvedCwd,
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
          });
        } catch (err) {
          return resolveResult(
            reply.status(200).send({
              command: trimmed,
              exitCode: -1,
              stdout: '',
              stderr: `Failed to execute '${binary}': ${err instanceof Error ? err.message : String(err)}`,
              durationMs: Date.now() - startMs
            })
          );
        }

        const MAX_BYTES = 64 * 1024;
        child.stdout?.on('data', (chunk: Buffer) => {
          if (stdout.length < MAX_BYTES) {
            stdout += chunk.toString('utf8').slice(0, MAX_BYTES - stdout.length);
          }
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderr.length < MAX_BYTES) {
            stderr += chunk.toString('utf8').slice(0, MAX_BYTES - stderr.length);
          }
        });

        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolveResult(
            reply.status(200).send({
              command: trimmed,
              exitCode: -1,
              stdout,
              stderr: `${stderr}\nExecution timed out after 15 seconds.`,
              durationMs: Date.now() - startMs,
              timedOut: true
            })
          );
        }, 15_000);

        child.on('error', (err) => {
          clearTimeout(timer);
          resolveResult(
            reply.status(200).send({
              command: trimmed,
              exitCode: -1,
              stdout,
              stderr: `Execution error: ${err.message}`,
              durationMs: Date.now() - startMs
            })
          );
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          resolveResult(
            reply.status(200).send({
              command: trimmed,
              exitCode: code ?? 0,
              stdout,
              stderr,
              durationMs: Date.now() - startMs
            })
          );
        });
      });
    }
  );

  app.post<{ Body: OrchestrateRequest }>(
    '/v1/orchestrate',
    async (request, reply): Promise<OrchestrateResponse> => {
      const parsed = orchestrateSchema.safeParse(request.body);

      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || 'input',
          message: issue.message
        }));

        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details
          }
        });
      }

      try {
        const convId = parsed.data.conversationId;
        let effectiveHistory = parsed.data.history;

        // Load conversation history from SQLite when conversationId is provided and history was not explicitly passed
        if (!effectiveHistory && convId) {
          try {
            const recent = database.db
              .prepare(
                'SELECT sender, text FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 10'
              )
              .all(convId) as Array<{ sender: string; text: string }>;

            if (recent.length > 0) {
              effectiveHistory = recent.reverse().map((r) => ({
                role: r.sender === 'assistant' ? ('assistant' as const) : ('user' as const),
                content: r.text
              }));
            }
          } catch {
            // Non-blocking in ephemeral/mock DB environments
          }
        }

        const result = await orchestrator.handle({
          input: parsed.data.input,
          ...(effectiveHistory !== undefined ? { history: effectiveHistory } : {}),
          ...(parsed.data.model !== undefined ? { model: parsed.data.model } : {}),
          ...(parsed.data.images !== undefined ? { images: parsed.data.images } : {}),
          ...(convId !== undefined ? { conversationId: convId } : {})
        });

        // Persist cross-turn dialogue history when conversationId is provided
        if (convId && result.reply) {
          try {
            const nowIso = new Date().toISOString();
            const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const userMsgId = `msg-${Date.now()}-u-${Math.random().toString(36).slice(2, 6)}`;
            const asstMsgId = `msg-${Date.now()}-a-${Math.random().toString(36).slice(2, 6)}`;

            database.db
              .prepare(
                `INSERT INTO chat_messages (id, conversation_id, sender, timestamp, text, response_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
              .run(userMsgId, convId, 'user', timeStr, parsed.data.input, null, nowIso);

            database.db
              .prepare(
                `INSERT INTO chat_messages (id, conversation_id, sender, timestamp, text, response_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
              .run(asstMsgId, convId, 'assistant', timeStr, result.reply, JSON.stringify(result), new Date().toISOString());
          } catch {
            // Non-blocking
          }
        }

        return reply.status(200).send(result);
      } catch (error) {
        if (error instanceof OrchestrationError) {
          const statusCode = error.code === 'invalid_input' ? 400 : 503;

          return reply.status(statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id
            }
          });
        }

        request.log.error({ err: error }, 'Orchestration failed unexpectedly');

        return reply.status(500).send({
          error: {
            code: 'internal_error',
            message: 'The local service could not complete the request.',
            requestId: request.id
          }
        });
      }
    }
  );

  app.get('/v1/llm/providers', async (): Promise<LLMProvidersStatusResponse> => {
    let configuredProviders: LLMProviderType[] = [];
    let defaultProvider: LLMProviderType = 'ollama';
    let availableModels: ActiveModelOption[] = [];

    if (llmProvider instanceof MultiProviderRouter) {
      configuredProviders = llmProvider.configuredProviders;
      defaultProvider = llmProvider.defaultProvider;
      availableModels = llmProvider.availableModels;
    } else {
      configuredProviders = [config.llmProvider];
      defaultProvider = config.llmProvider;
      if (config.llmProvider === 'gemini') {
        availableModels.push({
          provider: 'gemini',
          model: config.geminiModel,
          label: `Google Gemini (${config.geminiModel})`,
          default: true
        });
      } else if (config.llmProvider === 'anthropic') {
        availableModels.push({
          provider: 'anthropic',
          model: config.anthropicModel,
          label: `Anthropic Claude (${config.anthropicModel})`,
          default: true
        });
      } else if (config.llmProvider === 'openai') {
        availableModels.push({
          provider: 'openai',
          model: config.openaiModel,
          label: `OpenAI (${config.openaiModel})`,
          default: true
        });
      } else if (config.llmProvider === 'ollama') {
        availableModels.push({
          provider: 'ollama',
          model: config.ollamaModel,
          label: `Local Ollama (${config.ollamaModel})`,
          default: true
        });
        if (config.ollamaVisionModel && config.ollamaVisionModel !== config.ollamaModel) {
          availableModels.push({
            provider: 'ollama',
            model: config.ollamaVisionModel,
            label: `Local Vision (${config.ollamaVisionModel})`
          });
        }
      }
    }

    return {
      configuredProviders,
      defaultProvider,
      availableModels,
      allowRemoteLlm: config.allowRemoteLlm
    };
  });

  function sendApprovalError(
    request: { id: string },
    reply: { status(code: number): { send(payload: unknown): unknown } },
    error: ApprovalError
  ): unknown {
    return reply.status(APPROVAL_ERROR_STATUS[error.code]).send({
      error: { code: error.code, message: error.message, requestId: request.id }
    });
  }

  function sendMemoryError(
    request: { id: string },
    reply: { status(code: number): { send(payload: unknown): unknown } },
    error: MemoryError
  ): unknown {
    const status = MEMORY_ERROR_STATUS[error.code] ?? 500;
    return reply.status(status).send({
      error: {
        code: error.code,
        message: error.message,
        requestId: request.id,
        ...(error.field !== undefined ? { field: error.field } : {}),
        ...(error.existingId !== undefined ? { existingId: error.existingId } : {})
      }
    });
  }

  function sendValidationFailure(
    request: { id: string },
    reply: { status(code: number): { send(payload: unknown): unknown } },
    issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>
  ): unknown {
    return reply.status(400).send({
      error: {
        code: 'validation_failed',
        message: 'Request body is invalid.',
        requestId: request.id,
        details: issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          message: issue.message
        }))
      }
    });
  }

  /* Multi-Step Autonomous Goal Planning (ADR-031) */
  const planEngine = new PlanExecutionEngine(toolSystem);

  app.get('/v1/plans', async (): Promise<{ plans: PlanExecutionReportV1[] }> => ({
    plans: planEngine.listPlans()
  }));

  app.get<{ Params: { id: string } }>('/v1/plans/:id', async (request, reply) => {
    const plan = planEngine.getPlan(request.params.id);
    if (!plan) {
      return reply.status(404).send({
        error: { code: 'not_found', message: `Plan '${request.params.id}' not found.` }
      });
    }
    return plan;
  });

  app.post<{
    Body: {
      goal?: string;
      steps?: Array<{
        id: string;
        description: string;
        toolName: string;
        parameters?: Record<string, unknown>;
        dependsOnStepId?: string;
      }>;
    };
  }>('/v1/plans', async (request, reply) => {
    const { goal, steps } = request.body ?? {};
    if (!goal || typeof goal !== 'string' || !Array.isArray(steps) || steps.length === 0) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "A 'goal' string and a non-empty 'steps' array are required.",
          requestId: request.id
        }
      });
    }

    try {
      const sanitizedSteps = steps.map((s) => ({
        id: String(s.id),
        description: String(s.description || s.id),
        toolName: String(s.toolName),
        parameters: s.parameters ?? {},
        dependsOnStepId: s.dependsOnStepId ? String(s.dependsOnStepId) : undefined
      }));

      const report = await planEngine.executePlan({ goal, steps: sanitizedSteps });
      return reply.status(201).send(report);
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'execution_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.post<{ Params: { id: string } }>('/v1/plans/:id/resume', async (request, reply) => {
    try {
      const report = await planEngine.resumePlan(request.params.id);
      return report;
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'resume_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  /* Personal Workflows & Routine Engine (ADR-034) */
  const routineManager = new RoutineManager();

  app.get('/v1/routines', async (): Promise<{ routines: WorkflowRoutineV1[] }> => ({
    routines: routineManager.list()
  }));

  app.get<{ Params: { id: string } }>('/v1/routines/:id', async (request, reply) => {
    const routine = routineManager.get(request.params.id);
    if (!routine) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Routine '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }
    return routine;
  });

  app.post<{
    Params: { id: string };
    Body: { parameters?: Record<string, unknown> };
  }>('/v1/routines/:id/run', async (request, reply) => {
    try {
      const sanitizedParams: Record<string, string> = {};
      if (request.body?.parameters && typeof request.body.parameters === 'object') {
        for (const [k, v] of Object.entries(request.body.parameters)) {
          sanitizedParams[k] = String(v);
        }
      }
      const plan = await routineManager.executeRoutine(
        request.params.id,
        sanitizedParams,
        planEngine
      );
      return reply.status(201).send(plan);
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'execution_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  /* Proactive Scheduled Routines & Automation Engine (ADR-035) */
  const routineScheduler = new RoutineScheduler(
    database.db,
    routineManager,
    planEngine,
    toolSystem.emergencyStop
  );
  routineScheduler.start(15_000);

  app.get('/v1/schedules', async (): Promise<{ schedules: ScheduledRoutineV1[] }> => ({
    schedules: routineScheduler.list()
  }));

  app.post<{ Body: CreateScheduledRoutineRequest }>('/v1/schedules', async (request, reply) => {
    const { routineId, scheduleCron } = request.body ?? {};
    if (!routineId || !scheduleCron) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "'routineId' and 'scheduleCron' are required.",
          requestId: request.id
        }
      });
    }
    try {
      const created = routineScheduler.create(request.body);
      return reply.status(201).send(created);
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'schedule_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.get<{ Params: { id: string } }>('/v1/schedules/:id', async (request, reply) => {
    const item = routineScheduler.get(request.params.id);
    if (!item) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Schedule '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }
    return item;
  });

  app.patch<{
    Params: { id: string };
    Body: UpdateScheduledRoutineRequest;
  }>('/v1/schedules/:id', async (request, reply) => {
    const updated = routineScheduler.update(request.params.id, request.body ?? {});
    if (!updated) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Schedule '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }
    return updated;
  });

  app.delete<{ Params: { id: string } }>('/v1/schedules/:id', async (request, reply) => {
    const deleted = routineScheduler.delete(request.params.id);
    if (!deleted) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Schedule '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }
    return { deleted: true };
  });

  app.post<{ Params: { id: string } }>('/v1/schedules/:id/run', async (request, reply) => {
    try {
      const plan = await routineScheduler.executeScheduledRoutine(request.params.id);
      return reply.status(201).send(plan);
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'execution_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  /* Social, Developer & Content Operations (ADR-036 Phase 10) */
  app.get('/v1/content/drafts', async (): Promise<{ drafts: ContentDraftV1[] }> => {
    const rows = database.db
      .prepare('SELECT * FROM content_drafts ORDER BY created_at DESC')
      .all() as unknown as Array<{
      id: string;
      title: string;
      target_platform: string;
      content: string;
      metadata_json: string;
      status: string;
      published_at: string | null;
      published_url: string | null;
      created_at: string;
      updated_at: string;
    }>;
    const drafts: ContentDraftV1[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      targetPlatform: r.target_platform as any,
      content: r.content,
      metadata: JSON.parse(r.metadata_json || '{}'),
      status: r.status as any,
      publishedAt: r.published_at,
      publishedUrl: r.published_url,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }));
    return { drafts };
  });

  app.post<{ Body: DraftContentInput }>('/v1/content/drafts', async (request, reply) => {
    const { title, targetPlatform, content, metadata } = request.body ?? {};
    if (!title || !targetPlatform || !content) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "'title', 'targetPlatform', and 'content' are required.",
          requestId: request.id
        }
      });
    }

    try {
      const invId = `inv-${randomUUID()}`;
      const outcome = await toolSystem.runner.run({
        invocationId: invId,
        toolId: CONTENT_DRAFT_TOOL_ID,
        arguments: { title, targetPlatform, content, metadata: metadata ?? {} }
      });
      return reply.status(201).send(outcome.data);
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'draft_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.get<{ Params: { id: string } }>('/v1/content/drafts/:id', async (request, reply) => {
    const row = database.db
      .prepare('SELECT * FROM content_drafts WHERE id = ?')
      .get(request.params.id) as any;
    if (!row) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Draft '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }
    return {
      id: row.id,
      title: row.title,
      targetPlatform: row.target_platform,
      content: row.content,
      metadata: JSON.parse(row.metadata_json || '{}'),
      status: row.status,
      publishedAt: row.published_at,
      publishedUrl: row.published_url,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  });

  app.post<{ Params: { id: string } }>('/v1/content/drafts/:id/preview', async (request, reply) => {
    try {
      const invId = `inv-${randomUUID()}`;
      const outcome = await toolSystem.runner.run({
        invocationId: invId,
        toolId: CONTENT_PREVIEW_TOOL_ID,
        arguments: {
          draftId: request.params.id,
          targetPlatform: 'github_release',
          content: 'placeholder'
        }
      });
      return outcome.data;
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'preview_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.post<{
    Params: { id: string };
    Body: { destinationUri?: string };
  }>('/v1/content/drafts/:id/publish', async (request, reply) => {
    const draftId = request.params.id;
    const invId = `inv-${randomUUID()}`;
    const invocationArguments: Record<string, unknown> = { draftId };
    if (request.body?.destinationUri) {
      invocationArguments['destinationUri'] = request.body.destinationUri;
    }
    const invocation = {
      invocationId: invId,
      toolId: CONTENT_PUBLISH_TOOL_ID,
      arguments: invocationArguments
    };

    try {
      // Content publish is RED: Check or submit for approval
      const outcome = await toolSystem.runner.run(invocation);
      return reply.status(200).send(outcome.data);
    } catch (err) {
      // If approval is required, the runner registered it in pending store; return 202
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as any).code === 'approval_required'
      ) {
        return reply.status(202).send({
          status: 'pending_approval',
          invocationId: invId
        });
      }
      return reply.status(400).send({
        error: {
          code: 'publish_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  /* Consented Client Workflows & CRM Engine (ADR-037 Phase 11) */
  app.get<{
    Querystring: { q?: string; stage?: ClientLifecycleStage; tag?: string; limit?: string };
  }>('/v1/clients', async (request, reply) => {
    try {
      const invId = `inv-${randomUUID()}`;
      const args: Record<string, unknown> = {};
      if (request.query?.q) args['query'] = request.query.q;
      if (request.query?.stage) args['stage'] = request.query.stage;
      if (request.query?.tag) args['tag'] = request.query.tag;
      if (request.query?.limit) args['limit'] = parseInt(request.query.limit, 10);

      const outcome = await toolSystem.runner.run({
        invocationId: invId,
        toolId: CRM_LOOKUP_TOOL_ID,
        arguments: args
      });
      return outcome.data;
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'lookup_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.post<{
    Body: {
      name: string;
      company: string;
      stage?: ClientLifecycleStage;
      primaryEmail: string;
      phone?: string;
      notes?: string;
      tags?: string[];
    };
  }>('/v1/clients', async (request, reply) => {
    const { name, company, stage, primaryEmail, phone, notes, tags } = request.body ?? {};
    if (!name || !company || !primaryEmail) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "'name', 'company', and 'primaryEmail' are required fields.",
          requestId: request.id
        }
      });
    }

    try {
      const id = `client-${randomUUID()}`;
      const now = new Date().toISOString();
      const validStage = stage || 'lead';
      const tagsJson = JSON.stringify(tags || []);

      database.db
        .prepare(
          `
          INSERT INTO clients (id, name, company, stage, primary_email, phone, notes, tags_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          id,
          name.trim(),
          company.trim(),
          validStage,
          primaryEmail.trim(),
          phone?.trim() || null,
          notes?.trim() || null,
          tagsJson,
          now,
          now
        );

      const created: ClientRecordV1 = {
        id,
        name: name.trim(),
        company: company.trim(),
        stage: validStage,
        primaryEmail: primaryEmail.trim(),
        phone: phone?.trim() || undefined,
        notes: notes?.trim() || undefined,
        tags: tags || [],
        createdAt: now,
        updatedAt: now
      };

      return reply.status(201).send({ client: created });
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'client_create_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.get<{ Params: { id: string } }>('/v1/clients/:id', async (request, reply) => {
    const row = database.db
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(request.params.id) as any;

    if (!row) {
      return reply.status(404).send({
        error: {
          code: 'not_found',
          message: `Client '${request.params.id}' not found.`,
          requestId: request.id
        }
      });
    }

    let tags: string[] = [];
    try {
      tags = JSON.parse(row.tags_json);
    } catch {
      tags = [];
    }

    const client: ClientRecordV1 = {
      id: row.id,
      name: row.name,
      company: row.company,
      stage: row.stage,
      primaryEmail: row.primary_email,
      phone: row.phone || undefined,
      notes: row.notes || undefined,
      tags,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };

    const interactionRows = database.db
      .prepare('SELECT * FROM client_interactions WHERE client_id = ? ORDER BY recorded_at DESC')
      .all(request.params.id) as any[];

    const interactions: ClientInteractionV1[] = interactionRows.map((ir) => ({
      id: ir.id,
      clientId: ir.client_id,
      type: ir.type,
      summary: ir.summary,
      followUpDate: ir.follow_up_date || undefined,
      recordedAt: ir.recorded_at
    }));

    return { client, interactions };
  });

  app.patch<{
    Params: { id: string };
    Body: {
      name?: string;
      company?: string;
      stage?: ClientLifecycleStage;
      primaryEmail?: string;
      phone?: string;
      notes?: string;
      tags?: string[];
    };
  }>('/v1/clients/:id', async (request, reply) => {
    const clientId = request.params.id;
    const invId = `inv-${randomUUID()}`;
    const invocationArguments: Record<string, unknown> = { clientId };
    if (request.body?.name !== undefined) invocationArguments['name'] = request.body.name;
    if (request.body?.company !== undefined) invocationArguments['company'] = request.body.company;
    if (request.body?.stage !== undefined) invocationArguments['stage'] = request.body.stage;
    if (request.body?.primaryEmail !== undefined)
      invocationArguments['primaryEmail'] = request.body.primaryEmail;
    if (request.body?.phone !== undefined) invocationArguments['phone'] = request.body.phone;
    if (request.body?.notes !== undefined) invocationArguments['notes'] = request.body.notes;
    if (request.body?.tags !== undefined) invocationArguments['tags'] = request.body.tags;

    const invocation = {
      invocationId: invId,
      toolId: CRM_CLIENT_UPDATE_TOOL_ID,
      arguments: invocationArguments
    };

    try {
      const outcome = await toolSystem.runner.run(invocation);
      return reply.status(200).send(outcome.data);
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as any).code === 'approval_required'
      ) {
        return reply.status(202).send({
          status: 'pending_approval',
          invocationId: invId
        });
      }
      return reply.status(400).send({
        error: {
          code: 'client_update_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.post<{
    Params: { id: string };
    Body: {
      type: string;
      summary: string;
      followUpDate?: string;
    };
  }>('/v1/clients/:id/interactions', async (request, reply) => {
    const { type, summary, followUpDate } = request.body ?? {};
    if (!type || !summary) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "'type' and 'summary' are required.",
          requestId: request.id
        }
      });
    }

    const clientId = request.params.id;
    const invId = `inv-${randomUUID()}`;
    const invocationArguments: Record<string, unknown> = {
      clientId,
      type,
      summary
    };
    if (followUpDate) invocationArguments['followUpDate'] = followUpDate;

    const invocation = {
      invocationId: invId,
      toolId: CRM_INTERACTION_LOG_TOOL_ID,
      arguments: invocationArguments
    };

    try {
      const outcome = await toolSystem.runner.run(invocation);
      return reply.status(201).send(outcome.data);
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as any).code === 'approval_required'
      ) {
        return reply.status(202).send({
          status: 'pending_approval',
          invocationId: invId
        });
      }
      return reply.status(400).send({
        error: {
          code: 'interaction_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  app.post<{
    Params: { id: string };
    Body?: { includeInteractions?: boolean };
  }>('/v1/clients/:id/report', async (request, reply) => {
    try {
      const invId = `inv-${randomUUID()}`;
      const args: Record<string, unknown> = {
        clientId: request.params.id
      };
      if (request.body?.includeInteractions !== undefined) {
        args['includeInteractions'] = request.body.includeInteractions;
      }
      const outcome = await toolSystem.runner.run({
        invocationId: invId,
        toolId: CRM_GENERATE_REPORT_TOOL_ID,
        arguments: args
      });
      return outcome.data;
    } catch (err) {
      return reply.status(400).send({
        error: {
          code: 'report_failed',
          message: err instanceof Error ? err.message : String(err),
          requestId: request.id
        }
      });
    }
  });

  /* Google OAuth 2.0 Endpoints */

  app.get('/v1/auth/google/url', async (request, reply) => {
    const status = await googleOAuth.getStatus();
    if (!status.configured) {
      return reply.status(400).send({
        error: {
          code: 'oauth_not_configured',
          message:
            'Google OAuth credentials are not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, or use the Sandbox mode for offline testing.',
          requestId: request.id
        }
      });
    }
    return googleOAuth.generateAuthUrl();
  });

  app.post<{ Body: { code?: string; state?: string } }>(
    '/v1/auth/google/exchange',
    async (request, reply) => {
      const { code, state } = request.body ?? {};
      if (!code || !state) {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: "'code' and 'state' strings are required.",
            requestId: request.id
          }
        });
      }
      try {
        return await googleOAuth.exchangeCode(code, state);
      } catch (err) {
        return reply.status(400).send({
          error: {
            code: 'exchange_failed',
            message: err instanceof Error ? err.message : String(err),
            requestId: request.id
          }
        });
      }
    }
  );

  app.get('/v1/auth/google/status', async () => {
    return await googleOAuth.getStatus();
  });

  app.post('/v1/auth/google/sandbox', async () => {
    return await googleOAuth.connectMock();
  });

  app.post('/v1/auth/google/revoke', async () => {
    const revoked = await googleOAuth.revoke();
    return { revoked };
  });

  /* Persistent Chat History Endpoints */
  app.get('/v1/chat/conversations', async () => {
    const rows = database.db
      .prepare(
        `SELECT 
           conversation_id as id,
           MIN(created_at) as started_at,
           MAX(created_at) as updated_at,
           COUNT(*) as message_count,
           (SELECT text FROM chat_messages cm2 
            WHERE cm2.conversation_id = cm1.conversation_id AND sender = 'user' 
            ORDER BY created_at ASC LIMIT 1) as title
         FROM chat_messages cm1
         GROUP BY conversation_id
         ORDER BY MAX(created_at) DESC`
      )
      .all() as Array<{
      id: string;
      started_at: string;
      updated_at: string;
      message_count: number;
      title: string | null;
    }>;

    return {
      conversations: rows.map((r) => ({
        id: r.id,
        title: r.title ? (r.title.length > 45 ? r.title.slice(0, 45) + '…' : r.title) : 'New conversation',
        startedAt: r.started_at,
        updatedAt: r.updated_at,
        messageCount: r.message_count
      }))
    };
  });

  app.get<{ Querystring: { conversationId?: string } }>(
    '/v1/chat/messages',
    async (request) => {
      const convId = request.query?.conversationId || 'default';
      const rows = database.db
        .prepare(
          'SELECT id, conversation_id, sender, timestamp, text, response_json, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC'
        )
        .all(convId) as Array<{
        id: string;
        conversation_id: string;
        sender: string;
        timestamp: string;
        text: string;
        response_json: string | null;
        created_at: string;
      }>;

      return {
        messages: rows.map((r) => ({
          id: r.id,
          conversationId: r.conversation_id,
          sender: r.sender as 'user' | 'assistant',
          timestamp: r.timestamp,
          text: r.text,
          ...(r.response_json ? { response: JSON.parse(r.response_json) } : {})
        }))
      };
    }
  );

  app.post<{
    Body: {
      id?: string;
      conversationId?: string;
      sender: 'user' | 'assistant';
      timestamp: string;
      text: string;
      response?: Record<string, unknown>;
    };
  }>('/v1/chat/messages', async (request, reply) => {
    const { id, conversationId, sender, timestamp, text, response } = request.body ?? {};
    if (!text || !sender) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: "'text' and 'sender' are required fields.",
          requestId: request.id
        }
      });
    }

    const msgId = id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const convId = conversationId || 'default';
    const responseJson = response ? JSON.stringify(response) : null;
    const createdAt = new Date().toISOString();

    database.db
      .prepare(
        `INSERT INTO chat_messages (id, conversation_id, sender, timestamp, text, response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           text = excluded.text,
           response_json = excluded.response_json`
      )
      .run(msgId, convId, sender, timestamp || new Date().toLocaleTimeString(), text, responseJson, createdAt);

    return { success: true, id: msgId };
  });

  app.delete<{ Querystring: { conversationId?: string } }>(
    '/v1/chat/messages',
    async (request) => {
      const convId = request.query?.conversationId;
      if (convId) {
        database.db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(convId);
      } else {
        database.db.prepare('DELETE FROM chat_messages').run();
      }
      return { success: true };
    }
  );

  /* Invocations waiting for an owner decision: what the owner reviews. */
  app.get('/v1/approvals', async (): Promise<PendingInvocationList> => ({
    invocations: toolSystem.approvals.list().map(toPendingInvocation)
  }));

  app.get<{ Params: { invocationId: string } }>(
    '/v1/approvals/:invocationId',
    async (request, reply): Promise<PendingInvocation> => {
      if (!INVOCATION_ID_PATTERN.test(request.params.invocationId)) {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'invocationId has an invalid format.',
            requestId: request.id
          }
        });
      }

      try {
        const record = toolSystem.approvals.get(request.params.invocationId);

        if (record === undefined) {
          return reply.status(404).send({
            error: {
              code: 'unknown_invocation',
              message: 'No pending invocation matches that id.',
              requestId: request.id
            }
          });
        }

        return toPendingInvocation(record);
      } catch {
        return reply.status(500).send({
          error: {
            code: 'integrity_error',
            message: 'The pending invocation could not be verified.',
            requestId: request.id
          }
        });
      }
    }
  );

  /*
   * Approve: claims the stored invocation and runs it through the trusted
   * ToolRunner exactly once. The response carries the bounded tool result.
   */
  app.post<{ Body: ApprovalRequest }>(
    '/v1/approvals',
    { bodyLimit: APPROVAL_BODY_LIMIT_BYTES },
    async (request, reply): Promise<ApprovalResponse> => {
      const parsed = decisionSchema.safeParse(request.body);

      if (!parsed.success) {
        return sendValidationFailure(request, reply, parsed.error.issues) as ApprovalResponse;
      }

      try {
        const response = await toolSystem.approvals.approve(parsed.data.invocationId, {
          toolId: parsed.data.toolId,
          arguments: parsed.data.arguments
        });

        return reply.status(200).send(response);
      } catch (error) {
        if (error instanceof ApprovalError) {
          return sendApprovalError(request, reply, error) as ApprovalResponse;
        }

        throw error;
      }
    }
  );

  /* Reject: the pending invocation can never run. */
  app.delete<{ Body: ApprovalRequest }>(
    '/v1/approvals',
    { bodyLimit: APPROVAL_BODY_LIMIT_BYTES },
    async (request, reply): Promise<ApprovalResponse> => {
      const parsed = decisionSchema.safeParse(request.body);

      if (!parsed.success) {
        return sendValidationFailure(request, reply, parsed.error.issues) as ApprovalResponse;
      }

      try {
        const response = toolSystem.approvals.reject(parsed.data.invocationId, {
          toolId: parsed.data.toolId,
          arguments: parsed.data.arguments
        });

        return reply.status(200).send(response);
      } catch (error) {
        if (error instanceof ApprovalError) {
          return sendApprovalError(request, reply, error) as ApprovalResponse;
        }

        throw error;
      }
    }
  );

  /*
   * Read-only audit surface. Both chains are independent (see AuditService),
   * so events and approvals are separate routes rather than one merged feed
   * that would misrepresent two different kinds of facts as one.
   */
  app.get('/v1/audit/events', async (): Promise<AuditEventList> => ({
    events: [...toolSystem.audit.events()]
  }));

  app.get('/v1/audit/approvals', async (): Promise<ApprovalAuditEventList> => ({
    approvalEvents: [...toolSystem.audit.approvalEvents()]
  }));

  app.get('/v1/audit/verify', async (): Promise<AuditVerificationReport> => ({
    events: safeVerify(() => toolSystem.audit.verifyEvents()),
    approvalEvents: safeVerify(() => toolSystem.audit.verifyApprovalEvents())
  }));

  /*
   * Emergency stop control surface (ADR-024).
   * GET returns current status and generation.
   * POST activates the stop (aborts signals, sets STOPPED state).
   * DELETE clears the stop (resets signal, sets RUNNING state).
   */
  app.get('/v1/emergency-stop', async (): Promise<EmergencyStopStatus> => {
    const stopped = toolSystem.emergencyStop.isStopped();
    return {
      state: stopped ? 'stopped' : 'running',
      stopped,
      generation: toolSystem.emergencyStop.generation
    };
  });

  app.post('/v1/emergency-stop', async (): Promise<EmergencyStopStatus> => {
    const transition = toolSystem.emergencyStop.stop();
    return {
      state: 'stopped',
      stopped: true,
      generation: transition.generation
    };
  });

  app.delete('/v1/emergency-stop', async (): Promise<EmergencyStopStatus> => {
    const transition = toolSystem.emergencyStop.clear();
    return {
      state: 'running',
      stopped: false,
      generation: transition.generation
    };
  });

  /*
   * Memory management surface (ADR-025, ADR-028).
   * The owner can inspect, create, correct, forget and export memory items.
   */
  app.get('/v1/memories', async (request, reply): Promise<MemoryItemList | unknown> => {
    try {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const options: Record<string, unknown> = {};
      if (typeof query.type === 'string') options.type = query.type;
      if (query.pinned !== undefined) {
        options.pinned = query.pinned === 'true' || query.pinned === true;
      }
      if (typeof query.text === 'string') options.text = query.text;
      if (query.includeExpired !== undefined) {
        options.includeExpired = query.includeExpired === 'true' || query.includeExpired === true;
      }
      if (query.includeSuperseded !== undefined) {
        options.includeSuperseded =
          query.includeSuperseded === 'true' || query.includeSuperseded === true;
      }
      if (query.limit !== undefined) options.limit = Number(query.limit);
      if (query.offset !== undefined) options.offset = Number(query.offset);

      const items = memoryRepository.list(memoryScope, options);
      return { items };
    } catch (error) {
      if (error instanceof MemoryError) {
        return sendMemoryError(request, reply, error);
      }
      throw error;
    }
  });

  app.post<{ Body: CreateMemoryRequest }>(
    '/v1/memories',
    async (request, reply): Promise<MemoryItem | unknown> => {
      try {
        const item = memoryRepository.create(memoryScope, request.body);
        return reply.status(201).send(item);
      } catch (error) {
        if (error instanceof MemoryError) {
          return sendMemoryError(request, reply, error);
        }
        throw error;
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/v1/memories/:id',
    async (request, reply): Promise<MemoryItem | unknown> => {
      try {
        const item = memoryRepository.get(memoryScope, request.params.id);
        if (!item) {
          return reply.status(404).send({
            error: {
              code: 'not_found',
              message: 'No such memory exists in this scope.',
              requestId: request.id
            }
          });
        }
        return item;
      } catch (error) {
        if (error instanceof MemoryError) {
          return sendMemoryError(request, reply, error);
        }
        throw error;
      }
    }
  );

  app.post<{ Body: { id: string; correction: CorrectMemoryRequest } }>(
    '/v1/memories/correct',
    async (request, reply): Promise<MemoryItem | unknown> => {
      try {
        const body = request.body as { id: string; correction: CorrectMemoryRequest };
        if (!body || typeof body.id !== 'string' || !body.correction) {
          return reply.status(400).send({
            error: {
              code: 'invalid_input',
              message: 'Correction request requires id and correction.',
              requestId: request.id
            }
          });
        }
        const item = memoryRepository.correct(memoryScope, body.id, body.correction);
        return reply.status(201).send(item);
      } catch (error) {
        if (error instanceof MemoryError) {
          return sendMemoryError(request, reply, error);
        }
        throw error;
      }
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/v1/memories/:id',
    async (request, reply): Promise<MemoryForgetResult | unknown> => {
      try {
        const deleted = memoryRepository.forget(memoryScope, request.params.id);
        return { deleted };
      } catch (error) {
        if (error instanceof MemoryError) {
          return sendMemoryError(request, reply, error);
        }
        throw error;
      }
    }
  );

  app.get('/v1/memories/export', async (request, reply): Promise<MemoryExport | unknown> => {
    try {
      const states = memoryRepository.snapshot(memoryScope, 5000);
      const now = new Date().toISOString();
      const items = states.map((s) => ({
        ...s.item,
        supersededById: s.supersededById,
        status:
          s.supersededById !== null
            ? ('superseded' as const)
            : s.item.expiresAt !== null && s.item.expiresAt <= now
              ? ('expired' as const)
              : ('active' as const),
        contentRedacted: false
      }));

      const count = (status: 'active' | 'expired' | 'superseded'): number =>
        items.filter((item) => item.status === status).length;

      const exportResult: MemoryExport = {
        format: 'ultron.memory.export',
        version: 1,
        exportedAt: now,
        scope: { ownerId: memoryScope.ownerId, workspaceId: memoryScope.workspaceId },
        sensitiveContent: 'included',
        counts: {
          total: items.length,
          active: count('active'),
          expired: count('expired'),
          superseded: count('superseded'),
          sensitive: items.filter((item) => item.sensitivity === 'sensitive').length
        },
        items
      };
      return exportResult;
    } catch (error) {
      if (error instanceof MemoryError) {
        return sendMemoryError(request, reply, error);
      }
      throw error;
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;

    /*
     * Map 4xx parse/validation errors (including 415 Unsupported Media Type
     * returned by Fastify when the request body cannot be parsed as JSON) to
     * a uniform 400 validation_failed response so callers get a consistent
     * error envelope regardless of content-type issues.
     */
    if (statusCode >= 400 && statusCode < 500) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: 'Request body could not be parsed.',
          requestId: request.id
        }
      });
    }

    request.log.error({ err: error }, 'Request failed');

    void reply.status(500).send({
      error: {
        code: 'internal_error',
        message: 'The local service could not complete the request.',
        requestId: request.id
      }
    });
  });

  return {
    app,
    close: async () => {
      routineScheduler.stop();
      await app.close();
      database.close();
    }
  };
}
