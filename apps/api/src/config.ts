import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_ALLOWED_ORIGINS,
  isLoopbackAddress,
  parseHostnameList,
  parseOriginList
} from './security/network.js';

// Load .env from cwd and check parent directories if launched from a workspace
dotenv.config({ override: true });
for (const rel of ['../.env', '../../.env']) {
  const p = resolve(process.cwd(), rel);
  if (existsSync(p)) {
    dotenv.config({ path: p, override: true });
  }
}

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
    ULTRON_LLM_PROVIDER: z
      .enum(['ollama', 'gemini', 'anthropic', 'openai', 'multi', 'none'])
      .default('ollama'),
    ULTRON_DEFAULT_CLOUD_PROVIDER: z
      .enum(['gemini', 'anthropic', 'openai', 'ollama'])
      .default('gemini'),
    ULTRON_OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
    ULTRON_OLLAMA_MODEL: z
      .string()
      .regex(OLLAMA_MODEL_PATTERN, 'must be a model name such as "llama3.2" or "library/model:tag"')
      .default('llama3.2'),
    ULTRON_OLLAMA_VISION_MODEL: z
      .string()
      .regex(OLLAMA_MODEL_PATTERN, 'must be a model name such as "llava" or "minicpm-v"')
      .default('llava'),
    // Cloud LLM Provider Credentials and Models (ADR-038)
    GEMINI_API_KEY: z.string().min(1).optional(),
    GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_MODEL: z.string().default('claude-3-5-sonnet-20241022'),
    OPENAI_API_KEY: z.string().min(1).optional(),
    OPENAI_MODEL: z.string().default('gpt-4o'),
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
    ULTRON_APPROVAL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    // Sandboxed browser capability dual-key enablement gate (ADR-029 M10, OP-6, OD-9)
    ULTRON_ENABLE_BROWSER: booleanFlag,
    ULTRON_BROWSER_REVIEW_TOKEN: z.string().default('')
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

    // Cloud LLM Provider Consent & Credential Validation (ADR-038)
    const hasAnyCloudKey =
      Boolean(environment.GEMINI_API_KEY) ||
      Boolean(environment.ANTHROPIC_API_KEY) ||
      Boolean(environment.OPENAI_API_KEY);

    const isExplicitCloudProvider =
      environment.ULTRON_LLM_PROVIDER === 'gemini' ||
      environment.ULTRON_LLM_PROVIDER === 'anthropic' ||
      environment.ULTRON_LLM_PROVIDER === 'openai';

    if (
      (isExplicitCloudProvider ||
        (environment.ULTRON_LLM_PROVIDER === 'multi' && hasAnyCloudKey)) &&
      !environment.ULTRON_ALLOW_REMOTE_LLM
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ULTRON_LLM_PROVIDER'],
        message: `Using remote cloud LLM provider '${environment.ULTRON_LLM_PROVIDER}' requires explicit consent via ULTRON_ALLOW_REMOTE_LLM=true`
      });
    }

    if (
      environment.ULTRON_LLM_PROVIDER === 'multi' &&
      !hasAnyCloudKey &&
      !environment.ULTRON_OLLAMA_BASE_URL
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ULTRON_LLM_PROVIDER'],
        message:
          'ULTRON_LLM_PROVIDER=multi requires at least one configured provider (Gemini, Anthropic, OpenAI, or Ollama)'
      });
    }

    if (environment.ULTRON_LLM_PROVIDER === 'gemini' && !environment.GEMINI_API_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY must be provided when ULTRON_LLM_PROVIDER=gemini'
      });
    }

    if (environment.ULTRON_LLM_PROVIDER === 'anthropic' && !environment.ANTHROPIC_API_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ANTHROPIC_API_KEY'],
        message: 'ANTHROPIC_API_KEY must be provided when ULTRON_LLM_PROVIDER=anthropic'
      });
    }

    if (environment.ULTRON_LLM_PROVIDER === 'openai' && !environment.OPENAI_API_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPENAI_API_KEY'],
        message: 'OPENAI_API_KEY must be provided when ULTRON_LLM_PROVIDER=openai'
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

/**
 * Token constant representing an authorized and signed-off manual security & containment review (M9).
 * Required alongside ULTRON_ENABLE_BROWSER=true to unlock the browser tool registration gate (OD-9).
 */
export const AUTHORIZED_BROWSER_REVIEW_TOKEN = 'ADR-029-M9-CONTAINMENT-REVIEW-PASSED-2026-11';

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
  llmProvider: 'ollama' | 'gemini' | 'anthropic' | 'openai' | 'multi' | 'none';
  defaultCloudProvider: 'gemini' | 'anthropic' | 'openai' | 'ollama';
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaVisionModel: string;
  geminiApiKey?: string | undefined;
  geminiModel: string;
  anthropicApiKey?: string | undefined;
  anthropicModel: string;
  openaiApiKey?: string | undefined;
  openaiModel: string;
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
  /** Whether the containerized browser capability is requested by the owner (ADR-029). */
  enableBrowser: boolean;
  /** Security review sign-off token for the browser capability (ADR-029). */
  browserReviewToken: string;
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
    defaultCloudProvider: parsed.data.ULTRON_DEFAULT_CLOUD_PROVIDER,
    // Normalised to scheme://host[:port]; validated in superRefine above.
    ollamaBaseUrl: new URL(parsed.data.ULTRON_OLLAMA_BASE_URL).origin,
    ollamaModel: parsed.data.ULTRON_OLLAMA_MODEL,
    ollamaVisionModel: parsed.data.ULTRON_OLLAMA_VISION_MODEL,
    geminiApiKey: parsed.data.GEMINI_API_KEY,
    geminiModel: parsed.data.GEMINI_MODEL,
    anthropicApiKey: parsed.data.ANTHROPIC_API_KEY,
    anthropicModel: parsed.data.ANTHROPIC_MODEL,
    openaiApiKey: parsed.data.OPENAI_API_KEY,
    openaiModel: parsed.data.OPENAI_MODEL,
    allowRemoteLlm: parsed.data.ULTRON_ALLOW_REMOTE_LLM,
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
    approvalTtlMs: parsed.data.ULTRON_APPROVAL_TTL_SECONDS * 1000,
    enableBrowser: parsed.data.ULTRON_ENABLE_BROWSER,
    browserReviewToken: parsed.data.ULTRON_BROWSER_REVIEW_TOKEN
  };
}
