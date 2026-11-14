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

export interface UpdateTaskRequest {
  title?: string | undefined;
  description?: string | undefined;
  status?: TaskStatus | undefined;
}

// ---------------------------------------------------------------------------
// LLM provider contracts
// ---------------------------------------------------------------------------

/**
 * Supported MIME types for multimodal image ingestion (ADR-039).
 */
export type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/**
 * An image attachment provided for multimodal inference (ADR-039).
 */
export interface ImageAttachment {
  /** The MIME type of the image. */
  mimeType: ImageMimeType;
  /** Base64-encoded image data without the data: URL prefix. */
  data: string;
  /** Optional file or attachment name for user display. */
  name?: string | undefined;
}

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
  model?: string | undefined;

  /**
   * Optional image attachments for multimodal perception (ADR-039).
   */
  images?: ImageAttachment[] | undefined;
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
 * Supported LLM provider types (ADR-010, ADR-038).
 */
export type LLMProviderType = 'ollama' | 'gemini' | 'anthropic' | 'openai' | 'multi' | 'none';

export interface ActiveModelOption {
  provider: LLMProviderType;
  model: string;
  label: string;
  default?: boolean;
}

export interface LLMProvidersStatusResponse {
  configuredProviders: LLMProviderType[];
  defaultProvider: LLMProviderType;
  availableModels: ActiveModelOption[];
  allowRemoteLlm: boolean;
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

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[] | undefined;
}

/**
 * A bounded request to the orchestrator.
 *
 * Contains only the validated user input and optional recent conversation history.
 * The orchestrator is responsible for constructing the full prompt; no credentials,
 * filesystem content, database state, or environment values may be included here.
 */
export interface OrchestrateRequest {
  /** The user's input text. Must be non-empty and within the allowed length. */
  input: string;

  /** Optional recent conversation history for multi-turn dialogue context. */
  history?: ChatMessage[] | undefined;

  /** Optional model identifier or provider override (ADR-038). */
  model?: string | undefined;

  /** Optional image attachments for multimodal perception (ADR-039). */
  images?: ImageAttachment[] | undefined;

  /** Optional conversation identifier for cross-turn dialogue continuity and message persistence. */
  conversationId?: string | undefined;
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

  /** Optional internal reasoning / chain-of-thought extracted from thinking models (ADR-039). */
  thought?: string;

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

/** Layout of the content covered by an audit event's payloadHash (ADR-019, ADR-022, ADR-029). */
export type AuditPayloadVersion = 1 | 2 | 3 | 4;

/**
 * The trusted component that produced an audit event (ADR-022, ADR-029). A closed set
 * assigned by application code; it is never taken from model output, tool
 * arguments or an API request.
 */
export type AuditActor =
  'tool_runner' | 'approval_service' | 'startup_reconciliation' | 'browser_supervisor';

export const AUDIT_ACTORS: ReadonlyArray<AuditActor> = [
  'tool_runner',
  'approval_service',
  'startup_reconciliation',
  'browser_supervisor'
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
   * Version 4 events only (ADR-029). Safe origin of the requested resource
   * (`scheme://host:port` only). Never contains path, query, or secrets.
   */
  origin?: string | null;

  /**
   * Version 4 events only (ADR-029). 1 if origin was withheld per policy/privacy, 0 otherwise.
   */
  originWithheld?: 0 | 1;

  /**
   * Version 4 events only (ADR-029). Structured machine-readable detail code from a closed set.
   */
  detailCode?: string;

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

  /** See ToolAuditEvent.origin (version 4 events only). */
  origin?: string | null;

  /** See ToolAuditEvent.originWithheld (version 4 events only). */
  originWithheld?: 0 | 1;

  /** See ToolAuditEvent.detailCode (version 4 events only). */
  detailCode?: string;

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

// ---------------------------------------------------------------------------
// Workspace file contracts
// ---------------------------------------------------------------------------

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  sizeBytes: number;
  updatedAt: string;
}

export interface WorkspaceFileList {
  root: string;
  files: WorkspaceFileEntry[];
}

export interface WorkspaceFileContent {
  path: string;
  content: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface SaveWorkspaceFileRequest {
  path: string;
  content: string;
}

// ---------------------------------------------------------------------------
// Emergency stop contracts (ADR-024)
// ---------------------------------------------------------------------------

export type EmergencyStopState = 'running' | 'stopped';

export interface EmergencyStopStatus {
  state: EmergencyStopState;
  stopped: boolean;
  generation: number;
}

// ---------------------------------------------------------------------------
// Web research & browser content contracts (ADR-029 Phase 5)
// ---------------------------------------------------------------------------

export interface WebLinkCandidate {
  text: string;
  url: string;
  flag?: 'different_host' | undefined;
}

/**
 * Untrusted web content result envelope (ADR-029 D8, D10).
 * Always carries untrusted: true; bounded to strict size caps.
 */
export interface UntrustedWebContentV1 {
  untrusted: true;
  requestedUrl: string;
  finalUrl: string;
  title: string;
  text: string;
  links: WebLinkCandidate[];
  linksOmitted: number;
  truncation: {
    text: boolean;
    links: boolean;
  };
}

// ---------------------------------------------------------------------------
// Email Integration contracts (ADR-030 Phase 6)
// ---------------------------------------------------------------------------

export interface EmailSummaryItem {
  id: string;
  threadId: string;
  date: string;
  from: string;
  subject: string;
  snippet: string;
}

export interface EmailSearchInput {
  q: string;
  maxResults?: number | undefined;
}

export interface EmailSearchResult {
  items: EmailSummaryItem[];
  totalEstimated: number;
}

export interface EmailReadInput {
  messageId: string;
}

/**
 * Untrusted email content result envelope (ADR-030 Phase 6).
 * External email content is untrusted data and carries untrusted: true.
 * Untrusted text must never be interpreted directly as model system instructions.
 */
export interface UntrustedEmailContentV1 {
  untrusted: true;
  id: string;
  threadId: string;
  from: string;
  to: string[];
  cc?: string[] | undefined;
  subject: string;
  date: string;
  textBody: string;
  snippet: string;
}

export interface EmailDraftCreateInput {
  to: string[];
  subject: string;
  body: string;
  cc?: string[] | undefined;
  threadId?: string | undefined;
}

export interface EmailDraftCreateResult {
  draftId: string;
  messageId: string;
  webPreviewUrl: string;
}

// ---------------------------------------------------------------------------
// Autonomous Planning Engine contracts (ADR-031)
// ---------------------------------------------------------------------------

export type PlanStepStatus =
  'pending' | 'executing' | 'approval_required' | 'completed' | 'failed' | 'skipped';

export type PlanExecutionStatus =
  'idle' | 'running' | 'paused_for_approval' | 'completed' | 'failed' | 'stopped';

export interface PlanStepV1 {
  id: string;
  index: number;
  description: string;
  toolName: string;
  parameters: Record<string, unknown>;
  riskClass: RiskClassification;
  status: PlanStepStatus;
  dependsOnStepId?: string | undefined;
  result?: unknown | undefined;
  error?: string | undefined;
}

export interface PlanExecutionReportV1 {
  planId: string;
  goal: string;
  status: PlanExecutionStatus;
  steps: PlanStepV1[];
  currentStepIndex: number;
  startedAt: string;
  completedAt?: string | undefined;
  haltReason?: string | undefined;
}

// ---------------------------------------------------------------------------
// Calendar Integration contracts (ADR-032 Phase 7)
// ---------------------------------------------------------------------------

export interface CalendarEventV1 {
  id: string;
  summary: string;
  description?: string | undefined;
  start: string; // ISO 8601
  end: string; // ISO 8601
  location?: string | undefined;
  attendees?: string[] | undefined;
  htmlLink?: string | undefined;
}

export interface CalendarListInput {
  timeMin?: string | undefined;
  timeMax?: string | undefined;
  maxResults?: number | undefined;
}

export interface CalendarListResult {
  events: CalendarEventV1[];
  timeZone: string;
}

export interface CalendarCreateEventInput {
  summary: string;
  start: string;
  end: string;
  description?: string | undefined;
  location?: string | undefined;
  attendees?: string[] | undefined;
}

export interface CalendarUpdateEventInput {
  eventId: string;
  summary?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  description?: string | undefined;
  location?: string | undefined;
}

export interface CalendarDeleteEventInput {
  eventId: string;
}

// ---------------------------------------------------------------------------
// Shell & Computer Interaction contracts (ADR-033 Phase 8)
// ---------------------------------------------------------------------------

export interface ShellExecuteInput {
  command: string;
  args?: string[] | undefined;
  cwd?: string | undefined;
  env?: Record<string, string> | undefined;
}

export interface ShellExecuteResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

// ---------------------------------------------------------------------------
// Personal Workflows & Routine Engine contracts (ADR-034 Phase 9)
// ---------------------------------------------------------------------------

export interface RoutineStepTemplate {
  id: string;
  description: string;
  toolName: string;
  parameters: Record<string, unknown>;
  dependsOnStepId?: string | undefined;
}

export interface RoutineParameterDefinition {
  name: string;
  description: string;
  defaultValue?: string | undefined;
}

export interface WorkflowRoutineV1 {
  id: string;
  name: string;
  description: string;
  goalTemplate: string;
  steps: RoutineStepTemplate[];
  parameters: RoutineParameterDefinition[];
  createdAt: string;
}

export interface WorkflowRoutineExecutionV1 {
  executionId: string;
  routineId: string;
  planId: string;
  status: string;
  startedAt: string;
}

// ---------------------------------------------------------------------------
// Proactive Scheduled Routines & Automation Engine contracts (ADR-035 Phase 12)
// ---------------------------------------------------------------------------

export interface ScheduledRoutineV1 {
  id: string;
  routineId: string;
  name: string;
  scheduleCron: string;
  parameters: Record<string, string>;
  enabled: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  lastRunStatus?: 'completed' | 'paused_for_approval' | 'failed' | null;
  createdAt: string;
}

export interface CreateScheduledRoutineRequest {
  routineId: string;
  name?: string | undefined;
  scheduleCron: string;
  parameters?: Record<string, string> | undefined;
  enabled?: boolean | undefined;
}

export interface UpdateScheduledRoutineRequest {
  name?: string | undefined;
  scheduleCron?: string | undefined;
  parameters?: Record<string, string> | undefined;
  enabled?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// Social, Developer & Content Operations contracts (ADR-036 Phase 10)
// ---------------------------------------------------------------------------

export type ContentPlatform = 'github_release' | 'github_issue' | 'webhook' | 'social_digest';

export type ContentDraftStatus = 'draft' | 'previewed' | 'published';

export interface ContentDraftV1 {
  id: string;
  title: string;
  targetPlatform: ContentPlatform;
  content: string;
  metadata: Record<string, unknown>;
  status: ContentDraftStatus;
  publishedAt?: string | null;
  publishedUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DraftContentInput {
  title: string;
  targetPlatform: ContentPlatform;
  content: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface DraftContentResult {
  draft: ContentDraftV1;
}

export interface PreviewContentInput {
  draftId?: string | undefined;
  title?: string | undefined;
  targetPlatform: ContentPlatform;
  content: string;
}

export interface PreviewContentResult {
  targetPlatform: ContentPlatform;
  renderedMarkdown: string;
  characterCount: number;
  wordCount: number;
  valid: boolean;
  warnings: string[];
}

export interface PublishContentInput {
  draftId: string;
  destinationUri?: string | undefined;
}

export interface PublishContentResult {
  draftId: string;
  targetPlatform: ContentPlatform;
  publishedUrl: string;
  publishedAt: string;
  contentPayloadHash: string;
}

// ---------------------------------------------------------------------------
// Consented Client Workflows & CRM Engine contracts (ADR-037 Phase 11)
// ---------------------------------------------------------------------------

export type ClientLifecycleStage = 'lead' | 'active' | 'on_hold' | 'archived';

export type ClientInteractionType = 'call' | 'meeting' | 'email' | 'note';

export interface ClientRecordV1 {
  id: string;
  name: string;
  company: string;
  stage: ClientLifecycleStage;
  primaryEmail: string;
  phone?: string | null | undefined;
  notes?: string | null | undefined;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ClientInteractionV1 {
  id: string;
  clientId: string;
  type: ClientInteractionType;
  summary: string;
  followUpDate?: string | null | undefined;
  recordedAt: string;
}

export interface ClientProjectReportV1 {
  clientId: string;
  clientName: string;
  company: string;
  stage: ClientLifecycleStage;
  generatedAt: string;
  summaryMarkdown: string;
  interactionCount: number;
  recentInteractions: ClientInteractionV1[];
}

export interface ClientLookupInput {
  query?: string | undefined;
  stage?: ClientLifecycleStage | undefined;
  tag?: string | undefined;
  limit?: number | undefined;
}

export interface ClientLookupResult {
  clients: ClientRecordV1[];
  totalCount: number;
}

export interface ClientInteractionLogInput {
  clientId: string;
  type: ClientInteractionType;
  summary: string;
  followUpDate?: string | undefined;
}

export interface ClientInteractionLogResult {
  interaction: ClientInteractionV1;
  client: ClientRecordV1;
}

export interface ClientGenerateReportInput {
  clientId: string;
  includeInteractions?: boolean | undefined;
}

export interface ClientGenerateReportResult {
  report: ClientProjectReportV1;
}

export interface ClientUpdateInput {
  clientId: string;
  name?: string | undefined;
  company?: string | undefined;
  stage?: ClientLifecycleStage | undefined;
  primaryEmail?: string | undefined;
  phone?: string | undefined;
  notes?: string | undefined;
  tags?: string[] | undefined;
}

export interface ClientUpdateResult {
  client: ClientRecordV1;
  previousStage?: ClientLifecycleStage | undefined;
}
