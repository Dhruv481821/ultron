import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteAuditService } from '../tools/audit-sqlite.js';
import { loadOrCreateAuditKey, type AuditKeyMaterial } from './audit-key.js';

export interface AuditVerificationResult {
  valid: boolean;
  dbExists: boolean;
  keyLoaded: boolean;
  toolEventsCount: number;
  toolEventsValid: boolean;
  toolEventsReason: string | null;
  headToolHash: string | null;
  approvalEventsCount: number;
  approvalEventsValid: boolean;
  approvalEventsReason: string | null;
  headApprovalHash: string | null;
}

/**
 * Offline cryptographic audit verifier (ADR-007, ADR-022, ADR-023).
 *
 * Inspects SQLite database file directly on disk, verifies HMAC-SHA256
 * chain links for tool execution audit events and owner approval audit events.
 */
export function verifyAuditChains(
  dbPath: string,
  keyPath?: string,
  options: { silent?: boolean } = {}
): AuditVerificationResult {
  const log = (msg: string) => {
    if (!options.silent) {
      console.log(msg);
    }
  };
  const warn = (msg: string) => {
    if (!options.silent) {
      console.warn(msg);
    }
  };
  const error = (msg: string) => {
    if (!options.silent) {
      console.error(msg);
    }
  };

  log('='.repeat(72));
  log('  ULTRON Cryptographic Audit Integrity Verifier (Offline Standalone)');
  log('='.repeat(72));
  log(`Database:  ${dbPath}`);
  log(`Key file:  ${keyPath || '(none)'}`);
  log(`Timestamp: ${new Date().toISOString()}`);
  log('-'.repeat(72));

  if (!existsSync(dbPath)) {
    error(`\x1b[31m[ERROR]\x1b[0m SQLite database not found at: ${dbPath}`);
    return {
      valid: false,
      dbExists: false,
      keyLoaded: false,
      toolEventsCount: 0,
      toolEventsValid: false,
      toolEventsReason: 'Database file does not exist',
      headToolHash: null,
      approvalEventsCount: 0,
      approvalEventsValid: false,
      approvalEventsReason: 'Database file does not exist',
      headApprovalHash: null
    };
  }

  let auditKey: AuditKeyMaterial | undefined = undefined;
  let keyLoaded = false;
  if (keyPath && existsSync(keyPath)) {
    try {
      auditKey = loadOrCreateAuditKey(keyPath, { allowCreate: false });
      keyLoaded = true;
      log('\x1b[32m[OK]\x1b[0m Loaded authenticating HMAC-SHA256 audit key.');
    } catch (err) {
      warn(
        `\x1b[33m[WARN]\x1b[0m Unable to read audit key file: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else if (keyPath) {
    warn(
      '\x1b[33m[WARN]\x1b[0m Audit key file not found. Verifying internal hash-chain links without key seal.'
    );
  }

  const database = new DatabaseSync(dbPath, { readOnly: true });

  try {
    const tableCheck = database
      .prepare(
        "SELECT count(*) as count FROM sqlite_master WHERE type='table' AND name='tool_audit_events'"
      )
      .get() as { count: number };

    if (!tableCheck || tableCheck.count === 0) {
      error(
        `\x1b[31m[ERROR]\x1b[0m SQLite database at '${dbPath}' has no audit tables (database uninitialized).`
      );
      return {
        valid: false,
        dbExists: true,
        keyLoaded,
        toolEventsCount: 0,
        toolEventsValid: false,
        toolEventsReason: 'Audit tables do not exist in database',
        headToolHash: null,
        approvalEventsCount: 0,
        approvalEventsValid: false,
        approvalEventsReason: 'Audit tables do not exist in database',
        headApprovalHash: null
      };
    }

    const auditService = createSqliteAuditService(database, { auditKey });

    // 1. Verify Tool Execution Audit Chain
    log('\n--> Verifying Tool Execution Audit Chain (tool_audit_events)...');
    const toolEvents = auditService.events();
    const toolResult = auditService.verifyEvents();
    const headToolHash =
      toolEvents.length > 0 ? (toolEvents[toolEvents.length - 1]?.eventHash ?? null) : null;

    log(`    Total Events Recorded: ${toolEvents.length}`);
    if (headToolHash) {
      log(`    Head Event Hash:       ${headToolHash}`);
    }

    if (toolResult.valid) {
      log('    Status: \x1b[32m[VALID]\x1b[0m Hash-chain integrity verified with zero tampering.');
    } else {
      log(
        `    Status: \x1b[31m[TAMPERED]\x1b[0m Corruption detected: ${toolResult.reason || 'Unknown error'}`
      );
    }

    // 2. Verify Owner Approval Audit Chain
    log('\n--> Verifying Owner Decision Audit Chain (approval_audit_events)...');
    const approvalEvents = auditService.approvalEvents();
    const approvalResult = auditService.verifyApprovalEvents();
    const headApprovalHash =
      approvalEvents.length > 0
        ? (approvalEvents[approvalEvents.length - 1]?.eventHash ?? null)
        : null;

    log(`    Total Events Recorded: ${approvalEvents.length}`);
    if (headApprovalHash) {
      log(`    Head Event Hash:       ${headApprovalHash}`);
    }

    if (approvalResult.valid) {
      log('    Status: \x1b[32m[VALID]\x1b[0m Approval history verified with zero tampering.');
    } else {
      log(
        `    Status: \x1b[31m[TAMPERED]\x1b[0m Corruption detected: ${approvalResult.reason || 'Unknown error'}`
      );
    }

    const allValid = toolResult.valid && approvalResult.valid;
    log('\n' + '='.repeat(72));
    if (allValid) {
      log(
        '  \x1b[32m[AUDIT SUCCESS]\x1b[0m All cryptographic audit chains are tamper-evident and valid.'
      );
    } else {
      log(
        '  \x1b[31m[AUDIT FAILURE]\x1b[0m One or more audit chains failed cryptographic verification.'
      );
    }
    log('='.repeat(72));

    return {
      valid: allValid,
      dbExists: true,
      keyLoaded,
      toolEventsCount: toolEvents.length,
      toolEventsValid: toolResult.valid,
      toolEventsReason: toolResult.reason,
      headToolHash,
      approvalEventsCount: approvalEvents.length,
      approvalEventsValid: approvalResult.valid,
      approvalEventsReason: approvalResult.reason,
      headApprovalHash
    };
  } finally {
    database.close();
  }
}
