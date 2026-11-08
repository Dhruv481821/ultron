import { useEffect, useState } from 'react';
import type {
  CreateTaskRequest,
  Task,
  TaskList,
  TaskStatus,
  UpdateTaskRequest
} from '@ultron/contracts';

interface TaskPanelProps {
  onExecuteTask?: (task: Task) => void;
}

export function TaskPanel({ onExecuteTask }: TaskPanelProps = {}) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const fetchTasks = async () => {
    try {
      const url = statusFilter !== 'all' ? `/api/v1/tasks?status=${statusFilter}` : '/api/v1/tasks';
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as TaskList;
      setTasks(data.tasks);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch tasks');
    }
  };

  useEffect(() => {
    void fetchTasks();
  }, [statusFilter]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || loading) return;

    setLoading(true);
    setError(null);

    const body: CreateTaskRequest = {
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {})
    };

    try {
      const res = await fetch('/api/v1/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        throw new Error(`Failed to create task (HTTP ${res.status})`);
      }

      setTitle('');
      setDescription('');
      await fetchTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Task creation failed');
    } finally {
      setLoading(false);
    }
  };

  const handleStatusChange = async (taskId: string, newStatus: TaskStatus) => {
    try {
      setLoading(true);
      const res = await fetch(`/api/v1/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus } as UpdateTaskRequest)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update task');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (taskId: string) => {
    if (!window.confirm('Delete this task?')) return;
    try {
      setLoading(true);
      const res = await fetch(`/api/v1/tasks/${taskId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await fetchTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete task');
    } finally {
      setLoading(false);
    }
  };

  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const progressPercent = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  return (
    <div className="panel task-panel">
      <div className="panel-header">
        <div>
          <h2>Task Planning & Execution Board</h2>
          <p className="panel-subtitle">Plan, track, and complete structured assistant routines</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void fetchTasks()}
        >
          ↻ Refresh
        </button>
      </div>

      {/* Progress Metric Bar */}
      {tasks.length > 0 && (
        <div className="card task-stats-bar">
          <div className="stats-row">
            <span>
              Progress:{' '}
              <strong>
                {completedCount} / {tasks.length} Completed ({progressPercent}%)
              </strong>
            </span>
            <span>
              Total Tasks: <strong>{tasks.length}</strong>
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      )}

      {/* Capture Form */}
      <form className="task-form card" onSubmit={(e) => void handleCreate(e)}>
        <h3>Capture New Task</h3>
        <div className="form-group">
          <label htmlFor="task-title">Task Title</label>
          <input
            id="task-title"
            type="text"
            className="input-text"
            placeholder="e.g. Audit workspace log retention"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={loading}
            required
          />
        </div>

        <div className="form-group">
          <label htmlFor="task-desc">Description (Optional)</label>
          <textarea
            id="task-desc"
            className="input-textarea"
            placeholder="Details, acceptance criteria, or context…"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={loading}
            rows={2}
          />
        </div>

        <button type="submit" className="btn btn-primary" disabled={loading || !title.trim()}>
          {loading ? 'Creating…' : '+ Add Task'}
        </button>
      </form>

      {error && <div className="alert alert-error">{error}</div>}

      {/* Filters */}
      <div className="task-filter-bar">
        <div className="filter-group">
          <label htmlFor="task-filter">Filter by status:</label>
          <select
            id="task-filter"
            className="input-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Tasks</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
      </div>

      <div className="task-list">
        <h3>Tasks ({tasks.length})</h3>
        {tasks.length === 0 ? (
          <div className="empty-state card">
            <p>No tasks found.</p>
            <p className="empty-hint">
              Create tasks above or ask ULTRON in chat: &quot;Create a task to ...&quot;
            </p>
          </div>
        ) : (
          tasks.map((task) => (
            <div key={task.id} className="card task-card">
              <div className="card-header">
                <strong>{task.title}</strong>
                <span className={`badge badge-status-${task.status}`}>
                  {task.status.replace('_', ' ').toUpperCase()}
                </span>
              </div>
              {task.description && <p className="task-description">{task.description}</p>}

              <div className="task-actions-row">
                <div className="task-status-btns">
                  {onExecuteTask && task.status !== 'completed' && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      style={{ background: '#6366f1', borderColor: '#6366f1' }}
                      onClick={() => {
                        void handleStatusChange(task.id, 'in_progress');
                        onExecuteTask(task);
                      }}
                      disabled={loading}
                      title="Send this task to ULTRON to execute or plan in chat"
                    >
                      ⚡ Run with ULTRON
                    </button>
                  )}
                  {task.status !== 'in_progress' && task.status !== 'completed' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void handleStatusChange(task.id, 'in_progress')}
                      disabled={loading}
                    >
                      ▶ Start
                    </button>
                  )}
                  {task.status !== 'completed' && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => void handleStatusChange(task.id, 'completed')}
                      disabled={loading}
                    >
                      ✓ Complete
                    </button>
                  )}
                  {task.status === 'in_progress' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void handleStatusChange(task.id, 'pending')}
                      disabled={loading}
                    >
                      ⏸ Pause
                    </button>
                  )}
                  {task.status !== 'cancelled' && task.status !== 'completed' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void handleStatusChange(task.id, 'cancelled')}
                      disabled={loading}
                    >
                      ✕ Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger btn-xs"
                    onClick={() => void handleDelete(task.id)}
                    disabled={loading}
                  >
                    🗑 Delete
                  </button>
                </div>
              </div>

              <div className="task-footer">
                <small>Created: {new Date(task.createdAt).toLocaleString()}</small>
                <small>ID: {task.id.substring(0, 8)}…</small>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
