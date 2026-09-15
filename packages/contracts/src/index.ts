export interface ServiceStatus {
  status: 'ok';
  service: 'ultron-api';
  timestamp: string;
}

export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TaskList {
  tasks: Task[];
}

export interface CreateTaskRequest {
  title: string;
  description?: string;
}

// ---------------------------------------------------------------------------
// LLM provider contracts
// ---------------------------------------------------------------------------

/**
 * A bounded request for text generation.
 *
 * The model receives only the content explicitly placed here. It has no access
 * to the filesystem, database, credentials, or any other system resource.
 */
export interface GenerateRequest {
  /** The prompt text to send to the model. Must not contain secrets. */
  prompt: string;
  /**
   * Optional model identifier override. When omitted the provider uses the
   * model configured for the current deployment.
   */
  model?: string;
}

/**
 * A normalised, provider-neutral response from a text generation request.
 * Raw provider shapes are never exposed beyond the adapter layer.
 */
export interface GenerateResponse {
  /** The generated text returned by the model. */
  text: string;
  /** The model identifier that produced this response. */
  model: string;
}

/**
 * Typed error codes for LLM provider failures.
 *
 * These codes are application-level classifications; they do not expose
 * provider internals, stack traces, or secrets.
 */
export type LLMErrorCode =
  | 'provider_unavailable' // could not reach the provider endpoint
  | 'request_timeout' // request exceeded the configured timeout
  | 'provider_error' // provider returned a non-2xx HTTP status
  | 'invalid_response' // provider response did not match the expected shape
  | 'empty_response' // provider returned no generated content
  | 'provider_not_configured'; // no LLM provider is configured (provider = 'none')
