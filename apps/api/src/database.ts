import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DatabaseConnection {
  close(): void;
  isOpen(): boolean;
  db: DatabaseSync;
}

interface Migration {
  id: string;
  sql: string;
}

// The foundation migration must be applied first: it creates the
// schema_migrations table that all subsequent migrations depend on.
const foundationMigration: Migration = {
  id: '001-foundation',
  sql: `
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `
};

// Migrations applied after the foundation, in order.
const subsequentMigrations: ReadonlyArray<Migration> = [
  {
    id: '002-tasks',
    sql: `
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  }
];

export function openDatabase(databasePath: string): DatabaseConnection {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);

  // Apply the foundation migration unconditionally — it creates the
  // schema_migrations table itself, so it must run before any INSERT.
  database.exec(foundationMigration.sql);
  database
    .prepare('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)')
    .run(foundationMigration.id, new Date().toISOString());

  // Apply all subsequent migrations that have not already been recorded.
  for (const migration of subsequentMigrations) {
    const already = database
      .prepare('SELECT id FROM schema_migrations WHERE id = ?')
      .get(migration.id);
    if (!already) {
      database.exec(migration.sql);
      database
        .prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)')
        .run(migration.id, new Date().toISOString());
    }
  }

  return {
    close: () => database.close(),
    isOpen: () => database.isOpen,
    db: database
  };
}
