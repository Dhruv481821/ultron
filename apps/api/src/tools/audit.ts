import { createHash, randomUUID } from 'node:crypto';
import type {
  ApprovalAuditEvent,
  AuditActor,
  ApprovalState,
  AuditChainVerificationResult,
  AuditPayloadVersion,
  ExecutionState,
  PolicyDecision,
  RiskClassification,
  ToolAuditEvent
} from '@ultron/contracts';
import { AUDIT_ACTORS, AUDIT_CHAIN_GENESIS_HASH } from '@ultron/contracts';
import { isHostOpaque } from '../browser/url-policy.js';

export const AUDIT_ORIGIN_PATTERN = /^(https?):\/\/([a-z0-9.-]+):(\d{1,5})$/;
export const DETAIL_CODE_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * Validate that an origin matches the strict grammar of ADR-029 D6/D11:
 * `scheme://host:port` where scheme/port is strictly (`http`, 80) or (`https`, 443).
 * Host must be lowercase ASCII (punycode), <= 255 chars, with no path, query,
 * fragment, userinfo, whitespace, or control characters.
 */
export function isValidAuditOrigin(origin: string): boolean {
  if (typeof origin !== 'string' || origin.length === 0 || origin.length > 270) {
    return false;
  }
  const match = AUDIT_ORIGIN_PATTERN.exec(origin);
  if (!match) {
    return false;
  }
  const scheme = match[1];
  const host = match[2];
  const portStr = match[3];

  if (!scheme || !host || !portStr) {
    return false;
  }

  const port = Number(portStr);

  if (scheme === 'http' && port !== 80) {
    return false;
  }
  if (scheme === 'https' && port !== 443) {
    return false;
  }
  if (host.length === 0 || host.length > 255) {
    return false;
  }
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
    return false;
  }
  const labels = host.split('.');
  for (const label of labels) {
    if (label.length === 0 || label.startsWith('-') || label.endsWith('-')) {
      return false;
    }
    if (!/^[a-z0-9-]+$/.test(label)) {
      return false;
    }
  }
  return true;
}

/**
 * Derives the safe origin representation and withholding state for a canonical URL (OP-12).
 * Recomputed each time; never stores full URLs in audit.
 */
export function auditOriginFor(canonicalUrl: string): {
  origin: string | null;
  originWithheld: 0 | 1;
} {
  const url = new URL(canonicalUrl);
  if (isHostOpaque(url.hostname)) {
    return { origin: null, originWithheld: 1 };
  }
  const scheme = url.protocol.replace(':', '');
  const port = url.port ? url.port : scheme === 'https' ? '443' : '80';
  const origin = `${scheme}://${url.hostname.toLowerCase()}:${port}`;
  if (!isValidAuditOrigin(origin)) {
    throw new Error('Audit origin failed validation: ' + origin);
  }
  return { origin, originWithheld: 0 };
}

/**
 * The audit service records security-relevant events at the tool boundary.
 *
 * SECURITY BOUNDARY: The store is append-only � no update or delete operation
 * is exposed. Audit records must never contain credentials, secrets, raw
 * authorization tokens, or unrestricted prompt content. Every proposed tool
 * action that reaches the policy boundary must produce an audit event
 * regardless of whether execution proceeds.
 *
 * TAMPER EVIDENCE (ADR-007): every event is linked into a SHA-256 hash chain
 * � each event's payloadHash covers its own content, and its eventHash
 * covers previousEventHash + payloadHash. verifyEvents()/verifyApprovalEvents()
 * walk the chain and detect a modified, removed, reordered, or inserted
 * event. This is tamper-evidence, not tamper-proofing: it does not protect
 * against an owner with full machine control, and this store is in-memory
 * only for this milestone (per ADR-008) � persistence is deferred.
 *
 * ToolAuditEvent (execution outcomes) and ApprovalAuditEvent (owner approval
 * decisions) are kept in two independent chains, each internally
 * tamper-evident, because they describe different kinds of facts and forcing
 * them into one shape would misrepresent one or the other.
 */
/**
 * Trusted metadata for a version 3 event (ADR-022). Always produced by
 * withTrustedMetadata() from application constants - never from a model
 * proposal, tool arguments or an API request.
 */
export interface AuditMetadata {
  actor: AuditActor;
  target: string;
  policyVersion: string;
}

/** Shape of a version 3 target: `tool:<toolId>` or the invalid-id placeholder. */
export const AUDIT_TARGET_PATTERN = /^tool:(?:[A-Za-z0-9._:-]{1,128}|<invalid>)$/;

/** Shape of a policy version string such as POLICY_VERSION. */
export const AUDIT_POLICY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * The target recorded for an event about a tool: `tool:<toolId>`. A tool id
 * that is not a plain identifier (it may have come from a model proposal for
 * a tool that does not exist) is replaced by a fixed placeholder, so
 * attacker-chosen text can never become part of the metadata.
 */
export function toolTarget(toolId: string): string {
  return /^[A-Za-z0-9._:-]{1,128}$/.test(toolId) ? `tool:${toolId}` : 'tool:<invalid>';
}

/*
 * Metadata objects the stores will accept are issued only by issueMetadata(),
 * which is private to this module and only reachable through
 * withTrustedMetadata() and the intent-closing path. A store rejects any
 * metadata object that is not in this registry, so code that merely holds a
 * raw AuditService cannot fabricate an actor, target or policy version
 * (ADR-023). Objects are frozen, so they cannot be altered after issue.
 */
const issuedMetadata = new WeakSet<object>();

function issueMetadata(actor: AuditActor, target: string, policyVersion: string): AuditMetadata {
  if (
    !AUDIT_ACTORS.includes(actor) ||
    !AUDIT_TARGET_PATTERN.test(target) ||
    !AUDIT_POLICY_VERSION_PATTERN.test(policyVersion)
  ) {
    throw new Error('Audit metadata is not acceptable.');
  }

  const metadata: AuditMetadata = Object.freeze({ actor, target, policyVersion });

  issuedMetadata.add(metadata);

  return metadata;
}

function assertAuditMetadata(metadata: AuditMetadata): void {
  if (!issuedMetadata.has(metadata)) {
    throw new Error('Audit metadata is not acceptable.');
  }
}

export interface AuditService {
  /**
   * Append a new audit event for a tool invocation.
   *
   * The returned event contains a generated eventId, timestampUtc, and its
   * hash-chain fields. The caller supplies safe, sanitised metadata; secrets
   * must never be passed.
   */
  record(entry: {
    invocationId: string;
    toolId: string;
    riskClassification: RiskClassification;
    policyDecision: PolicyDecision;
    approvalState: ApprovalState;
    executionState: ExecutionState;
    resultClassification: ToolAuditEvent['resultClassification'];
    correlationId: string;
    /**
     * Fingerprint of the invocation's canonical arguments. When present the
     * event is written as payload version 2 and the fingerprint is covered
     * by the hash (ADR-019); when absent it is a version 1 event.
     */
    argumentsFingerprint?: string | undefined;
    /** When present the event is written as payload version 3 (ADR-022). */
    metadata?: AuditMetadata | undefined;
    /** Safe origin (scheme://host:port) for Phase 5 (ADR-029). Triggers payload version 4. */
    origin?: string | null | undefined;
    /** 1 if origin was withheld per OP-12 heuristic / R1-R4, 0 otherwise. Triggers payload version 4. */
    originWithheld?: 0 | 1 | undefined;
    /** Machine-readable closed-set detail code (ADR-029). Triggers payload version 4. */
    detailCode?: string | undefined;
  }): ToolAuditEvent;

  /**
   * Append the pre-execution intent event for an invocation that has passed
   * every authorization check and is about to be executed (ADR-020).
   *
   * Always at least a version 2 event (version 3 with trusted metadata, ADR-022): the fingerprint is mandatory, because an intent
   * that cannot say WHAT was about to run proves nothing. It is an ordinary
   * event in the tool chain (executionState 'intended'); the outcome event
   * that follows carries the same correlationId and fingerprint. Throws if
   * the event cannot be persisted, and callers must then not execute.
   */
  recordIntent(entry: {
    invocationId: string;
    toolId: string;
    riskClassification: RiskClassification;
    policyDecision: PolicyDecision;
    approvalState: ApprovalState;
    correlationId: string;
    argumentsFingerprint: string;
    metadata?: AuditMetadata | undefined;
  }): ToolAuditEvent;

  /**
   * Close an unresolved intent after a crash or restart (ADR-021): append an
   * `interrupted` outcome carrying the intent's correlation id, invocation,
   * tool and fingerprint. The outcome of the execution is unknown - it may
   * or may not have run - and the event says exactly that.
   */
  recordInterruption(intent: ToolAuditEvent): ToolAuditEvent;

  /**
   * Return all recorded audit events in insertion order.
   *
   * The returned array is a snapshot; mutations to it do not affect the
   * store. The events themselves are frozen � a mutation attempt on a
   * returned event's fields is rejected (throws in strict mode), and even if
   * it were not, verifyEvents() would detect the resulting payloadHash
   * mismatch.
   */
  events(): ReadonlyArray<ToolAuditEvent>;

  /**
   * Walk the execution audit chain and verify its integrity.
   * See AuditChainVerificationResult for the shape of the result.
   */
  verifyEvents(): AuditChainVerificationResult;

  /**
   * Append a new audit event for an owner's approval decision (grant or
   * revoke) on one exact invocation.
   *
   * Kept in a separate chain from execution ToolAuditEvents � see
   * ApprovalAuditEvent for why the two are not merged.
   */
  recordApproval(entry: {
    invocationId: string;
    toolId: string;
    decision: 'granted' | 'revoked' | 'rejected';
    /** As for record(): present means payload version 2. */
    argumentsFingerprint?: string | undefined;
    metadata?: AuditMetadata | undefined;
    origin?: string | null | undefined;
    originWithheld?: 0 | 1 | undefined;
    detailCode?: string | undefined;
  }): ApprovalAuditEvent;

  /**
   * Return all recorded approval-decision audit events in insertion order.
   *
   * The returned array is a snapshot; mutations to it do not affect the
   * store. The events themselves are frozen, for the same reason as events().
   */
  approvalEvents(): ReadonlyArray<ApprovalAuditEvent>;

  /**
   * Walk the approval-decision audit chain and verify its integrity.
   */
  verifyApprovalEvents(): AuditChainVerificationResult;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function hashToolEventPayload(fields: {
  eventId: string;
  timestampUtc: string;
  invocationId: string;
  toolId: string;
  riskClassification: RiskClassification;
  policyDecision: PolicyDecision;
  approvalState: ApprovalState;
  executionState: ExecutionState;
  resultClassification: ToolAuditEvent['resultClassification'];
  correlationId: string;
  payloadVersion?: AuditPayloadVersion | undefined;
  argumentsFingerprint?: string | undefined;
  actor?: AuditActor | undefined;
  target?: string | undefined;
  policyVersion?: string | undefined;
  origin?: string | null | undefined;
  originWithheld?: 0 | 1 | undefined;
  detailCode?: string | undefined;
}): string {
  /*
   * Version 1 is the original layout and MUST NOT change: events already
   * written are verified with it. Version 2 prefixes a version tag and
   * appends the arguments fingerprint, so a v2 payload can never hash equal
   * to a v1 payload; relabelling a v2 event as v1 (a downgrade) is therefore
   * detected as a hash mismatch rather than silently accepted.
   */
  const base = [
    fields.eventId,
    fields.timestampUtc,
    fields.invocationId,
    fields.toolId,
    fields.riskClassification,
    fields.policyDecision,
    fields.approvalState,
    fields.executionState,
    fields.resultClassification,
    fields.correlationId
  ];

  if (fields.payloadVersion === 4) {
    return hashVersion4(base, fields);
  }

  if (fields.payloadVersion === 3) {
    return hashVersion3(base, fields);
  }

  if (fields.payloadVersion === 2) {
    return sha256(['v2', ...base, fields.argumentsFingerprint ?? ''].join('|'));
  }

  return sha256(base.join('|'));
}

/**
 * Version 3 (ADR-022): the v1 fields, the fingerprint, then actor, target and
 * policy version, JSON-encoded so no field value can shift into another.
 * The `v3|` prefix keeps it disjoint from the v1 and v2 layouts.
 */
function hashVersion3(
  base: ReadonlyArray<string>,
  fields: {
    argumentsFingerprint?: string | undefined;
    actor?: AuditActor | undefined;
    target?: string | undefined;
    policyVersion?: string | undefined;
  }
): string {
  return sha256(
    `v3|${JSON.stringify([
      ...base,
      fields.argumentsFingerprint ?? '',
      fields.actor ?? '',
      fields.target ?? '',
      fields.policyVersion ?? ''
    ])}`
  );
}

/**
 * Version 4 (ADR-029): the v3 fields plus origin, originWithheld and detailCode,
 * JSON-encoded with a `v4|` prefix so no field value can shift into another.
 */
function hashVersion4(
  base: ReadonlyArray<string>,
  fields: {
    argumentsFingerprint?: string | undefined;
    actor?: AuditActor | undefined;
    target?: string | undefined;
    policyVersion?: string | undefined;
    origin?: string | null | undefined;
    originWithheld?: 0 | 1 | undefined;
    detailCode?: string | undefined;
  }
): string {
  return sha256(
    `v4|${JSON.stringify([
      ...base,
      fields.argumentsFingerprint ?? '',
      fields.actor ?? '',
      fields.target ?? '',
      fields.policyVersion ?? '',
      fields.origin ?? '',
      fields.originWithheld ?? 0,
      fields.detailCode ?? ''
    ])}`
  );
}

export function hashApprovalEventPayload(fields: {
  eventId: string;
  timestampUtc: string;
  invocationId: string;
  toolId: string;
  decision: 'granted' | 'revoked' | 'rejected';
  payloadVersion?: AuditPayloadVersion | undefined;
  argumentsFingerprint?: string | undefined;
  actor?: AuditActor | undefined;
  target?: string | undefined;
  policyVersion?: string | undefined;
  origin?: string | null | undefined;
  originWithheld?: 0 | 1 | undefined;
  detailCode?: string | undefined;
}): string {
  const base = [
    fields.eventId,
    fields.timestampUtc,
    fields.invocationId,
    fields.toolId,
    fields.decision
  ];

  if (fields.payloadVersion === 4) {
    return hashVersion4(base, fields);
  }

  if (fields.payloadVersion === 3) {
    return hashVersion3(base, fields);
  }

  if (fields.payloadVersion === 2) {
    return sha256(['v2', ...base, fields.argumentsFingerprint ?? ''].join('|'));
  }

  return sha256(base.join('|'));
}

/** The version-dependent fields of a new event. */
export type VersionFields =
  | { payloadVersion: 1 }
  | { payloadVersion: 2; argumentsFingerprint: string }
  | {
      payloadVersion: 3;
      argumentsFingerprint?: string;
      actor: AuditActor;
      target: string;
      policyVersion: string;
    }
  | {
      payloadVersion: 4;
      argumentsFingerprint?: string;
      actor: AuditActor;
      target: string;
      policyVersion: string;
      origin?: string | null;
      originWithheld?: 0 | 1;
      detailCode?: string;
    };

/**
 * The version fields for a new event: version 4 when safe origin/detailCode or browser_supervisor
 * is supplied (ADR-029), version 3 when trusted metadata is supplied (ADR-022), version 2 with
 * the fingerprint when only a fingerprint is, otherwise a plain version 1 event. Shared by both stores.
 */
export function versionFields(
  argumentsFingerprint: string | undefined,
  metadata?: AuditMetadata | undefined,
  extra?:
    | {
        origin?: string | null | undefined;
        originWithheld?: 0 | 1 | undefined;
        detailCode?: string | undefined;
      }
    | undefined
): VersionFields {
  if (
    metadata !== undefined &&
    (metadata.actor === 'browser_supervisor' ||
      extra?.origin !== undefined ||
      extra?.originWithheld !== undefined ||
      extra?.detailCode !== undefined)
  ) {
    assertAuditMetadata(metadata);

    return {
      payloadVersion: 4,
      ...(argumentsFingerprint === undefined ? {} : { argumentsFingerprint }),
      actor: metadata.actor,
      target: metadata.target,
      policyVersion: metadata.policyVersion,
      origin: extra?.origin ?? null,
      originWithheld: extra?.originWithheld ?? 0,
      ...(extra?.detailCode === undefined ? {} : { detailCode: extra.detailCode })
    };
  }

  if (metadata !== undefined) {
    assertAuditMetadata(metadata);

    return {
      payloadVersion: 3,
      ...(argumentsFingerprint === undefined ? {} : { argumentsFingerprint }),
      actor: metadata.actor,
      target: metadata.target,
      policyVersion: metadata.policyVersion
    };
  }

  return argumentsFingerprint === undefined
    ? { payloadVersion: 1 }
    : { payloadVersion: 2, argumentsFingerprint };
}

/** The fingerprint to persist for an event, or null when it has none. */
export function fingerprintOf(version: VersionFields): string | null {
  return version.payloadVersion === 1 ? null : (version.argumentsFingerprint ?? null);
}

/**
 * Wrap a store so every event it records carries trusted version 3 metadata.
 *
 * The actor and policy version are fixed by the code that creates the
 * wrapper, and the target is derived from the tool id, so none of them can be
 * influenced by a model proposal, tool arguments or a request. Any metadata a
 * caller passes in is overwritten. recordInterruption() is passed through:
 * it copies the metadata of the intent it closes.
 */
export function withTrustedMetadata(
  base: AuditService,
  source: { actor: AuditActor; policyVersion: string }
): AuditService {
  const stamp = (toolId: string): { metadata: AuditMetadata } => ({
    metadata: issueMetadata(source.actor, toolTarget(toolId), source.policyVersion)
  });

  return {
    ...base,
    record: (entry) => base.record({ ...entry, ...stamp(entry.toolId) }),
    recordIntent: (entry) => base.recordIntent({ ...entry, ...stamp(entry.toolId) }),
    recordApproval: (entry) => base.recordApproval({ ...entry, ...stamp(entry.toolId) })
  };
}

/**
 * Add recordIntent() to a store that implements record(). Both audit stores
 * use this, so an intent is always a plain tool-chain event with fixed states
 * and cannot diverge between the in-memory and SQLite implementations.
 */
export function withIntentRecording(
  base: Omit<AuditService, 'recordIntent' | 'recordInterruption'>
): AuditService {
  return {
    ...base,
    recordIntent: (entry) =>
      base.record({
        ...entry,
        executionState: 'intended',
        resultClassification: 'pending_execution'
      }),
    recordInterruption: (intent) =>
      base.record({
        invocationId: intent.invocationId,
        toolId: intent.toolId,
        riskClassification: intent.riskClassification,
        policyDecision: intent.policyDecision,
        approvalState: intent.approvalState,
        executionState: 'interrupted',
        resultClassification: 'interrupted',
        correlationId: intent.correlationId,
        argumentsFingerprint: intent.argumentsFingerprint,
        // An interruption closes the intent it copies. Metadata is carried
        // over (with the reconciler as actor) only when the intent had it.
        ...(intent.payloadVersion === 3 &&
        intent.target !== undefined &&
        intent.policyVersion !== undefined
          ? {
              // Re-validated: the intent was read back from storage.
              metadata: issueMetadata('startup_reconciliation', intent.target, intent.policyVersion)
            }
          : {})
      })
  };
}

export interface IntentPairingReport {
  /** Intents with no outcome after them: executed, crashed or still in flight. Outcome unknown. */
  unresolvedIntents: ToolAuditEvent[];
  /** Execution outcomes (succeeded/failed/timed_out) with no preceding matching intent. */
  outcomesWithoutIntent: ToolAuditEvent[];
  /** Outcomes whose invocation, tool or arguments fingerprint differ from their intent. */
  mismatchedOutcomes: ToolAuditEvent[];
  /** More than one intent for the same correlationId. */
  duplicateIntents: ToolAuditEvent[];
  /** Outcomes recorded before the first intent ever written (history from before ADR-020). */
  legacyOutcomesExempted: number;
}

const EXECUTION_OUTCOME_STATES: ReadonlySet<string> = new Set([
  'succeeded',
  'failed',
  'timed_out',
  'interrupted'
]);

/**
 * Check the invariant "no execution outcome without a preceding intent"
 * over a sequence of tool events (ADR-020). Independent of hash verification:
 * verifyEvents() proves the log was not edited, this proves it is coherent.
 *
 * A 'cancelled' event is not treated as an execution outcome here, because a
 * request cancelled before the tool started is recorded without an intent.
 * Outcomes that precede the first intent in the chain predate intent
 * recording and are counted but not flagged.
 */
export function checkIntentPairing(events: ReadonlyArray<ToolAuditEvent>): IntentPairingReport {
  const report: IntentPairingReport = {
    unresolvedIntents: [],
    outcomesWithoutIntent: [],
    mismatchedOutcomes: [],
    duplicateIntents: [],
    legacyOutcomesExempted: 0
  };
  const firstIntentIndex = events.findIndex((event) => event.executionState === 'intended');
  const intents = new Map<string, ToolAuditEvent>();
  const resolved = new Set<string>();

  events.forEach((event, index) => {
    if (event.executionState === 'intended') {
      if (intents.has(event.correlationId)) {
        report.duplicateIntents.push(event);
      } else {
        intents.set(event.correlationId, event);
      }

      return;
    }

    // A cancellation closes an intent if there is one. Without one it is
    // legitimate (cancelled before the tool started), so it is not an outcome
    // that requires an intent.
    if (event.executionState === 'cancelled') {
      if (intents.has(event.correlationId)) {
        resolved.add(event.correlationId);
      }

      return;
    }

    if (!EXECUTION_OUTCOME_STATES.has(event.executionState)) {
      return;
    }

    if (firstIntentIndex === -1 || index < firstIntentIndex) {
      report.legacyOutcomesExempted += 1;

      return;
    }

    const intent = intents.get(event.correlationId);

    if (intent === undefined) {
      report.outcomesWithoutIntent.push(event);

      return;
    }

    resolved.add(event.correlationId);

    if (
      intent.invocationId !== event.invocationId ||
      intent.toolId !== event.toolId ||
      intent.argumentsFingerprint !== event.argumentsFingerprint
    ) {
      report.mismatchedOutcomes.push(event);
    }
  });

  for (const [correlationId, intent] of intents) {
    if (!resolved.has(correlationId)) {
      report.unresolvedIntents.push(intent);
    }
  }

  return report;
}

/**
 * Startup reconciliation (ADR-021). Any intent still unresolved when the
 * process starts belongs to a run that never recorded an outcome, so it is
 * closed with an `interrupted` event. Idempotent: a second call finds nothing
 * unresolved. Assumes a single running API process, like the pending
 * invocation recovery it accompanies.
 *
 * Does not retry anything and does not decide whether the tool ran.
 * Returns the number of intents closed.
 */
export function reconcileUnresolvedIntents(audit: AuditService): number {
  const { unresolvedIntents } = checkIntentPairing(audit.events());

  for (const intent of unresolvedIntents) {
    audit.recordInterruption(intent);
  }

  return unresolvedIntents.length;
}

export function computeEventHash(previousEventHash: string, payloadHash: string): string {
  return sha256(`${previousEventHash}|${payloadHash}`);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_TEXT_FIELD_LENGTH = 1024;
const MAX_FINGERPRINT_LENGTH = 128;

const RISK_VALUES = ['GREEN', 'YELLOW', 'RED', 'BLOCKED'];
const POLICY_DECISION_VALUES = ['ALLOW', 'REQUIRE_APPROVAL', 'BLOCK'];
const APPROVAL_STATE_VALUES = ['not_required', 'pending', 'approved', 'denied'];
const EXECUTION_STATE_VALUES = [
  'not_executed',
  'intended',
  'interrupted',
  'succeeded',
  'failed',
  'blocked',
  'timed_out',
  'cancelled'
];
const RESULT_CLASSIFICATION_VALUES = [
  'success',
  'failure',
  'blocked',
  'pending_approval',
  'pending_execution',
  'interrupted',
  'timeout',
  'cancelled'
];
const APPROVAL_DECISION_VALUES = ['granted', 'revoked', 'rejected'];

const isText = (value: unknown): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT_FIELD_LENGTH;

const isOneOf = (values: ReadonlyArray<string>, value: unknown): boolean =>
  typeof value === 'string' && values.includes(value);

/**
 * Name of the first field of an event whose value is impossible for a genuine
 * event (wrong type, format, enum or metadata), or undefined. Values are
 * never echoed, only field names. Checked before any hashing so a malformed
 * row produces a structured failure instead of an exception or a misleading
 * hash comparison (ADR-023).
 */
function findMalformedCommonField(event: Record<string, unknown>): string | undefined {
  const eventId = event['eventId'];

  if (typeof eventId !== 'string' || !UUID_PATTERN.test(eventId)) {
    return 'eventId';
  }

  const timestamp = event['timestampUtc'];

  if (
    typeof timestamp !== 'string' ||
    !TIMESTAMP_PATTERN.test(timestamp) ||
    Number.isNaN(Date.parse(timestamp))
  ) {
    return 'timestampUtc';
  }

  for (const field of ['invocationId', 'toolId']) {
    if (!isText(event[field])) {
      return field;
    }
  }

  for (const field of ['payloadHash', 'previousEventHash', 'eventHash']) {
    const value = event[field];

    if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
      return field;
    }
  }

  const version = event['payloadVersion'];

  if (version !== undefined && version !== 1 && version !== 2 && version !== 3 && version !== 4) {
    return 'payloadVersion';
  }

  const fingerprint = event['argumentsFingerprint'];

  if (
    fingerprint !== undefined &&
    (typeof fingerprint !== 'string' ||
      fingerprint.length === 0 ||
      fingerprint.length > MAX_FINGERPRINT_LENGTH)
  ) {
    return 'argumentsFingerprint';
  }

  const effectiveVersion = version ?? 1;

  // Version 1 does not hash the fingerprint, so a value there is unauthenticated.
  if (effectiveVersion === 1 && fingerprint !== undefined) {
    return 'argumentsFingerprint';
  }

  if (effectiveVersion === 3 || effectiveVersion === 4) {
    const target = event['target'];
    const policyVersion = event['policyVersion'];

    if (!isOneOf(AUDIT_ACTORS, event['actor'])) {
      return 'actor';
    }

    if (typeof target !== 'string' || !AUDIT_TARGET_PATTERN.test(target)) {
      return 'target';
    }

    if (typeof policyVersion !== 'string' || !AUDIT_POLICY_VERSION_PATTERN.test(policyVersion)) {
      return 'policyVersion';
    }

    if (effectiveVersion === 4) {
      const originWithheld = event['originWithheld'];
      if (originWithheld !== undefined && originWithheld !== 0 && originWithheld !== 1) {
        return 'originWithheld';
      }

      const origin = event['origin'];
      if (originWithheld === 1 && origin !== null && origin !== undefined) {
        return 'origin';
      }
      if (origin !== undefined && origin !== null) {
        if (typeof origin !== 'string' || !isValidAuditOrigin(origin)) {
          return 'origin';
        }
      }

      const detailCode = event['detailCode'];
      if (detailCode !== undefined && detailCode !== null) {
        if (typeof detailCode !== 'string' || !DETAIL_CODE_PATTERN.test(detailCode)) {
          return 'detailCode';
        }
      }
    } else {
      if (
        event['origin'] !== undefined ||
        event['originWithheld'] !== undefined ||
        event['detailCode'] !== undefined
      ) {
        return 'origin';
      }
    }
  } else if (
    event['actor'] !== undefined ||
    event['target'] !== undefined ||
    event['policyVersion'] !== undefined ||
    event['origin'] !== undefined ||
    event['originWithheld'] !== undefined ||
    event['detailCode'] !== undefined
  ) {
    // Metadata outside a version 3 or 4 event is not covered by the hash.
    return 'metadata';
  }

  return undefined;
}

/** See findMalformedCommonField(). Exported for the SQLite store and tests. */
export function findMalformedToolEvent(event: ToolAuditEvent): string | undefined {
  const record = event as unknown as Record<string, unknown>;
  const common = findMalformedCommonField(record);

  if (common !== undefined) {
    return common;
  }

  if (!isText(record['correlationId'])) {
    return 'correlationId';
  }

  const enumerated: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ['riskClassification', RISK_VALUES],
    ['policyDecision', POLICY_DECISION_VALUES],
    ['approvalState', APPROVAL_STATE_VALUES],
    ['executionState', EXECUTION_STATE_VALUES],
    ['resultClassification', RESULT_CLASSIFICATION_VALUES]
  ];

  return enumerated.find(([field, values]) => !isOneOf(values, record[field]))?.[0];
}

/** See findMalformedCommonField(). */
export function findMalformedApprovalEvent(event: ApprovalAuditEvent): string | undefined {
  const record = event as unknown as Record<string, unknown>;

  return (
    findMalformedCommonField(record) ??
    (isOneOf(APPROVAL_DECISION_VALUES, record['decision']) ? undefined : 'decision')
  );
}

/**
 * Walk a hash chain and verify every link. Generic over the event shape so
 * the same logic serves both the ToolAuditEvent chain and the
 * ApprovalAuditEvent chain.
 *
 * Never throws: any unexpected failure is reported as an invalid result
 * (fail closed). Checks, per event and in this order: well-formed values,
 * link to the preceding event, payload hash, event hash, unique event id.
 */
function verifyChain<
  T extends {
    eventId: string;
    payloadHash: string;
    previousEventHash: string;
    eventHash: string;
    payloadVersion?: AuditPayloadVersion | undefined;
  }
>(
  events: ReadonlyArray<T>,
  recomputePayloadHash: (event: T) => string,
  findMalformed: (event: T) => string | undefined
): AuditChainVerificationResult {
  try {
    let expectedPreviousHash = AUDIT_CHAIN_GENESIS_HASH;
    const seenEventIds = new Set<string>();

    for (let index = 0; index < events.length; index++) {
      const event = events[index];

      if (event === undefined) {
        continue;
      }

      const malformedField = findMalformed(event);

      if (malformedField !== undefined) {
        return {
          valid: false,
          brokenAtIndex: index,
          reason: `a stored event has an invalid value (${malformedField})`,
          category: 'malformed_row'
        };
      }

      if (event.previousEventHash !== expectedPreviousHash) {
        return {
          valid: false,
          brokenAtIndex: index,
          reason: 'previousEventHash does not match the preceding event in the chain',
          brokenAtPayloadVersion: event.payloadVersion ?? 1,
          category: 'chain_broken'
        };
      }

      const recomputedPayloadHash = recomputePayloadHash(event);

      if (recomputedPayloadHash !== event.payloadHash) {
        return {
          valid: false,
          brokenAtIndex: index,
          reason: 'payloadHash does not match the event content \u2014 content was modified',
          brokenAtPayloadVersion: event.payloadVersion ?? 1,
          category: 'chain_broken'
        };
      }

      const recomputedEventHash = computeEventHash(event.previousEventHash, event.payloadHash);

      if (recomputedEventHash !== event.eventHash) {
        return {
          valid: false,
          brokenAtIndex: index,
          reason: 'eventHash does not match previousEventHash + payloadHash',
          brokenAtPayloadVersion: event.payloadVersion ?? 1,
          category: 'chain_broken'
        };
      }

      if (seenEventIds.has(event.eventId)) {
        return {
          valid: false,
          brokenAtIndex: index,
          reason: 'eventId appears more than once in the chain',
          brokenAtPayloadVersion: event.payloadVersion ?? 1,
          category: 'chain_broken'
        };
      }

      seenEventIds.add(event.eventId);
      expectedPreviousHash = event.eventHash;
    }

    return { valid: true, brokenAtIndex: null, reason: null };
  } catch {
    return {
      valid: false,
      brokenAtIndex: null,
      reason: 'the chain could not be verified',
      category: 'internal_error'
    };
  }
}

/**
 * Walk a ToolAuditEvent chain and verify its integrity. Exported as a
 * standalone function (not just via AuditService.verifyEvents()) so it can
 * be used to verify an arbitrary sequence � e.g. a persisted/exported log �
 * not only the live in-memory store, and so it is independently testable.
 */
export function verifyToolAuditChain(
  events: ReadonlyArray<ToolAuditEvent>
): AuditChainVerificationResult {
  return verifyChain(
    events,
    (event) =>
      hashToolEventPayload({
        eventId: event.eventId,
        timestampUtc: event.timestampUtc,
        invocationId: event.invocationId,
        toolId: event.toolId,
        riskClassification: event.riskClassification,
        policyDecision: event.policyDecision,
        approvalState: event.approvalState,
        executionState: event.executionState,
        resultClassification: event.resultClassification,
        correlationId: event.correlationId,
        payloadVersion: event.payloadVersion,
        argumentsFingerprint: event.argumentsFingerprint,
        actor: event.actor,
        target: event.target,
        policyVersion: event.policyVersion,
        origin: event.origin,
        originWithheld: event.originWithheld,
        detailCode: event.detailCode
      }),
    findMalformedToolEvent
  );
}

/**
 * Walk an ApprovalAuditEvent chain and verify its integrity. See
 * verifyToolAuditChain() for why this is exported standalone.
 */
export function verifyApprovalAuditChain(
  events: ReadonlyArray<ApprovalAuditEvent>
): AuditChainVerificationResult {
  return verifyChain(
    events,
    (event) =>
      hashApprovalEventPayload({
        eventId: event.eventId,
        timestampUtc: event.timestampUtc,
        invocationId: event.invocationId,
        toolId: event.toolId,
        decision: event.decision,
        payloadVersion: event.payloadVersion,
        argumentsFingerprint: event.argumentsFingerprint,
        actor: event.actor,
        target: event.target,
        policyVersion: event.policyVersion,
        origin: event.origin,
        originWithheld: event.originWithheld,
        detailCode: event.detailCode
      }),
    findMalformedApprovalEvent
  );
}

/**
 * Create an in-memory audit service.
 *
 * The internal stores are append-only: record()/recordApproval() push
 * events; no method removes or modifies existing entries. Each event is
 * frozen before being stored.
 */
export function createAuditService(): AuditService {
  const store: ToolAuditEvent[] = [];
  const approvalStore: ApprovalAuditEvent[] = [];

  let previousToolEventHash = AUDIT_CHAIN_GENESIS_HASH;
  let previousApprovalEventHash = AUDIT_CHAIN_GENESIS_HASH;

  return withIntentRecording({
    record(entry): ToolAuditEvent {
      const eventId = randomUUID();
      const timestampUtc = new Date().toISOString();

      const version = versionFields(entry.argumentsFingerprint, entry.metadata, {
        origin: entry.origin,
        originWithheld: entry.originWithheld,
        detailCode: entry.detailCode
      });

      const payloadHash = hashToolEventPayload({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        riskClassification: entry.riskClassification,
        policyDecision: entry.policyDecision,
        approvalState: entry.approvalState,
        executionState: entry.executionState,
        resultClassification: entry.resultClassification,
        correlationId: entry.correlationId,
        ...version
      });

      const previousEventHash = previousToolEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      const event: ToolAuditEvent = Object.freeze({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        riskClassification: entry.riskClassification,
        policyDecision: entry.policyDecision,
        approvalState: entry.approvalState,
        executionState: entry.executionState,
        resultClassification: entry.resultClassification,
        correlationId: entry.correlationId,
        ...version,
        payloadHash,
        previousEventHash,
        eventHash
      });

      store.push(event);
      previousToolEventHash = eventHash;
      return event;
    },

    events(): ReadonlyArray<ToolAuditEvent> {
      return [...store];
    },

    verifyEvents(): AuditChainVerificationResult {
      return verifyToolAuditChain(store);
    },

    recordApproval(entry): ApprovalAuditEvent {
      const eventId = randomUUID();
      const timestampUtc = new Date().toISOString();

      const version = versionFields(entry.argumentsFingerprint, entry.metadata, {
        origin: entry.origin,
        originWithheld: entry.originWithheld,
        detailCode: entry.detailCode
      });

      const payloadHash = hashApprovalEventPayload({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision,
        ...version
      });

      const previousEventHash = previousApprovalEventHash;
      const eventHash = computeEventHash(previousEventHash, payloadHash);

      const event: ApprovalAuditEvent = Object.freeze({
        eventId,
        timestampUtc,
        invocationId: entry.invocationId,
        toolId: entry.toolId,
        decision: entry.decision,
        ...version,
        payloadHash,
        previousEventHash,
        eventHash
      });

      approvalStore.push(event);
      previousApprovalEventHash = eventHash;
      return event;
    },

    approvalEvents(): ReadonlyArray<ApprovalAuditEvent> {
      return [...approvalStore];
    },

    verifyApprovalEvents(): AuditChainVerificationResult {
      return verifyApprovalAuditChain(approvalStore);
    }
  });
}
