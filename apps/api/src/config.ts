import 'dotenv/config';
import { resolve } from 'node:path';
import { z } from 'zod';

const environmentSchema = z.object({
  ULTRON_HOST: z.string().ip().default('127.0.0.1'),
  ULTRON_API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  ULTRON_DATABASE_PATH: z.string().min(1).default('./data/ultron.sqlite'),
  ULTRON_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info')
});

export interface AppConfig {
  host: string;
  port: number;
  databasePath: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(environment);

  if (!parsed.success) {
    throw new Error(
      `Invalid ULTRON configuration: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`
    );
  }

  return {
    host: parsed.data.ULTRON_HOST,
    port: parsed.data.ULTRON_API_PORT,
    databasePath:
      parsed.data.ULTRON_DATABASE_PATH === ':memory:'
        ? ':memory:'
        : resolve(process.cwd(), parsed.data.ULTRON_DATABASE_PATH),
    logLevel: parsed.data.ULTRON_LOG_LEVEL
  };
}
