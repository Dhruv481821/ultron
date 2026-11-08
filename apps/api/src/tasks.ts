import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Task, TaskStatus } from '@ultron/contracts';

/** Raw row shape returned by SQLite for the tasks table. */
interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
}

function rowToTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export interface CreateTaskInput {
  title: string;
  description: string;
}

export interface UpdateTaskInput {
  title?: string | undefined;
  description?: string | undefined;
  status?: TaskStatus | undefined;
}

export interface TaskRepository {
  create(input: CreateTaskInput): Task;
  list(status?: TaskStatus): Task[];
  get(id: string): Task | undefined;
  update(id: string, patch: UpdateTaskInput): Task | undefined;
  delete(id: string): boolean;
}

export function createTaskRepository(database: DatabaseSync): TaskRepository {
  const insertStmt = database.prepare(
    `INSERT INTO tasks (id, title, description, status, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`
  );

  const listAllStmt = database.prepare(
    `SELECT id, title, description, status, created_at, updated_at
     FROM tasks
     ORDER BY created_at DESC, rowid DESC`
  );

  const listByStatusStmt = database.prepare(
    `SELECT id, title, description, status, created_at, updated_at
     FROM tasks
     WHERE status = ?
     ORDER BY created_at DESC, rowid DESC`
  );

  const getStmt = database.prepare(
    `SELECT id, title, description, status, created_at, updated_at
     FROM tasks
     WHERE id = ?`
  );

  const deleteStmt = database.prepare(`DELETE FROM tasks WHERE id = ?`);

  return {
    create(input: CreateTaskInput): Task {
      const id = randomUUID();
      const now = new Date().toISOString();
      insertStmt.run(id, input.title, input.description, now, now);
      return {
        id,
        title: input.title,
        description: input.description,
        status: 'pending',
        createdAt: now,
        updatedAt: now
      };
    },

    list(status?: TaskStatus): Task[] {
      const rows = (status !== undefined
        ? listByStatusStmt.all(status)
        : listAllStmt.all()) as unknown as TaskRow[];
      return rows.map(rowToTask);
    },

    get(id: string): Task | undefined {
      const row = getStmt.get(id) as unknown as TaskRow | undefined;
      return row ? rowToTask(row) : undefined;
    },

    update(id: string, patch: UpdateTaskInput): Task | undefined {
      const existing = this.get(id);
      if (!existing) return undefined;

      const title = patch.title ?? existing.title;
      const description = patch.description ?? existing.description;
      const status = patch.status ?? existing.status;
      const now = new Date().toISOString();

      database
        .prepare(
          `UPDATE tasks
           SET title = ?, description = ?, status = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(title, description, status, now, id);

      return {
        id,
        title,
        description,
        status,
        createdAt: existing.createdAt,
        updatedAt: now
      };
    },

    delete(id: string): boolean {
      const changes = deleteStmt.run(id).changes;
      return Number(changes) > 0;
    }
  };
}
