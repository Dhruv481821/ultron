import { useEffect, useState } from 'react';
import type {
  CorrectMemoryRequest,
  CreateMemoryRequest,
  MemoryExport,
  MemoryItem,
  MemoryItemList,
  MemoryType
} from '@ultron/contracts';

const MEMORY_TYPES: ReadonlyArray<MemoryType> = [
  'fact',
  'preference',
  'project',
  'task',
  'entity',
  'event',
  'note'
];

export function MemoryPanel() {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filter state
  const [selectedType, setSelectedType] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  // New Memory Form State
  const [type, setType] = useState<MemoryType>('fact');
  const [content, setContent] = useState('');
  const [confidence, setConfidence] = useState(0.9);
  const [sensitivity, setSensitivity] = useState<'normal' | 'sensitive'>('normal');
  const [sensitiveOptIn, setSensitiveOptIn] = useState(false);
  const [pinned, setPinned] = useState(false);

  // Correction State
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [correctionContent, setCorrectionContent] = useState('');

  const fetchMemories = async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (selectedType !== 'all') params.set('type', selectedType);
      if (searchQuery.trim()) params.set('text', searchQuery.trim());
      if (pinnedOnly) params.set('pinned', 'true');

      const url = `/api/v1/memories${params.toString() ? `?${params.toString()}` : ''}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MemoryItemList;
      setMemories(data.items);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch memories');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchMemories();
  }, [selectedType, searchQuery, pinnedOnly]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || loading) return;

    setLoading(true);
    setError(null);
    setSuccessMsg(null);

    const body: CreateMemoryRequest = {
      type,
      content: content.trim(),
      confidence,
      source: { kind: 'user', reference: null },
      sensitivity,
      ...(sensitivity === 'sensitive' ? { sensitiveOptIn: true } : {}),
      pinned
    };

    try {
      const res = await fetch('/api/v1/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const errorData = (await res.json()) as { error?: { message?: string } };
        throw new Error(errorData.error?.message ?? `Failed to create memory (HTTP ${res.status})`);
      }

      setContent('');
      setSuccessMsg('Memory captured successfully into canonical storage.');
      await fetchMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Memory capture failed');
    } finally {
      setLoading(false);
    }
  };

  const handleCorrect = async (targetId: string) => {
    if (!correctionContent.trim() || loading) return;

    setLoading(true);
    setError(null);
    setSuccessMsg(null);

    const original = memories.find((m) => m.id === targetId);
    if (!original) return;

    const body = {
      id: targetId,
      correction: {
        type: original.type,
        content: correctionContent.trim(),
        confidence: original.confidence,
        source: { kind: 'user', reference: null },
        sensitivity: original.sensitivity,
        ...(original.sensitivity === 'sensitive' ? { sensitiveOptIn: true } : {}),
        pinned: original.pinned
      } as CorrectMemoryRequest
    };

    try {
      const res = await fetch('/api/v1/memories/correct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const errorData = (await res.json()) as { error?: { message?: string } };
        throw new Error(errorData.error?.message ?? `Correction failed (HTTP ${res.status})`);
      }

      setCorrectingId(null);
      setCorrectionContent('');
      setSuccessMsg('Memory corrected and previous version superseded.');
      await fetchMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Correction failed');
    } finally {
      setLoading(false);
    }
  };

  const handleForget = async (id: string) => {
    if (!window.confirm('Permanently forget this memory and its entire correction lineage?')) {
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/v1/memories/${id}`, {
        method: 'DELETE'
      });

      if (!res.ok) {
        throw new Error(`Failed to forget memory (HTTP ${res.status})`);
      }

      setSuccessMsg('Memory lineage permanently deleted from local store.');
      await fetchMemories();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Forget operation failed');
    } finally {
      setLoading(false);
    }
  };

  const handleExport = async () => {
    try {
      const res = await fetch('/api/v1/memories/export');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MemoryExport;
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ultron-memory-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  };

  return (
    <div className="panel memory-panel">
      <div className="panel-header">
        <div>
          <h2>Structured Memory Subsystem</h2>
          <p className="panel-subtitle">
            Local canonical facts, preferences, and entities recalled into reasoning prompts
          </p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleExport()}
          >
            📥 Export Snapshot
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void fetchMemories()}
          >
            ↻ Refresh
          </button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {successMsg && <div className="alert alert-success">{successMsg}</div>}

      {/* Capture Form */}
      <form className="memory-form card" onSubmit={(e) => void handleCreate(e)}>
        <h3>Store New Structured Memory</h3>
        <div className="form-row">
          <div className="form-group flex-1">
            <label htmlFor="memory-type">Record Type</label>
            <select
              id="memory-type"
              className="input-select"
              value={type}
              onChange={(e) => setType(e.target.value as MemoryType)}
            >
              {MEMORY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group flex-1">
            <label htmlFor="memory-sensitivity">Sensitivity Level</label>
            <select
              id="memory-sensitivity"
              className="input-select"
              value={sensitivity}
              onChange={(e) => {
                const s = e.target.value as 'normal' | 'sensitive';
                setSensitivity(s);
                if (s === 'normal') setSensitiveOptIn(false);
              }}
            >
              <option value="normal">NORMAL (Included in local reasoning prompts)</option>
              <option value="sensitive">SENSITIVE (Requires explicit opt-in)</option>
            </select>
          </div>
        </div>

        {sensitivity === 'sensitive' && (
          <div className="form-group checkbox-group">
            <label>
              <input
                type="checkbox"
                checked={sensitiveOptIn}
                onChange={(e) => setSensitiveOptIn(e.target.checked)}
              />
              <span className="checkbox-label">
                I explicitly confirm storing sensitive personal information (opt-in)
              </span>
            </label>
          </div>
        )}

        <div className="form-group">
          <label htmlFor="memory-content">Memory Statement / Fact</label>
          <textarea
            id="memory-content"
            className="input-textarea"
            placeholder="e.g. User prefers Python and TypeScript for scripting, and is based in IST (UTC+5:30)."
            value={content}
            onChange={(e) => setContent(e.target.value)}
            disabled={loading}
            rows={2}
            required
          />
        </div>

        <div className="form-row form-options">
          <div className="form-group flex-1">
            <label htmlFor="memory-confidence">
              Confidence Score: {Math.round(confidence * 100)}%
            </label>
            <input
              id="memory-confidence"
              type="range"
              min="0.1"
              max="1.0"
              step="0.05"
              value={confidence}
              onChange={(e) => setConfidence(parseFloat(e.target.value))}
            />
          </div>

          <div className="form-group checkbox-group flex-1 align-center">
            <label>
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
              />
              <span className="checkbox-label">📌 Pin Memory (Priority Recall)</span>
            </label>
          </div>
        </div>

        <div className="form-actions">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              loading || !content.trim() || (sensitivity === 'sensitive' && !sensitiveOptIn)
            }
          >
            {loading ? 'Storing…' : '+ Store Memory'}
          </button>
        </div>
      </form>

      {/* Filter and List Section */}
      <div className="memory-filter-bar">
        <div className="filter-controls">
          <input
            type="text"
            className="input-text filter-search"
            placeholder="Search stored memory content…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />

          <select
            className="input-select filter-type"
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value)}
          >
            <option value="all">All Types</option>
            {MEMORY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t.toUpperCase()}
              </option>
            ))}
          </select>

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={pinnedOnly}
              onChange={(e) => setPinnedOnly(e.target.checked)}
            />
            Pinned only
          </label>
        </div>
      </div>

      <div className="memory-list">
        {memories.length === 0 ? (
          <div className="empty-state card">
            <p>No memories found in canonical store matching your filters.</p>
            <p className="empty-hint">
              Store preferences, project notes, or facts above so ULTRON can recall them during
              reasoning.
            </p>
          </div>
        ) : (
          memories.map((m) => {
            const isEditing = correctingId === m.id;
            return (
              <div key={m.id} className="card memory-card">
                <div className="memory-card-header">
                  <div className="badge-row">
                    <span className="badge badge-accent">{m.type.toUpperCase()}</span>
                    <span
                      className={`badge ${
                        m.sensitivity === 'sensitive' ? 'badge-warning' : 'badge-neutral'
                      }`}
                    >
                      {m.sensitivity}
                    </span>
                    {m.pinned && <span className="badge badge-success">📌 PINNED</span>}
                    <span className="badge badge-neutral">
                      {Math.round(m.confidence * 100)}% CONFIDENCE
                    </span>
                  </div>

                  <div className="memory-actions">
                    {!isEditing && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => {
                            setCorrectingId(m.id);
                            setCorrectionContent(m.content);
                          }}
                        >
                          ✏️ Correct
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-xs"
                          onClick={() => void handleForget(m.id)}
                        >
                          🗑️ Forget
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div className="correction-box">
                    <label htmlFor={`edit-${m.id}`} className="correction-label">
                      Correct fact (creates a new superseded version):
                    </label>
                    <textarea
                      id={`edit-${m.id}`}
                      className="input-textarea"
                      value={correctionContent}
                      onChange={(e) => setCorrectionContent(e.target.value)}
                      rows={2}
                    />
                    <div className="correction-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleCorrect(m.id)}
                        disabled={loading || !correctionContent.trim()}
                      >
                        Save Correction
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setCorrectingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="memory-content-body">
                    <p className="memory-text">{m.content}</p>
                  </div>
                )}

                <div className="memory-card-footer">
                  <span className="meta-text">Source: {m.source.kind}</span>
                  <span className="meta-text">
                    Updated:{' '}
                    {new Date(m.updatedAt).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                      hour12: true
                    })}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
