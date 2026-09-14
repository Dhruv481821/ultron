import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DatabaseConnection {
  close(): void;
  isOpen(): boolean;
}

const foundationMigration = {
  id: '001-foundation',
  sql: `
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `
};

export function openDatabase(databasePath: string): DatabaseConnection {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);
  database.exec(foundationMigration.sql);
  database
    .prepare('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)')
    .run(foundationMigration.id, new Date().toISOString());

  return {
    close: () => database.close(),
    isOpen: () => database.isOpen
  };
}
