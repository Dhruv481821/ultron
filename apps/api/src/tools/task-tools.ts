import type { TaskStatus, ToolDefinition } from '@ultron/contracts';
import type { TaskRepository } from '../tasks.js';
import type { ToolImplementation } from './runner.js';

export const TASK_CREATE_TOOL_ID = 'task.create';
export const TASK_LIST_TOOL_ID = 'task.list';
export const TASK_UPDATE_TOOL_ID = 'task.update';
export const TASK_DELETE_TOOL_ID = 'task.delete';

export function createTaskCreateToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: TASK_CREATE_TOOL_ID,
    name: 'Create Task',
    description:
      'Creates a new task in the local task tracker with a title and optional description.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short title describing the task to accomplish.'
        },
        description: {
          type: 'string',
          description: 'Optional additional details, acceptance criteria, or context.'
        }
      },
      required: ['title']
    },
    outputDescription: 'The created task record: { id: string, title: string, status: "pending" }',
    timeoutMs: 5_000
  });
}

export function createTaskCreateImplementation(tasks: TaskRepository): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const title = args['title'];
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new Error("task.create requires a non-empty 'title' string.");
    }

    const description = typeof args['description'] === 'string' ? args['description'].trim() : '';
    const task = tasks.create({ title: title.trim(), description });

    return {
      id: task.id,
      title: task.title,
      description: task.description,
      status: task.status,
      createdAt: task.createdAt
    };
  };
}

export function createTaskListToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: TASK_LIST_TOOL_ID,
    name: 'List Tasks',
    description: 'Lists all stored tasks, optionally filtered by status.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed', 'cancelled'],
          description: 'Filter tasks by status.'
        }
      },
      required: []
    },
    outputDescription: 'List of tasks: { count: number, tasks: Task[] }',
    timeoutMs: 5_000
  });
}

export function createTaskListImplementation(tasks: TaskRepository): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const status = args['status'] as TaskStatus | undefined;
    const taskList = tasks.list(status);

    return {
      count: taskList.length,
      tasks: taskList.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        description: t.description
      }))
    };
  };
}

export function createTaskUpdateToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: TASK_UPDATE_TOOL_ID,
    name: 'Update Task',
    description:
      'Updates the status, title, or description of an existing task in the local task tracker.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The unique task ID to update.'
        },
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed', 'cancelled'],
          description: 'The updated task status.'
        },
        title: {
          type: 'string',
          description: 'Updated title for the task.'
        },
        description: {
          type: 'string',
          description: 'Updated description or notes for the task.'
        }
      },
      required: ['id']
    },
    outputDescription: 'The updated task record: { id: string, title: string, status: string }',
    timeoutMs: 5_000
  });
}

export function createTaskUpdateImplementation(tasks: TaskRepository): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const id = args['id'];
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error("task.update requires a non-empty 'id' string.");
    }

    const status = typeof args['status'] === 'string' ? (args['status'] as TaskStatus) : undefined;
    const title = typeof args['title'] === 'string' ? args['title'].trim() : undefined;
    const description =
      typeof args['description'] === 'string' ? args['description'].trim() : undefined;

    const updated = tasks.update(id.trim(), { status, title, description });
    if (!updated) {
      throw new Error(`Task with id '${id}' not found.`);
    }

    return {
      id: updated.id,
      title: updated.title,
      description: updated.description,
      status: updated.status,
      updatedAt: updated.updatedAt
    };
  };
}

export function createTaskDeleteToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: TASK_DELETE_TOOL_ID,
    name: 'Delete Task',
    description:
      'Permanently deletes a task from the local task tracker. Requires owner confirmation.',
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The unique ID of the task to delete.'
        }
      },
      required: ['id']
    },
    outputDescription: 'Confirmation of task deletion: { id: string, deleted: boolean }',
    timeoutMs: 5_000
  });
}

export function createTaskDeleteImplementation(tasks: TaskRepository): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    const id = args['id'];
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error("task.delete requires a non-empty 'id' string.");
    }

    const deleted = tasks.delete(id.trim());
    return {
      id: id.trim(),
      deleted
    };
  };
}
