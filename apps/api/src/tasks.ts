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

export interface TaskRepository {
  create(input: CreateTaskInput): Task;
  list(): Task[];
}

export function createTaskRepository(database: DatabaseSync): TaskRepository {
  const insertStmt = database.prepare(
    `INSERT INTO tasks (id, title, description, status, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`
  );

  const listStmt = database.prepare(
    `SELECT id, title, description, status, created_at, updated_at
     FROM tasks
     ORDER BY created_at DESC, rowid DESC`
  );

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

    list(): Task[] {
      const rows = listStmt.all() as unknown as TaskRow[];
      return rows.map(rowToTask);
    }
  };
}
