import type {
  ApprovalAuditEventList,
  ApprovalRequest,
  ApprovalResponse,
  AuditEventList,
  AuditVerificationReport,
  CreateTaskRequest,
  OrchestrateRequest,
  OrchestrateResponse,
  ServiceStatus,
  Task,
  TaskList,
} from '@ultron/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { openDatabase, type DatabaseConnection } from './database.js';
import { createLLMProvider } from './llm/index.js';
import {
  createOrchestrator,
  MAX_INPUT_LENGTH,
  OrchestrationError,
} from './orchestrator/index.js';
import { createTaskRepository } from './tasks.js';
import { createToolSystem } from './tools/index.js';

export interface UltronApp {
  app: FastifyInstance;
  close(): Promise<void>;
}

const createTaskSchema = z.object({
  title: z
    .string()
    .min(1, 'title must not be empty')
    .max(500, 'title must not exceed 500 characters'),
  description: z
    .string()
    .max(5000, 'description must not exceed 5000 characters')
    .optional(),
});

const orchestrateSchema = z.object({
  input: z
    .string()
    .min(1, 'input must not be empty')
    .max(
      MAX_INPUT_LENGTH,
      `input must not exceed ${MAX_INPUT_LENGTH.toString()} characters`,
    )
    .refine((s) => s.trim().length > 0, 'input must not be whitespace only'),
});

/*
 * An approval must identify the exact invocation being approved: which
 * invocationId, which toolId, and which arguments. This is intentionally
 * the same shape as ToolInvocation — approval is bound to an exact
 * invocation, not just an id, so a client cannot approve a different tool
 * or different arguments by reusing an invocationId.
 */
const approvalSchema = z.object({
  invocationId: z.string().min(1, 'invocationId must not be empty'),
  toolId: z.string().min(1, 'toolId must not be empty'),
  arguments: z.record(z.string(), z.unknown()),
});

export function buildApp(config: AppConfig): UltronApp {
  const database: DatabaseConnection = openDatabase(config.databasePath);
  const tasks = createTaskRepository(database.db);
  const llmProvider = createLLMProvider(config);

  /*
   * The tool system is application-owned.
   *
   * The LLM receives no direct access to tool implementations.
   * Tool proposals must pass through:
   *
   *   proposal validation
   *        ↓
   *   trusted registry
   *        ↓
   *   policy
   *        ↓
   *   permission
   *        ↓
   *   audit
   *        ↓
   *   tool runner
   *
   * This keeps the model outside the security boundary.
   */
  const toolSystem = createToolSystem(database.db);

  const orchestrator = createOrchestrator(
    llmProvider,
    toolSystem.proposalValidator,
    toolSystem.runner,
  );

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.token',
        '*.secret',
      ],
    },
  });

  app.get(
    '/v1/status',
    async (): Promise<ServiceStatus> => ({
      status: 'ok',
      service: 'ultron-api',
      timestamp: new Date().toISOString(),
    }),
  );

  app.post<{ Body: CreateTaskRequest }>(
    '/v1/tasks',
    async (request, reply): Promise<Task> => {
      const parsed = createTaskSchema.safeParse(request.body);

      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        }));

        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details,
          },
        });
      }

      const task = tasks.create({
        title: parsed.data.title,
        description: parsed.data.description ?? '',
      });

      return reply.status(201).send(task);
    },
  );

  app.get(
    '/v1/tasks',
    async (): Promise<TaskList> => ({
      tasks: tasks.list(),
    }),
  );

  app.post<{ Body: OrchestrateRequest }>(
    '/v1/orchestrate',
    async (request, reply): Promise<OrchestrateResponse> => {
      const parsed = orchestrateSchema.safeParse(request.body);

      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || 'input',
          message: issue.message,
        }));

        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details,
          },
        });
      }

      try {
        const result = await orchestrator.handle({
          input: parsed.data.input,
        });

        return reply.status(200).send(result);
      } catch (error) {
        if (error instanceof OrchestrationError) {
          const statusCode = error.code === 'invalid_input' ? 400 : 503;

          return reply.status(statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              requestId: request.id,
            },
          });
        }

        request.log.error(
          { err: error },
          'Orchestration failed unexpectedly',
        );

        return reply.status(500).send({
          error: {
            code: 'internal_error',
            message: 'The local service could not complete the request.',
            requestId: request.id,
          },
        });
      }
    },
  );

  app.post<{ Body: ApprovalRequest }>(
    '/v1/approvals',
    async (request, reply): Promise<ApprovalResponse> => {
      const parsed = approvalSchema.safeParse(request.body);

      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        }));

        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details,
          },
        });
      }

      const {
        invocationId,
        toolId,
        arguments: toolArguments,
      } = parsed.data;

      if (!toolSystem.registry.get(toolId)) {
        return reply.status(404).send({
          error: {
            code: 'unknown_tool',
            message: `No registered tool matches toolId "${toolId}".`,
            requestId: request.id,
          },
        });
      }

      toolSystem.permissions.grant({
        invocationId,
        toolId,
        arguments: toolArguments,
      });
      toolSystem.audit.recordApproval({ invocationId, toolId, decision: 'granted' });

      return reply.status(200).send({
        invocationId,
        toolId,
        status: 'granted',
      });
    },
  );

  app.delete<{ Body: ApprovalRequest }>(
    '/v1/approvals',
    async (request, reply): Promise<ApprovalResponse> => {
      const parsed = approvalSchema.safeParse(request.body);

      if (!parsed.success) {
        const details = parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        }));

        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: 'Request body is invalid.',
            requestId: request.id,
            details,
          },
        });
      }

      const {
        invocationId,
        toolId,
        arguments: toolArguments,
      } = parsed.data;

      toolSystem.permissions.revoke({
        invocationId,
        toolId,
        arguments: toolArguments,
      });
      toolSystem.audit.recordApproval({ invocationId, toolId, decision: 'revoked' });

      return reply.status(200).send({
        invocationId,
        toolId,
        status: 'revoked',
      });
    },
  );


  app.get('/v1/audit/events', async (): Promise<AuditEventList> => ({
    events: [...toolSystem.audit.events()]
  }));

  app.get('/v1/audit/approvals', async (): Promise<ApprovalAuditEventList> => ({
    approvalEvents: [...toolSystem.audit.approvalEvents()]
  }));

  app.get('/v1/audit/verify', async (): Promise<AuditVerificationReport> => ({
    events: toolSystem.audit.verifyEvents(),
    approvalEvents: toolSystem.audit.verifyApprovalEvents()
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
          requestId: request.id,
        },
      });
    }

    request.log.error({ err: error }, 'Request failed');

    void reply.status(500).send({
      error: {
        code: 'internal_error',
        message: 'The local service could not complete the request.',
        requestId: request.id,
      },
    });
  });

  return {
    app,
    close: async () => {
      await app.close();
      database.close();
    },
  };
}
