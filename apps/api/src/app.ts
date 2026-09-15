import type { CreateTaskRequest, ServiceStatus, Task, TaskList } from '@ultron/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { openDatabase, type DatabaseConnection } from './database.js';
import { createTaskRepository } from './tasks.js';

export interface UltronApp {
  app: FastifyInstance;
  close(): Promise<void>;
}

const createTaskSchema = z.object({
  title: z
    .string()
    .min(1, 'title must not be empty')
    .max(500, 'title must not exceed 500 characters'),
  description: z.string().max(5000, 'description must not exceed 5000 characters').optional()
});

export function buildApp(config: AppConfig): UltronApp {
  const database: DatabaseConnection = openDatabase(config.databasePath);
  const tasks = createTaskRepository(database.db);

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

  app.get('/v1/status', async (): Promise<ServiceStatus> => ({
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

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;

    // Map 4xx parse/validation errors (including 415 Unsupported Media Type
    // returned by Fastify when the request body cannot be parsed as JSON) to
    // a uniform 400 validation_failed response so callers get a consistent
    // error envelope regardless of content-type issues.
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
