/**
 * Standalone Offline Cryptographic Audit Verifier CLI (ADR-007, ADR-022, ADR-023)
 *
 * Verifies the tamper-evident HMAC-SHA256 audit log chains directly from an
 * on-disk SQLite database independently of the running ULTRON API server.
 *
 * Usage:
 *   npx tsx scripts/verify-audit.ts [--db <path>] [--key <path>]
 */

import { resolve } from 'node:path';
import { verifyAuditChains } from '../apps/api/src/security/audit-verifier.js';

export { verifyAuditChains };

interface CliArgs {
  dbPath: string;
  keyPath: string;
}

function parseArgs(): CliArgs {
  const args = process.argv.slice(2);
  let dbPath = process.env['ULTRON_DATABASE_PATH'] || './data/ultron.sqlite';
  let keyPath = process.env['ULTRON_AUDIT_KEY_PATH'] || './data/audit-key';

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = args[i + 1]!;
      i++;
    } else if (args[i] === '--key' && args[i + 1]) {
      keyPath = args[i + 1]!;
      i++;
    } else if (args[i] === '--help' || args[i] === '-h') {
      console.log(`
ULTRON Standalone Offline Audit Verifier CLI

Options:
  --db <path>    Path to SQLite database file (default: ./data/ultron.sqlite)
  --key <path>   Path to HMAC audit key file (default: ./data/audit-key)
  --help, -h     Show this help message
`);
      process.exit(0);
    }
  }

  return {
    dbPath: resolve(dbPath),
    keyPath: resolve(keyPath)
  };
}

// Direct execution entrypoint
const isDirectCli =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('verify-audit.ts');
if (isDirectCli) {
  const { dbPath, keyPath } = parseArgs();
  try {
    const result = verifyAuditChains(dbPath, keyPath);
    process.exit(result.valid ? 0 : 1);
  } catch (err) {
    console.error('Fatal verification error:', err);
    process.exit(1);
  }
}
