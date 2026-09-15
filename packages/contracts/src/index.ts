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

// ---------------------------------------------------------------------------
// Orchestration contracts
// ---------------------------------------------------------------------------

/**
 * A bounded request to the orchestrator.
 *
 * Contains only the validated user input. The orchestrator is responsible for
 * constructing the full prompt; no credentials, filesystem content, database
 * state, or environment values may be included here.
 */
export interface OrchestrateRequest {
  /** The user's input text. Must be non-empty and within the allowed length. */
  input: string;
}

/**
 * A normalised orchestration response.
 *
 * Exposes only the generated reply and the model that produced it.
 * Raw provider shapes, internal state, and prompt content are never included.
 */
export interface OrchestrateResponse {
  /** The model-generated reply to the user's input. */
  reply: string;
  /** The model identifier that produced this reply. */
  model: string;
}

/**
 * Typed error codes for orchestration failures.
 *
 * Includes all LLM provider error codes plus orchestration-specific codes.
 * Safe for API consumers; never exposes stack traces, secrets, or internals.
 */
export type OrchestrationErrorCode = LLMErrorCode | 'invalid_input';

// ---------------------------------------------------------------------------
// Tool system contracts
// ---------------------------------------------------------------------------

/**
 * Risk classification for a registered tool.
 *
 * These values are sourced from trusted application metadata only.
 * The LLM must never be able to supply, override, or influence a tool's
 * risk classification.
 *
 * GREEN  — non-sensitive, non-side-effecting; may run automatically within scope.
 * YELLOW — bounded/reversible local change; requires preconfigured narrow scope.
 * RED    — external side effect or sensitive operation; requires explicit owner approval.
 * BLOCKED — must never execute autonomously; no approval can override this.
 */
export type RiskClassification = 'GREEN' | 'YELLOW' | 'RED' | 'BLOCKED';

/**
 * A trusted, application-registered tool definition.
 *
 * Tool definitions are set at application startup. The LLM may not register,
 * modify, or override any field of a ToolDefinition.
 */
export interface ToolDefinition {
  /** Stable unique identifier for this tool (e.g. "system.echo"). */
  id: string;
  /** Human-readable tool name. */
  name: string;
  /** Short description of what the tool does. Safe to log. */
  description: string;
  /** Risk classification from trusted application metadata — never from LLM output. */
  riskClassification: RiskClassification;
  /** JSON Schema object describing the expected input arguments. */
  inputSchema: Record<string, unknown>;
  /** Human-readable description of the tool output. */
  outputDescription: string;
}

/**
 * A proposed tool invocation produced by the application after LLM reasoning.
 *
 * The LLM produces intent; the application produces a ToolInvocation.
 * The LLM must never construct a ToolInvocation directly.
 */
export interface ToolInvocation {
  /** Unique identifier for this invocation instance. */
  invocationId: string;
  /** The registered tool ID to invoke. Must match a ToolDefinition.id. */
  toolId: string;
  /** Validated, sanitised arguments. Must conform to the tool's inputSchema. */
  arguments: Record<string, unknown>;
}

/**
 * The result returned after a ToolRunner execution attempt.
 *
 * Contains only bounded, sanitised data. Raw tool output, stack traces,
 * and secrets must never appear here.
 */
export interface ToolResult {
  /** The invocation ID this result corresponds to. */
  invocationId: string;
  /** Whether execution succeeded. */
  success: boolean;
  /** Bounded result payload on success. Never contains secrets. */
  data?: Record<string, unknown>;
  /** Application-level error code on failure. */
  errorCode?: ToolRunnerErrorCode;
  /** Safe error description on failure. No stack traces or internals. */
  errorMessage?: string;
}

/**
 * Typed error codes for ToolRunner failures.
 */
export type ToolRunnerErrorCode =
  | 'tool_not_found'
  | 'invalid_arguments'
  | 'policy_blocked'
  | 'approval_required'
  | 'execution_failed';

/**
 * The outcome of a policy gateway evaluation.
 *
 * Policy decisions are deterministic and based solely on trusted tool
 * metadata. LLM-generated claims must never influence a policy decision.
 */
export type PolicyDecision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'BLOCK';

/**
 * Full policy evaluation result returned by the PolicyGateway.
 */
export interface PolicyOutcome {
  /** The access decision. */
  decision: PolicyDecision;
  /** Human-readable reason for the decision. Safe to log. */
  reason: string;
  /** Whether explicit owner approval is required before execution. */
  approvalRequired: boolean;
}

/**
 * Approval state of a tool invocation.
 */
export type ApprovalState = 'not_required' | 'pending' | 'approved' | 'denied';

/**
 * Execution state of a tool invocation.
 */
export type ExecutionState = 'not_executed' | 'succeeded' | 'failed' | 'blocked';

/**
 * A single audit record produced at the policy/execution boundary.
 *
 * Audit records are append-only. No audit event may be modified or deleted
 * by the application. Records must never contain credentials, secrets,
 * raw authorization tokens, or unrestricted prompt content.
 */
export interface ToolAuditEvent {
  /** Unique event identifier. */
  eventId: string;
  /** UTC timestamp of the event. */
  timestampUtc: string;
  /** The tool invocation this event describes. */
  invocationId: string;
  /** The tool identifier. */
  toolId: string;
  /** The risk classification evaluated. */
  riskClassification: RiskClassification;
  /** The policy gateway's decision. */
  policyDecision: PolicyDecision;
  /** Approval state at time of this event. */
  approvalState: ApprovalState;
  /** Execution state at time of this event. */
  executionState: ExecutionState;
  /** Application-level result classification. */
  resultClassification: 'success' | 'failure' | 'blocked' | 'pending_approval';
  /** Correlation identifier linking related events. */
  correlationId: string;
}
