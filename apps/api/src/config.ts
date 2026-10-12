import 'dotenv/config';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_ALLOWED_ORIGINS,
  isLoopbackAddress,
  parseHostnameList,
  parseOriginList
} from './security/network.js';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const environmentSchema = z
  .object({
    ULTRON_HOST: z.string().ip().default('127.0.0.1'),
    ULTRON_API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    ULTRON_DATABASE_PATH: z.string().min(1).default('./data/ultron.sqlite'),
    ULTRON_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    ULTRON_WORKSPACE_DIR: z.string().min(1).default('./workspace'),
    // LLM provider configuration
    ULTRON_LLM_PROVIDER: z.enum(['ollama', 'none']).default('ollama'),
    ULTRON_OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
    ULTRON_OLLAMA_MODEL: z.string().min(1).default('llama3.2'),
    ULTRON_LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    // Local API trust boundary (ADR-017)
    ULTRON_API_TOKEN_PATH: z.string().min(1).default('./data/api-token'),
    ULTRON_ALLOWED_HOSTS: z.string().default(''),
    ULTRON_ALLOWED_ORIGINS: z.string().default(DEFAULT_ALLOWED_ORIGINS),
    ULTRON_ALLOW_NON_LOOPBACK_BIND: booleanFlag,
    // Persistent approval lifecycle (ADR-018)
    ULTRON_APPROVAL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300)
  })
  .superRefine((environment, context) => {
    const hosts = parseHostnameList(environment.ULTRON_ALLOWED_HOSTS);
    const origins = parseOriginList(environment.ULTRON_ALLOWED_ORIGINS);

    if (hosts.invalid.length > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ULTRON_ALLOWED_HOSTS'],
        message:
          'ULTRON_ALLOWED_HOSTS must be comma-separated lowercase hostnames or IP literals ' +
          '(IPv6 in brackets) without ports or wildcards'
      });
    }

    if (origins.invalid.length > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ULTRON_ALLOWED_ORIGINS'],
        message:
          'ULTRON_ALLOWED_ORIGINS must be comma-separated http(s) origins in canonical form ' +
          '(scheme://host[:port], no path, no wildcard)'
      });
    }

    if (!isLoopbackAddress(environment.ULTRON_HOST)) {
      if (!environment.ULTRON_ALLOW_NON_LOOPBACK_BIND) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ULTRON_HOST'],
          message:
            'ULTRON_HOST must be a loopback address; binding any other address exposes the ' +
            'API beyond this machine and requires ULTRON_ALLOW_NON_LOOPBACK_BIND=true'
        });
      } else if (hosts.values.length === 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ULTRON_ALLOWED_HOSTS'],
          message:
            'ULTRON_ALLOWED_HOSTS must list the expected Host names when ' +
            'ULTRON_ALLOW_NON_LOOPBACK_BIND=true'
        });
      }
    }
  });

export interface AppConfig {
  host: string;
  port: number;
  databasePath: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  /**
   * Absolute path to the sandboxed local workspace directory. file.read
   * and file.listDirectory (ADR-016) can never resolve a path outside
   * this directory - see tools/filesystem.ts's resolveWorkspacePath().
   */
  workspaceDir: string;
  llmProvider: 'ollama' | 'none';
  ollamaBaseUrl: string;
  ollamaModel: string;
  llmTimeoutMs: number;
  /** Absolute path of the per-install API token file (ADR-017). Never the token itself. */
  apiTokenPath: string;
  /** Extra Host header names accepted in addition to the loopback names (ADR-017). */
  allowedHosts: string[];
  /** Exact browser origins accepted by the request guard (ADR-017). */
  allowedOrigins: string[];
  /** Explicit, insecure-by-nature override permitting a non-loopback bind (ADR-017). */
  allowNonLoopbackBind: boolean;
  /** How long a pending tool invocation may wait for an owner decision (ADR-018). */
  approvalTtlMs: number;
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
    logLevel: parsed.data.ULTRON_LOG_LEVEL,
    workspaceDir: resolve(process.cwd(), parsed.data.ULTRON_WORKSPACE_DIR),
    llmProvider: parsed.data.ULTRON_LLM_PROVIDER,
    ollamaBaseUrl: parsed.data.ULTRON_OLLAMA_BASE_URL,
    ollamaModel: parsed.data.ULTRON_OLLAMA_MODEL,
    llmTimeoutMs: parsed.data.ULTRON_LLM_TIMEOUT_MS,
    apiTokenPath: resolve(process.cwd(), parsed.data.ULTRON_API_TOKEN_PATH),
    allowedHosts: parseHostnameList(parsed.data.ULTRON_ALLOWED_HOSTS).values,
    allowedOrigins: parseOriginList(parsed.data.ULTRON_ALLOWED_ORIGINS).values,
    allowNonLoopbackBind: parsed.data.ULTRON_ALLOW_NON_LOOPBACK_BIND,
    approvalTtlMs: parsed.data.ULTRON_APPROVAL_TTL_SECONDS * 1000
  };
}
