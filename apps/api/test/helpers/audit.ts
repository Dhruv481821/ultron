import type { DatabaseSync } from 'node:sqlite';
import { AUDIT_APPEND_ONLY_TRIGGERS } from '../../src/database.js';

/**
 * Remove the append-only triggers (ADR-022) so a test can simulate someone
 * with direct write access to the database file tampering with audit rows.
 * Application code can never do this; that is the point of the triggers.
 */
export function removeAppendOnlyTriggers(database: DatabaseSync): void {
  for (const name of AUDIT_APPEND_ONLY_TRIGGERS) {
    database.exec(`DROP TRIGGER IF EXISTS ${name}`);
  }
}
