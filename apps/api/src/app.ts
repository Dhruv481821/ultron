import type {
  ApprovalAuditEventList,
  ApprovalErrorCode,
  ApprovalRequest,
  ApprovalResponse,
  AuditChainVerificationResult,
  AuditEventList,
  AuditVerificationReport,
  CreateTaskRequest,
  MemoryRetrievalSensitivity,
  MemoryScope,
  OrchestrateRequest,
  OrchestrateResponse,
  PendingInvocation,
  PendingInvocationList,
  ServiceStatus,
  Task,
  TaskList
} from '@ultron/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { openDatabase, type DatabaseConnection } from './database.js';
import { createLLMProvider } from './llm/index.js';
import type { LLMProvider } from './llm/provider.js';
import {
  createMemoryPromptContext,
  createMemoryRepository,
  createMemoryRetrievalService,
  type MemoryPromptContext
} from './memory/index.js';
import {
  createOrchestrator,
  MAX_INPUT_LENGTH,
  MAX_PROMPT_MEMORY_ITEMS,
  OrchestrationError
} from './orchestrator/index.js';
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
import { ApprovalError, createToolSystem, type PendingInvocationRecord } from './tools/index.js';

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

const orchestrateSchema = z.object({
  input: z
    .string()
    .min(1, 'input must not be empty')
    .max(MAX_INPUT_LENGTH, `input must not exceed ${MAX_INPUT_LENGTH.toString()} characters`)
    .refine((s) => s.trim().length > 0, 'input must not be whitespace only')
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
        retrieval: createMemoryRetrievalService(createMemoryRepository(database.db)),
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

  const toolSystem = createToolSystem(database.db, config.workspaceDir, {
    approvalTtlMs: config.approvalTtlMs,
    auditKey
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
    memoryContext
  );

  const app = Fastify({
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

  if (config.allowNonLoopbackBind) {
    app.log.warn(
      'ULTRON_ALLOW_NON_LOOPBACK_BIND is enabled: the API speaks plain HTTP, so the API token ' +
        'and approval traffic are readable by anyone on the network path. This is not a supported ' +
        'remote-access configuration (ADR-017).'
    );
  }

  /*
   * The only route reachable without the API token. It reveals liveness and a
   * timestamp, nothing else, and is still subject to the Host/Origin checks.
   */
  app.get('/v1/status', { config: { public: true } }, async (): Promise<ServiceStatus> => ({
    status: 'ok',
    service: 'ultron-api',
    timestamp: new Date().toISOString()
  }));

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

  app.get('/v1/tasks', async (): Promise<TaskList> => ({
    tasks: tasks.list()
  }));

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
        const result = await orchestrator.handle({
          input: parsed.data.input
        });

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

  function sendApprovalError(
    request: { id: string },
    reply: { status(code: number): { send(payload: unknown): unknown } },
    error: ApprovalError
  ): unknown {
    return reply.status(APPROVAL_ERROR_STATUS[error.code]).send({
      error: { code: error.code, message: error.message, requestId: request.id }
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
      await app.close();
      database.close();
    }
  };
}
