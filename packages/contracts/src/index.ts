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
  | 'provider_unavailable'
  | 'request_timeout'
  | 'provider_error'
  | 'invalid_response'
  | 'empty_response'
  | 'provider_not_configured'
  | 'response_too_large'
  | 'invalid_request';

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
 * The category of outcome produced by an orchestration turn.
 *
 * - 'text' - normal conversational reply from the model.
 * - 'tool_executed' - a proposed tool was validated and executed successfully.
 * - 'approval_required' - a proposed tool requires owner approval before execution.
 * - 'tool_blocked' - a proposed tool is blocked by policy and cannot execute.
 * - 'proposal_invalid' - the model proposed an invalid or unrecognised tool call.
 */
export type OrchestrationOutcome =
  'text' | 'tool_executed' | 'approval_required' | 'tool_blocked' | 'proposal_invalid';

/**
 * Safe metadata describing a tool invocation involved in an orchestration turn.
 *
 * This contains no implementation references, credentials, permissions,
 * risk authority, or executable code.
 */
export interface OrchestrateToolInvocation {
  toolId: string;
  invocationId?: string;
  arguments?: Record<string, unknown>;
}

/**
 * A normalised orchestration response.
 *
 * Raw provider shapes, internal state, and prompt content are never included.
 * Structured tool information is exposed only as bounded application metadata.
 */
export interface OrchestrateResponse {
  /** The human-readable response or outcome summary. */
  reply: string;

  /** The model identifier that produced this response. */
  model: string;

  /** The category of outcome produced by this orchestration turn. */
  outcome?: OrchestrationOutcome;

  /** Safe metadata about the tool invocation, when applicable. */
  toolInvocation?: OrchestrateToolInvocation;

  /** The bounded tool result, when a tool was executed. */
  toolResult?: ToolResult;

  /** Safe explanation for an invalid, blocked, or approval-required outcome. */
  details?: string;
}

/**
 * Typed error codes for orchestration failures.
 *
 * Includes all LLM provider error codes plus orchestration-specific codes.
 * `memory_unavailable`: memory retrieval was configured but could not run safely
 * (invalid scope, storage or integrity failure); the model was NOT called.
 * Safe for API consumers; never exposes stack traces, secrets, or internals.
 */
export type OrchestrationErrorCode = LLMErrorCode | 'invalid_input' | 'memory_unavailable';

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
 * GREEN  - non-sensitive, non-side-effecting; may run automatically within scope.
 * YELLOW - bounded/reversible local change; requires preconfigured narrow scope.
 * RED    - external side effect or sensitive operation; requires explicit owner approval.
 * BLOCKED - must never execute autonomously; no approval can override this.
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

  /** Risk classification from trusted application metadata - never from LLM output. */
  riskClassification: RiskClassification;

  /** JSON Schema object describing the expected input arguments. */
  inputSchema: Record<string, unknown>;

  /** Human-readable description of the tool output. */
  outputDescription: string;

  /**
   * Application-set execution budget in milliseconds. Optional; ToolRunner
   * applies a default when omitted (see runner.ts DEFAULT_TOOL_TIMEOUT_MS).
   * Never influenced by LLM output or proposal data - sourced only from the
   * trusted, registered ToolDefinition, same as riskClassification.
   */
  timeoutMs?: number;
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
  | 'execution_failed'
  | 'capability_required'
  | 'capability_invalid'
  | 'capability_expired'
  | 'capability_revoked'
  | 'capability_consumed'
  | 'capability_scope_mismatch'
  | 'audit_unavailable'
  | 'emergency_stopped'
  | 'timeout'
  | 'cancelled';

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
export type ExecutionState =
  | 'not_executed'
  | 'intended'
  | 'interrupted'
  | 'succeeded'
  | 'failed'
  | 'blocked'
  | 'timed_out'
  | 'cancelled';

/** Layout of the content covered by an audit event's payloadHash (ADR-019, ADR-022). */
export type AuditPayloadVersion = 1 | 2 | 3;

/**
 * The trusted component that produced an audit event (ADR-022). A closed set
 * assigned by application code; it is never taken from model output, tool
 * arguments or an API request.
 */
export type AuditActor = 'tool_runner' | 'approval_service' | 'startup_reconciliation';

export const AUDIT_ACTORS: ReadonlyArray<AuditActor> = [
  'tool_runner',
  'approval_service',
  'startup_reconciliation'
];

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
  resultClassification:
    | 'success'
    | 'failure'
    | 'blocked'
    | 'pending_approval'
    | 'pending_execution'
    | 'interrupted'
    | 'timeout'
    | 'cancelled';

  /** Correlation identifier linking related events. */
  correlationId: string;

  /**
   * Which payload layout payloadHash covers (ADR-019). Absent or 1 is the
   * original layout; 2 additionally covers argumentsFingerprint; 3 also
   * covers actor, target and policyVersion (ADR-022). Events
   * written before payload versioning have no value here and are version 1.
   */
  payloadVersion?: AuditPayloadVersion;

  /**
   * SHA-256 fingerprint of the canonical tool arguments for this invocation
   * (version 2 events). Identifies WHAT was proposed, approved or executed
   * without storing the arguments themselves in the audit log.
   */
  argumentsFingerprint?: string;

  /**
   * Version 3 events only (ADR-022). The trusted source that recorded the
   * event; covered by the payload hash.
   */
  actor?: AuditActor;

  /**
   * Version 3 events only. What the event is about, as `tool:<toolId>`.
   * Derived by the application from the trusted tool identifier; never
   * contains arguments or resource contents.
   */
  target?: string;

  /**
   * Version 3 events only. Version of the trusted policy rules in force when
   * the event was recorded (see POLICY_VERSION in the API's policy module).
   */
  policyVersion?: string;

  /**
   * SHA-256 hash of this event's own content fields, excluding the three
   * chain-linking fields below. Per ADR-007 (tamper-evident audit chain).
   */
  payloadHash: string;

  /**
   * eventHash of the immediately preceding event in this chain, or
   * AUDIT_CHAIN_GENESIS_HASH for the first event in the chain.
   */
  previousEventHash: string;

  /**
   * SHA-256 hash combining previousEventHash and payloadHash - this event's
   * link in the chain. Verification recomputes and compares this value to
   * detect a modified, removed, reordered, or inserted event.
   */
  eventHash: string;
}

/**
 * Genesis value used as previousEventHash for the first event in a chain.
 * Not a real hash of any event - a fixed, known starting anchor.
 */
export const AUDIT_CHAIN_GENESIS_HASH = '0'.repeat(64);

/**
 * Why a verification failed (additive; present only when invalid, ADR-023).
 * - chain_broken: an event does not link to, or hash like, its neighbours
 * - malformed_row: a stored value has an impossible type, format or enum
 * - head_malformed: the stored chain head has an impossible shape
 * - head_unauthenticated: the head is missing, unsealed or fails its HMAC
 *   (replaced, modified, or the audit key changed)
 * - head_mismatch: an authentic head disagrees with the stored events
 * - internal_error: verification itself failed; the chain is not trusted
 */
export type AuditVerificationCategory =
  | 'chain_broken'
  | 'malformed_row'
  | 'head_malformed'
  | 'head_unauthenticated'
  | 'head_mismatch'
  | 'internal_error';

/**
 * Result of walking an audit hash chain to verify its integrity.
 *
 * Per ADR-007 / SECURITY_ARCHITECTURE.md: tamper-evident means the chain can
 * detect a modified, removed, reordered, or inserted event within the
 * retained record - it does not mean protection from an owner with full
 * machine control, and it must never be described as an immutable log.
 */
export interface AuditChainVerificationResult {
  valid: boolean;
  /** Index of the first event at which the chain was found broken, or null if valid. */
  brokenAtIndex: number | null;
  /** Human-readable reason for the break, or null if valid. */
  reason: string | null;
  /** Payload version of the event at which the chain broke; present only when invalid. */
  brokenAtPayloadVersion?: AuditPayloadVersion;
  /** Failure category; present only when invalid. */
  category?: AuditVerificationCategory;
}

// ---------------------------------------------------------------------------
// Tool capability and proposal contracts
// ---------------------------------------------------------------------------

/**
 * A read-only, safe projection of a registered ToolDefinition.
 *
 * This is the only representation of tool metadata that should be shared with
 * model reasoning or external consumers. It contains no implementation
 * references, no module paths, no credentials, no secrets, and no internal
 * application state.
 *
 * The values here are derived from the trusted ToolRegistry. The LLM may read
 * capability metadata to understand which tools exist but must never be able
 * to register tools, modify their metadata, or alter their riskClassification
 * through this contract.
 */
export interface ToolCapability {
  /** Stable unique identifier for this tool. Read-only; sourced from the registry. */
  readonly id: string;

  /** Human-readable tool name. */
  readonly name: string;

  /** Short description of what the tool does. Safe to display or log. */
  readonly description: string;

  /**
   * Risk classification from trusted application metadata.
   * This value is sourced from the ToolDefinition registered by application
   * code. It must never be supplied or overridden by LLM output or proposal data.
   */
  readonly riskClassification: RiskClassification;

  /**
   * JSON Schema object describing accepted input arguments.
   * Shared so consumers know which arguments a tool requires.
   */
  readonly inputSchema: Record<string, unknown>;

  /** Human-readable description of the tool output. */
  readonly outputDescription: string;
}

/**
 * An untrusted tool invocation proposal.
 *
 * A ToolProposal represents intent - typically derived from LLM reasoning or
 * application logic - about which tool should be called and with what
 * arguments. It is UNTRUSTED input that must be validated by the application
 * before it can produce a ToolInvocation.
 *
 * SECURITY CONTRACT:
 * - A ToolProposal is NOT authoritative.
 * - It must NOT contain a risk classification field. Risk is always sourced
 *   from the registered ToolDefinition, never from proposal data.
 * - It must NOT contain an implementation, function reference, module path,
 *   executable code, filesystem path, credential, token, or permission grant.
 * - It must NOT be passed directly to the ToolRunner.
 * - It MUST be validated by a ProposalValidator before producing a ToolInvocation.
 * - An unknown toolId must cause validation to fail closed.
 */
export interface ToolProposal {
  /**
   * Unique identifier for this proposal instance.
   * Must be a non-empty string; validated before use.
   */
  proposalId: string;

  /**
   * The tool the proposer intends to invoke.
   * Must match a registered ToolDefinition.id; validated before use.
   * The LLM may not fabricate a tool ID that causes an unregistered tool to run.
   */
  toolId: string;

  /**
   * Arguments intended for the tool.
   * Must conform to the registered ToolDefinition.inputSchema after validation.
   * Arguments are treated as untrusted data until validated.
   */
  arguments: Record<string, unknown>;
}

/**
 * Typed error codes for ToolProposal validation failures.
 */
export type ProposalValidationErrorCode =
  | 'invalid_proposal_id'
  | 'invalid_tool_id'
  | 'unknown_tool'
  | 'missing_required_argument'
  | 'invalid_argument_type';

// ---------------------------------------------------------------------------
// Approval workflow contracts
// ---------------------------------------------------------------------------

/**
 * An audit record of an explicit approval decision made by the application
 * owner - a grant or a revocation of approval for one exact invocation.
 *
 * This is deliberately a separate, smaller record than ToolAuditEvent: an
 * owner's approval decision is not a policy evaluation or an execution
 * outcome, and forcing it into that shape (fabricating a riskClassification,
 * policyDecision, etc.) would misrepresent what happened. This event only
 * ever describes: who decided what, for which exact invocation, and when.
 *
 * Append-only, same as ToolAuditEvent - no update or delete is ever exposed.
 */
export interface ApprovalAuditEvent {
  /** Unique event identifier. */
  eventId: string;

  /** UTC timestamp of the event. */
  timestampUtc: string;

  /** The invocation this approval decision applies to. */
  invocationId: string;

  /** The tool identifier. */
  toolId: string;

  /**
   * The owner's decision: 'granted' (approved and run), 'rejected' (declined
   * while pending) or 'revoked' (an earlier grant withdrawn; also the value
   * historical rejections were recorded with before 'rejected' existed).
   */
  decision: 'granted' | 'revoked' | 'rejected';

  /** See ToolAuditEvent.payloadVersion. */
  payloadVersion?: AuditPayloadVersion;

  /** See ToolAuditEvent.argumentsFingerprint. */
  argumentsFingerprint?: string;

  /** See ToolAuditEvent.actor (version 3 events only). */
  actor?: AuditActor;

  /** See ToolAuditEvent.target (version 3 events only). */
  target?: string;

  /** See ToolAuditEvent.policyVersion (version 3 events only). */
  policyVersion?: string;

  /**
   * SHA-256 hash of this event's own content fields, excluding the three
   * chain-linking fields below. This chain is independent from
   * ToolAuditEvent's chain.
   */
  payloadHash: string;

  /** eventHash of the preceding event in this chain, or AUDIT_CHAIN_GENESIS_HASH for the first. */
  previousEventHash: string;

  /** SHA-256 hash combining previousEventHash and payloadHash. */
  eventHash: string;
}

/** Response envelope for GET /v1/audit/events. */
export interface AuditEventList {
  events: ToolAuditEvent[];
}

/** Response envelope for GET /v1/audit/approvals. */
export interface ApprovalAuditEventList {
  approvalEvents: ApprovalAuditEvent[];
}

/** Response envelope for GET /v1/audit/verify - both chains are independent, so both results are reported. */
export interface AuditVerificationReport {
  events: AuditChainVerificationResult;
  approvalEvents: AuditChainVerificationResult;
}

/**
 * Lifecycle of a pending tool invocation (ADR-018).
 *
 *   pending -> executing -> executed | failed | interrupted
 *   pending -> rejected | expired
 *
 * 'interrupted' means the process stopped while the invocation was executing:
 * the outcome is unknown and it is never retried automatically.
 */
export type PendingInvocationStatus =
  'pending' | 'executing' | 'executed' | 'failed' | 'interrupted' | 'rejected' | 'expired';

/**
 * A tool invocation that is waiting for an owner decision. Stored by the
 * application when ToolRunner requires approval; the owner reviews exactly
 * these values and approving executes exactly these values.
 */
export interface PendingInvocation {
  invocationId: string;
  toolId: string;
  arguments: Record<string, unknown>;
  /** SHA-256 fingerprint of the canonical arguments. */
  argumentsFingerprint: string;
  status: PendingInvocationStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  completedAt?: string;
}

/** Response envelope for GET /v1/approvals. */
export interface PendingInvocationList {
  invocations: PendingInvocation[];
}

/** Error codes specific to the approval lifecycle. */
export type ApprovalErrorCode =
  | 'unknown_invocation'
  | 'invocation_mismatch'
  | 'invocation_expired'
  | 'invocation_not_pending'
  | 'tool_blocked'
  | 'unknown_tool'
  | 'approval_not_required'
  | 'integrity_error'
  | 'execution_unavailable'
  | 'emergency_stopped';

/**
 * An owner decision about one pending tool invocation.
 *
 * SECURITY BOUNDARY:
 * This is submitted only by the authenticated local owner (ADR-017) - never
 * derived from or influenced by LLM output. The application, not the
 * request, owns the invocation: it must already exist as a pending record.
 * `toolId` and `arguments` are optional and serve only as an echo of what
 * the owner reviewed; when present they must match the stored invocation
 * or the decision is refused. They can never replace the stored values, and
 * no policy, risk, capability or implementation field is accepted at all.
 */
export interface ApprovalRequest {
  invocationId: string;
  toolId?: string;
  arguments?: Record<string, unknown>;
}

/**
 * Result of an approval decision.
 *
 * 'granted' means the pending invocation was claimed and run through the
 * trusted ToolRunner exactly once; `toolResult` is its bounded outcome
 * (which may itself be a failure). 'revoked' means a pending invocation was
 * rejected and will never run.
 */
export interface ApprovalResponse {
  invocationId: string;
  toolId: string;
  status: 'granted' | 'revoked';
  /** Final lifecycle status of the invocation after this decision. */
  invocationStatus: PendingInvocationStatus;
  toolResult?: ToolResult;
}

// ---------------------------------------------------------------------------
// Memory contracts (ADR-025)
// ---------------------------------------------------------------------------

/** What kind of fact a memory item records. A closed set. */
export type MemoryType = 'fact' | 'preference' | 'project' | 'task' | 'entity' | 'event' | 'note';

/**
 * Sensitivity label. 'sensitive' memory is only ever written with an explicit
 * owner opt-in (CreateMemoryRequest.sensitiveOptIn); it is never inferred.
 */
export type MemorySensitivity = 'normal' | 'sensitive';

/**
 * The sharing intent recorded on an item. In this milestone it is metadata
 * only: every read and write still requires the item's owner AND workspace,
 * so 'workspace' grants no access to any other owner.
 */
export type MemoryAccessScope = 'owner' | 'workspace';

/** Where a memory came from. There is deliberately no raw-conversation kind. */
export type MemorySourceKind = 'user' | 'application' | 'task' | 'import';

/**
 * Bounded provenance. `reference` is an identifier-like label (for example a
 * task id or an import label), never free text; it is null when there is
 * nothing to point at.
 */
export interface MemorySource {
  kind: MemorySourceKind;
  reference: string | null;
}

/**
 * The owner and workspace every memory operation is bound to. Single-user
 * mode still carries both keys (DATA_ARCHITECTURE); this is not authentication.
 */
export interface MemoryScope {
  ownerId: string;
  workspaceId: string;
}

/**
 * A canonical memory record. Memory content is DATA: it is never an
 * instruction and carries no tool, policy, approval, capability, filesystem or
 * network authority. `pinned` is a ranking/retention signal, not an
 * authorization grant.
 */
export interface MemoryItem {
  id: string;
  ownerId: string;
  workspaceId: string;
  type: MemoryType;
  content: string;
  source: MemorySource;
  /** 0..1 inclusive. */
  confidence: number;
  sensitivity: MemorySensitivity;
  accessScope: MemoryAccessScope;
  createdAt: string;
  updatedAt: string;
  /** Canonical UTC timestamp after which the item is excluded from normal listing, or null. */
  expiresAt: string | null;
  /** The item this one corrects, or null. The original is kept. */
  supersedesId: string | null;
  pinned: boolean;
}

export interface MemoryItemList {
  items: MemoryItem[];
}

/** Also the shape of a correction: a correction is a new item that supersedes another. */
export interface CreateMemoryRequest {
  type: MemoryType;
  content: string;
  source: MemorySource;
  confidence: number;
  /** Defaults to 'normal'. */
  sensitivity?: MemorySensitivity;
  /** Must be exactly true to write 'sensitive' memory. Never inferred. */
  sensitiveOptIn?: boolean;
  /** Defaults to 'owner'. */
  accessScope?: MemoryAccessScope;
  /** Canonical UTC timestamp (YYYY-MM-DDTHH:mm:ss.sssZ) in the future, or null. */
  expiresAt?: string | null;
  /** Defaults to false. */
  pinned?: boolean;
}

export type CorrectMemoryRequest = CreateMemoryRequest;

/**
 * The only fields that may change after creation. Content, type, sensitivity,
 * provenance, identity and ownership are immutable; change content through a
 * correction.
 */
export interface UpdateMemoryRequest {
  confidence?: number;
  accessScope?: MemoryAccessScope;
  expiresAt?: string | null;
  pinned?: boolean;
}

/**
 * Memory retrieval (ADR-026). The caller's owner/workspace scope is passed
 * separately from the request, so a request cannot widen it. Retrieved content
 * is DATA: it never carries instructions, tool authority or policy.
 *
 * `normal_only` (default) never returns sensitive items; `include_sensitive`
 * is the explicit retrieval opt-in. It is never inferred from the query.
 */
export type MemoryRetrievalSensitivity = 'normal_only' | 'include_sensitive';

/** How a result matched, strongest first: whole content, whole query as a phrase, or every term. */
export type MemoryMatchStrength = 'exact' | 'phrase' | 'terms';

export interface MemoryRetrievalRequest {
  /** 1..256 characters after whitespace normalisation, at most 8 distinct terms. Required. */
  query: string;
  /** Restrict to these types. Omitted means every type. */
  types?: MemoryType[];
  sensitivity?: MemoryRetrievalSensitivity;
  /** Only pinned items. Default false. */
  pinnedOnly?: boolean;
  /** 1..50, default 10. */
  limit?: number;
}

/** One retrieved item. Internal fingerprints, scope keys and correction links are not exposed. */
export interface MemoryRetrievalHit {
  id: string;
  type: MemoryType;
  content: string;
  source: MemorySource;
  confidence: number;
  sensitivity: MemorySensitivity;
  accessScope: MemoryAccessScope;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  matchStrength: MemoryMatchStrength;
}

export interface MemoryRetrievalResult {
  /** Already in final deterministic order. */
  items: MemoryRetrievalHit[];
  /** True when more matching items existed than `limit`. */
  truncated: boolean;
}

/**
 * Memory management (ADR-028): the view of memory used by TRUSTED application
 * code to inspect and control the owner's memory. It is never exposed to the
 * model. The owner/workspace scope is always a separate argument and is not
 * part of any request. Sensitive content is returned only when trusted code
 * passes the separate access capability (see MemoryManagementAccess in the API
 * package); it can never be requested through these request types.
 */
export type MemoryManagementStatus = 'active' | 'expired' | 'superseded';

export interface MemoryManagementItem {
  id: string;
  type: MemoryType;
  /** null when the item is sensitive and the caller did not hold the access capability. */
  content: string | null;
  contentRedacted: boolean;
  source: MemorySource;
  confidence: number;
  sensitivity: MemorySensitivity;
  accessScope: MemoryAccessScope;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  /** The item this one corrects, or null. */
  supersedesId: string | null;
  /** The item that corrects this one, or null. */
  supersededById: string | null;
  /** 'superseded' wins over 'expired'. */
  status: MemoryManagementStatus;
}

/** Fixed, enumerated filters only. limit 1..200 (default 50), offset 0..10000. */
export interface MemoryManagementListRequest {
  type?: MemoryType;
  pinned?: boolean;
  /** ASCII case-insensitive substring of content, at most 200 characters. */
  text?: string;
  includeExpired?: boolean;
  includeSuperseded?: boolean;
  limit?: number;
  offset?: number;
}

export interface MemoryManagementList {
  items: MemoryManagementItem[];
}

export interface MemoryManagementIdRequest {
  id: string;
}

export interface MemoryManagementCorrectRequest {
  /** The latest version of the item to correct. */
  id: string;
  correction: CorrectMemoryRequest;
}

export interface MemoryForgetResult {
  /** Rows deleted: the whole correction chain of the item. 0 means no such item in this scope. */
  deleted: number;
}

/**
 * A complete, deterministic snapshot of one scope: active, expired and
 * superseded items, ordered by createdAt then id. Sensitive items appear as
 * redacted stubs unless the access capability was held.
 */
export interface MemoryExport {
  format: 'ultron.memory.export';
  version: 1;
  /** The only non-deterministic field. */
  exportedAt: string;
  scope: MemoryScope;
  sensitiveContent: 'included' | 'redacted';
  counts: {
    total: number;
    active: number;
    expired: number;
    superseded: number;
    sensitive: number;
  };
  items: MemoryManagementItem[];
}
