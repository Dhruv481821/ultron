import { useEffect, useState } from 'react';
import type { EmergencyStopStatus } from '@ultron/contracts';

interface Props {
  onStatusChange?: (status: EmergencyStopStatus | null) => void;
}

export function EmergencyStopControl({ onStatusChange }: Props) {
  const [status, setStatus] = useState<EmergencyStopStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parseStatus = (value: unknown): EmergencyStopStatus => {
    const data = value as EmergencyStopStatus | null;
    if (
      !data ||
      (data.state !== 'running' && data.state !== 'stopped') ||
      data.stopped !== (data.state === 'stopped') ||
      !Number.isSafeInteger(data.generation)
    )
      throw new Error('Invalid emergency stop status');
    return data;
  };

  const parseJsonStatus = async (res: Response): Promise<EmergencyStopStatus> => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : 'application/json';
    if (!ct.includes('application/json')) {
      throw new Error('Local ULTRON backend not connected — configure Laptop Bridge in Settings.');
    }
    return parseStatus(await res.json());
  };

  const fetchStatus = async () => {
    try {
      const res = await fetch('/api/v1/emergency-stop');
      const data = await parseJsonStatus(res);
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setStatus(null);
      onStatusChange?.(null);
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
      const data = await parseJsonStatus(res);
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setStatus(null);
      onStatusChange?.(null);
      setError(err instanceof Error ? err.message : 'Failed to trigger emergency stop');
    } finally {
      setLoading(false);
    }
  };

  const handleClear = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/emergency-stop', { method: 'DELETE' });
      const data = await parseJsonStatus(res);
      setStatus(data);
      onStatusChange?.(data);
      setError(null);
    } catch (err) {
      setStatus(null);
      onStatusChange?.(null);
      setError(err instanceof Error ? err.message : 'Failed to clear emergency stop');
    } finally {
      setLoading(false);
    }
  };

  const isStopped = status?.stopped ?? false;
  const isKnown = status !== null;

  return (
    <div
      className={`emergency-stop-box ${!isKnown ? 'is-unknown' : isStopped ? 'is-stopped' : 'is-running'}`}
    >
      <div className="stop-status-info">
        <span
          className={`status-indicator-dot ${!isKnown ? 'dot-stopped' : isStopped ? 'dot-stopped' : 'dot-running'}`}
        />
        <span className="stop-status-text">
          State:{' '}
          <strong>
            {!isKnown ? 'STATUS UNKNOWN' : isStopped ? 'EMERGENCY STOPPED' : 'SYSTEM RUNNING'}
          </strong>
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
