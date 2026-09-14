import type { ServiceStatus } from '@ultron/contracts';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { openDatabase, type DatabaseConnection } from './database.js';

export interface UltronApp {
  app: FastifyInstance;
  close(): Promise<void>;
}

export function buildApp(config: AppConfig): UltronApp {
  const database: DatabaseConnection = openDatabase(config.databasePath);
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

  app.setErrorHandler((error, request, reply) => {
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
