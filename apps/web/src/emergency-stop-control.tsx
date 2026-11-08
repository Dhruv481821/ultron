import { useEffect, useState } from 'react';
import type { EmergencyStopStatus } from '@ultron/contracts';

interface Props {
  onStatusChange?: (status: EmergencyStopStatus) => void;
}

export function EmergencyStopControl({ onStatusChange }: Props) {
  const [status, setStatus] = useState<EmergencyStopStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchStatus = async () => {
    try {
      const res = await fetch('/api/v1/emergency-stop');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EmergencyStopStatus;
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch status');
    }
  };

  useEffect(() => {
    void fetchStatus();
    const timer = setInterval(() => {
      void fetchStatus();
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const handleStop = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/emergency-stop', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EmergencyStopStatus;
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to trigger emergency stop');
    } finally {
      setLoading(false);
    }
  };

  const handleClear = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/emergency-stop', { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EmergencyStopStatus;
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear emergency stop');
    } finally {
      setLoading(false);
    }
  };

  const isStopped = status?.stopped ?? false;

  return (
    <div className={`emergency-stop-box ${isStopped ? 'is-stopped' : 'is-running'}`}>
      <div className="stop-status-info">
        <span className={`status-indicator-dot ${isStopped ? 'dot-stopped' : 'dot-running'}`} />
        <span className="stop-status-text">
          State: <strong>{isStopped ? 'EMERGENCY STOPPED' : 'SYSTEM RUNNING'}</strong>
        </span>
        {status && <span className="stop-epoch">Gen #{status.generation}</span>}
      </div>

      <div className="stop-actions">
        {isStopped ? (
          <button
            type="button"
            className="btn btn-warning"
            disabled={loading}
            onClick={() => void handleClear()}
          >
            {loading ? 'Resuming…' : 'Clear Emergency Stop'}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-danger"
            disabled={loading}
            onClick={() => void handleStop()}
          >
            {loading ? 'Stopping…' : '⚠️ TRIGGER EMERGENCY STOP'}
          </button>
        )}
      </div>

      {error && <span className="stop-error">{error}</span>}
    </div>
  );
}
