import { useEffect, useState } from 'react';
import type { ServiceStatus } from '@ultron/contracts';
type Status = { kind: 'loading' } | { kind: 'ready'; value: ServiceStatus } | { kind: 'error' };
export function StatusPanel() {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  useEffect(() => {
    let active = true;
    fetch('/api/v1/status')
      .then(async (r) => {
        if (!r.ok) throw new Error('status unavailable');
        return r.json() as Promise<ServiceStatus>;
      })
      .then((value) => {
        if (active) setStatus({ kind: 'ready', value });
      })
      .catch(() => {
        if (active) setStatus({ kind: 'error' });
      });
    return () => {
      active = false;
    };
  }, []);
  if (status.kind === 'loading') return <p role="status">Checking local service…</p>;
  if (status.kind === 'error')
    return <p role="alert">The local service is unavailable. Start the API and try again.</p>;
  return <p role="status">Local API: {status.value.status}</p>;
}
