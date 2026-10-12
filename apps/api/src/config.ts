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

/** Model names Ollama accepts: letters, digits and . _ - : / only. */
export const OLLAMA_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/**
 * Why an Ollama base URL is unacceptable, or undefined if it is fine.
 *
 * The URL receives every prompt, so it must be a plain origin: http(s) only,
 * no credentials, path, query or fragment. Anything that is not loopback
 * needs the explicit ULTRON_ALLOW_REMOTE_LLM override AND https, because the
 * alternative is sending prompts in clear text across a network.
 */
export function checkOllamaBaseUrl(value: string, allowRemote: boolean): string | undefined {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return 'ULTRON_OLLAMA_BASE_URL must be a valid URL';
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'ULTRON_OLLAMA_BASE_URL must use http or https';
  }

  if (url.username !== '' || url.password !== '') {
    return 'ULTRON_OLLAMA_BASE_URL must not contain credentials';
  }

  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return 'ULTRON_OLLAMA_BASE_URL must be an origin only (no path, query or fragment)';
  }

  const hostname = url.hostname;
  const isLoopback =
    hostname === 'localhost' ||
    isLoopbackAddress(hostname.startsWith('[') ? hostname.slice(1, -1) : hostname);

  if (isLoopback) {
    return undefined;
  }

  if (!allowRemote) {
    return (
      'ULTRON_OLLAMA_BASE_URL must point to this machine (localhost or a loopback address); ' +
      'sending prompts to another host requires ULTRON_ALLOW_REMOTE_LLM=true'
    );
  }

  return url.protocol === 'https:'
    ? undefined
    : 'a remote ULTRON_OLLAMA_BASE_URL must use https so prompts are not sent in clear text';
}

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
    ULTRON_OLLAMA_MODEL: z
      .string()
      .regex(OLLAMA_MODEL_PATTERN, 'must be a model name such as "llama3.2" or "library/model:tag"')
      .default('llama3.2'),
    // Prompts contain the owner's requests; sending them off this machine must be deliberate.
    ULTRON_ALLOW_REMOTE_LLM: booleanFlag,
    ULTRON_LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    // Local API trust boundary (ADR-017)
    ULTRON_API_TOKEN_PATH: z.string().min(1).default('./data/api-token'),
    // Audit chain head key file (ADR-022). Defaults to "<database path>.audit-key".
    ULTRON_AUDIT_KEY_PATH: z.string().min(1).optional(),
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

    const ollamaProblem = checkOllamaBaseUrl(
      environment.ULTRON_OLLAMA_BASE_URL,
      environment.ULTRON_ALLOW_REMOTE_LLM
    );

    if (ollamaProblem !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ULTRON_OLLAMA_BASE_URL'],
        message: ollamaProblem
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
  allowRemoteLlm: boolean;
  llmTimeoutMs: number;
  /** Absolute path of the per-install API token file (ADR-017). Never the token itself. */
  apiTokenPath: string;
  /**
   * Absolute path of the audit key file (ADR-022). Never the key itself.
   * Undefined for an in-memory database, which gets an ephemeral key.
   */
  auditKeyPath?: string | undefined;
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

  const databasePath =
    parsed.data.ULTRON_DATABASE_PATH === ':memory:'
      ? ':memory:'
      : resolve(process.cwd(), parsed.data.ULTRON_DATABASE_PATH);

  return {
    host: parsed.data.ULTRON_HOST,
    port: parsed.data.ULTRON_API_PORT,
    databasePath,
    logLevel: parsed.data.ULTRON_LOG_LEVEL,
    workspaceDir: resolve(process.cwd(), parsed.data.ULTRON_WORKSPACE_DIR),
    llmProvider: parsed.data.ULTRON_LLM_PROVIDER,
    // Normalised to scheme://host[:port]; validated in superRefine above.
    ollamaBaseUrl: new URL(parsed.data.ULTRON_OLLAMA_BASE_URL).origin,
    allowRemoteLlm: parsed.data.ULTRON_ALLOW_REMOTE_LLM,
    ollamaModel: parsed.data.ULTRON_OLLAMA_MODEL,
    llmTimeoutMs: parsed.data.ULTRON_LLM_TIMEOUT_MS,
    apiTokenPath: resolve(process.cwd(), parsed.data.ULTRON_API_TOKEN_PATH),
    auditKeyPath:
      parsed.data.ULTRON_AUDIT_KEY_PATH !== undefined
        ? resolve(process.cwd(), parsed.data.ULTRON_AUDIT_KEY_PATH)
        : databasePath === ':memory:'
          ? undefined
          : `${databasePath}.audit-key`,
    allowedHosts: parseHostnameList(parsed.data.ULTRON_ALLOWED_HOSTS).values,
    allowedOrigins: parseOriginList(parsed.data.ULTRON_ALLOWED_ORIGINS).values,
    allowNonLoopbackBind: parsed.data.ULTRON_ALLOW_NON_LOOPBACK_BIND,
    approvalTtlMs: parsed.data.ULTRON_APPROVAL_TTL_SECONDS * 1000
  };
}
