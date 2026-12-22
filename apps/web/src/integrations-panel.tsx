import React, { useEffect, useState } from 'react';
import type {
  WorkflowRoutineV1,
  PlanExecutionReportV1,
  ScheduledRoutineV1,
  ContentDraftV1,
  ContentPlatform,
  PreviewContentResult,
  ClientRecordV1,
  ClientLifecycleStage,
  ClientProjectReportV1
} from '@ultron/contracts';

export interface IntegrationsPanelProps {
  apiBaseUrl?: string;
  apiToken?: string;
  onOpenPlan?: (planId: string) => void;
}

interface GoogleAuthStatus {
  connected: boolean;
  configured?: boolean;
  isMock?: boolean;
  email?: string;
  scopes?: string[];
  expiresAt?: string;
}

export const IntegrationsPanel: React.FC<IntegrationsPanelProps> = ({
  apiBaseUrl = '/api',
  apiToken = '',
  onOpenPlan
}) => {
  const [googleStatus, setGoogleStatus] = useState<GoogleAuthStatus | null>(null);
  const [routines, setRoutines] = useState<WorkflowRoutineV1[]>([]);
  const [schedules, setSchedules] = useState<ScheduledRoutineV1[]>([]);
  const [drafts, setDrafts] = useState<ContentDraftV1[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authCode, setAuthCode] = useState('');
  const [authState, setAuthState] = useState('');
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null);
  const [routineReport, setRoutineReport] = useState<PlanExecutionReportV1 | null>(null);

  // New schedule form state
  const [newScheduleRoutineId, setNewScheduleRoutineId] = useState('');
  const [newScheduleCron, setNewScheduleCron] = useState('every 60m');
  const [newScheduleName, setNewScheduleName] = useState('');

  // Content Operations form state
  const [newDraftTitle, setNewDraftTitle] = useState('');
  const [newDraftPlatform, setNewDraftPlatform] = useState<ContentPlatform>('github_release');
  const [newDraftContent, setNewDraftContent] = useState('');
  const [selectedPreview, setSelectedPreview] = useState<PreviewContentResult | null>(null);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);

  // CRM & Client Workflows state (ADR-037 Phase 11)
  const [clients, setClients] = useState<ClientRecordV1[]>([]);
  const [newClientName, setNewClientName] = useState('');
  const [newClientCompany, setNewClientCompany] = useState('');
  const [newClientEmail, setNewClientEmail] = useState('');
  const [newClientStage, setNewClientStage] = useState<ClientLifecycleStage>('lead');
  const [selectedClientReport, setSelectedClientReport] = useState<ClientProjectReportV1 | null>(
    null
  );
  const [crmNotice, setCrmNotice] = useState<string | null>(null);

  const fetchAllData = async () => {
    try {
      setLoading(true);
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      const isJson = (res: Response): boolean => {
        const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : 'application/json';
        return res.ok && ct.includes('application/json');
      };

      // 1. Fetch Google Auth Status
      const googleRes = await fetch(`${apiBaseUrl}/v1/auth/google/status`, { headers });
      if (isJson(googleRes)) {
        const data = (await googleRes.json()) as GoogleAuthStatus;
        setGoogleStatus(data);
      } else if (googleRes.ok) {
        setError('Local ULTRON backend not bridged yet — open Settings → Laptop Bridge to connect your laptop, or use Connect Sandbox.');
        return;
      }

      // 2. Fetch Workflows & Routines
      const routinesRes = await fetch(`${apiBaseUrl}/v1/routines`, { headers });
      if (isJson(routinesRes)) {
        const data = (await routinesRes.json()) as { routines: WorkflowRoutineV1[] };
        setRoutines(data.routines || []);
        if (data.routines && data.routines.length > 0 && !newScheduleRoutineId) {
          setNewScheduleRoutineId(data.routines[0]?.id || '');
        }
      }

      // 3. Fetch Scheduled Routines
      const schedulesRes = await fetch(`${apiBaseUrl}/v1/schedules`, { headers });
      if (isJson(schedulesRes)) {
        const data = (await schedulesRes.json()) as { schedules: ScheduledRoutineV1[] };
        setSchedules(data.schedules || []);
      }

      // 4. Fetch Content Drafts
      const draftsRes = await fetch(`${apiBaseUrl}/v1/content/drafts`, { headers });
      if (isJson(draftsRes)) {
        const data = (await draftsRes.json()) as { drafts: ContentDraftV1[] };
        setDrafts(data.drafts || []);
      }

      // 5. Fetch Client CRM Records
      const clientsRes = await fetch(`${apiBaseUrl}/v1/clients`, { headers });
      if (isJson(clientsRes)) {
        const data = (await clientsRes.json()) as { clients: ClientRecordV1[] };
        setClients(data.clients || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchAllData();

    // Auto-complete OAuth exchange if returning from Google redirect
    if (typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      const codeParam = params.get('code');
      const stateParam = params.get('state');
      if (codeParam && stateParam) {
        void (async () => {
          try {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;
            const res = await fetch(`${apiBaseUrl}/v1/auth/google/exchange`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ code: codeParam, state: stateParam })
            });
            if (res.ok) {
              window.history.replaceState(
                {},
                document.title,
                window.location.pathname.replace(/\/auth\/callback.*/, '')
              );
              await fetchAllData();
            }
          } catch {
            // Silently fall back to manual form
          }
        })();
      }
    }
  }, [apiBaseUrl, apiToken]);

  const handleStartGoogleOAuth = async () => {
    try {
      setError(null);
      if (googleStatus && googleStatus.configured === false) {
        setError(
          'Google Workspace OAuth is not yet configured. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from Google Cloud Console in your .env file to enable Calendar & Gmail linking.'
        );
        return;
      }
      const headers: Record<string, string> = {};
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      const res = await fetch(`${apiBaseUrl}/v1/auth/google/url`, { headers });
      const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : 'application/json';
      if (!res.ok || !ct.includes('application/json')) {
        throw new Error('Local ULTRON backend is required for Google OAuth. Open Settings → Laptop Bridge first.');
      }
      const data = (await res.json()) as { url: string; state: string };
      setAuthUrl(data.url);
      setAuthState(data.state);
      window.open(data.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExchangeCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authCode || !authState) {
      setError('Both Authorization Code and OAuth State parameter are required.');
      return;
    }

    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/auth/google/exchange`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ code: authCode.trim(), state: authState.trim() })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Exchange failed: ${res.statusText}`);
      }

      const status = (await res.json()) as GoogleAuthStatus;
      setGoogleStatus(status);
      setAuthCode('');
      setAuthUrl(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeGoogle = async () => {
    try {
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/auth/google/revoke`, {
        method: 'POST',
        headers
      });

      if (!res.ok) throw new Error(`Failed to revoke token: ${res.statusText}`);
      setGoogleStatus({ connected: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConnectSandbox = async () => {
    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      const res = await fetch(`${apiBaseUrl}/v1/auth/google/sandbox`, {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      });

      if (!res.ok) {
        throw new Error(`Failed to activate Sandbox Mock mode: ${res.statusText}`);
      }
      await fetchAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunRoutine = async (routineId: string) => {
    try {
      setRunningRoutineId(routineId);
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/routines/${encodeURIComponent(routineId)}/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ parameters: {} })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Routine run failed: ${res.statusText}`);
      }

      const report = (await res.json()) as PlanExecutionReportV1;
      setRoutineReport(report);
      if (onOpenPlan && report.planId) {
        onOpenPlan(report.planId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningRoutineId(null);
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newScheduleRoutineId || !newScheduleCron) return;

    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/schedules`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          routineId: newScheduleRoutineId,
          name: newScheduleName.trim() || undefined,
          scheduleCron: newScheduleCron.trim()
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to create schedule: ${res.statusText}`);
      }

      const created = (await res.json()) as ScheduledRoutineV1;
      setSchedules((prev) => [created, ...prev]);
      setNewScheduleName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleSchedule = async (schedule: ScheduledRoutineV1) => {
    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/schedules/${schedule.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ enabled: !schedule.enabled })
      });

      if (!res.ok) throw new Error(`Failed to update schedule: ${res.statusText}`);
      const updated = (await res.json()) as ScheduledRoutineV1;
      setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    try {
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/schedules/${id}`, {
        method: 'DELETE',
        headers
      });

      if (!res.ok) throw new Error(`Failed to delete schedule: ${res.statusText}`);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunScheduledRoutineNow = async (id: string) => {
    try {
      setRunningRoutineId(id);
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/schedules/${id}/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Execution failed: ${res.statusText}`);
      }

      const report = (await res.json()) as PlanExecutionReportV1;
      setRoutineReport(report);
      if (onOpenPlan && report.planId) {
        onOpenPlan(report.planId);
      }
      void fetchAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningRoutineId(null);
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDraftTitle.trim() || !newDraftContent.trim()) return;

    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/content/drafts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: newDraftTitle.trim(),
          targetPlatform: newDraftPlatform,
          content: newDraftContent.trim()
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to create draft: ${res.statusText}`);
      }

      const outcome = (await res.json()) as { draft: ContentDraftV1 };
      setDrafts((prev) => [outcome.draft, ...prev]);
      setNewDraftTitle('');
      setNewDraftContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePreviewDraft = async (draftId: string) => {
    try {
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/content/drafts/${draftId}/preview`, {
        method: 'POST',
        headers
      });

      if (!res.ok) throw new Error(`Failed to generate preview: ${res.statusText}`);
      const preview = (await res.json()) as PreviewContentResult;
      setSelectedPreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePublishDraft = async (draftId: string) => {
    try {
      setError(null);
      setPublishNotice(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/content/drafts/${draftId}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      });

      if (res.status === 202) {
        setPublishNotice(
          'Publication action requires owner authorization (RED gate). Check the Approvals Queue to review and approve.'
        );
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Publication failed: ${res.statusText}`);
      }

      void fetchAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClientName.trim() || !newClientCompany.trim() || !newClientEmail.trim()) return;

    try {
      setError(null);
      setCrmNotice(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/clients`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: newClientName.trim(),
          company: newClientCompany.trim(),
          primaryEmail: newClientEmail.trim(),
          stage: newClientStage
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to create client: ${res.statusText}`);
      }

      const outcome = (await res.json()) as { client: ClientRecordV1 };
      setClients((prev) => [outcome.client, ...prev]);
      setNewClientName('');
      setNewClientCompany('');
      setNewClientEmail('');
      setNewClientStage('lead');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGenerateReport = async (clientId: string) => {
    try {
      setError(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/clients/${clientId}/report`, {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      });

      if (!res.ok) throw new Error(`Failed to generate client report: ${res.statusText}`);
      const outcome = (await res.json()) as { report: ClientProjectReportV1 };
      setSelectedClientReport(outcome.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLogNote = async (clientId: string) => {
    try {
      setError(null);
      setCrmNotice(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/clients/${clientId}/interactions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: 'note',
          summary: 'Milestone check and status sync completed.'
        })
      });

      if (res.status === 202) {
        setCrmNotice(
          'Interaction note logged and pending owner authorization (YELLOW gate). Check Approvals.'
        );
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to log interaction: ${res.statusText}`);
      }

      void fetchAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePromoteClient = async (clientId: string) => {
    try {
      setError(null);
      setCrmNotice(null);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) headers['Authorization'] = `Bearer ${apiToken}`;

      const res = await fetch(`${apiBaseUrl}/v1/clients/${clientId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ stage: 'active' })
      });

      if (res.status === 202) {
        setCrmNotice(
          'Client stage change requires owner authorization (RED gate). Check Approvals Queue.'
        );
        return;
      }

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to update client: ${res.statusText}`);
      }

      void fetchAllData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="integrations-panel-container">
      {/* Header */}
      <div className="integrations-panel-header">
        <div>
          <h2 className="panel-title">Integrations & Workflows Hub</h2>
          <p className="integrations-panel-subtitle">
            Manage real authenticated service linkings, local model inference telemetry, and
            automated routine workflows.
          </p>
        </div>
        <button
          type="button"
          className="panel-refresh-btn"
          onClick={() => void fetchAllData()}
          disabled={loading}
          title="Refresh Integration States"
        >
          {loading ? '↻ Refreshing...' : '↻ Refresh Status'}
        </button>
      </div>

      {error && (
        <div className="integrations-alert error-banner">
          <span className="alert-icon">⚠️</span>
          <span>{error}</span>
        </div>
      )}

      {/* Grid of Integration Cards */}
      <div className="integrations-grid">
        {/* Card 1: Google Workspace */}
        <section className="integration-card" aria-label="Google Workspace Integration">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">🌐</span>
              <div>
                <h3 className="card-title">Google Workspace</h3>
                <span className="card-subtitle">Calendar & Gmail Read-Only Sync</span>
              </div>
            </div>
            <span
              className={`integration-badge ${googleStatus?.connected ? 'badge-connected' : 'badge-disconnected'}`}
            >
              {googleStatus?.connected
                ? googleStatus.isMock
                  ? '● Sandbox Connected'
                  : '● Connected'
                : '○ Not Linked'}
            </span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Enables ULTRON to securely query calendar appointments and high-priority email threads
              via PKCE OAuth 2.0 with AES-256 encrypted SQLite vault storage.
            </p>

            {googleStatus?.connected ? (
              <div className="connected-details">
                <div className="detail-row">
                  <span className="detail-label">Account:</span>
                  <span className="detail-value">
                    {googleStatus.email || 'Authorized User'}
                    {googleStatus.isMock && ' (Offline Sandbox)'}
                  </span>
                </div>
                <div className="detail-row">
                  <span className="detail-label">Vault Storage:</span>
                  <span className="detail-value highlight">AES-256-GCM Encrypted</span>
                </div>
                {googleStatus.isMock && (
                  <div className="detail-row">
                    <span className="detail-label">Mode:</span>
                    <span className="detail-value" style={{ color: '#38bdf8' }}>
                      Mock / Sandbox (Calendar &amp; Email Tools Active)
                    </span>
                  </div>
                )}
                {googleStatus.expiresAt && (
                  <div className="detail-row">
                    <span className="detail-label">Token Expiry:</span>
                    <span className="detail-value">
                      {new Date(googleStatus.expiresAt).toLocaleTimeString()}
                    </span>
                  </div>
                )}
                <div className="card-actions">
                  <button
                    type="button"
                    className="danger-outline-btn"
                    onClick={() => void handleRevokeGoogle()}
                  >
                    Disconnect &amp; Wipe Vault Tokens
                  </button>
                </div>
              </div>
            ) : (
              <div className="disconnected-details">
                <div className="card-actions" style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="primary-action-btn"
                    onClick={() => void handleStartGoogleOAuth()}
                  >
                    🔗 Connect Google Workspace
                  </button>
                  <button
                    type="button"
                    className="sandbox-connect-btn"
                    style={{
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      color: '#38bdf8',
                      padding: '0.5rem 0.9rem',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 500,
                      fontSize: '0.875rem'
                    }}
                    onClick={() => void handleConnectSandbox()}
                  >
                    🧪 Connect Sandbox (1-Click Offline Test)
                  </button>
                </div>

                {googleStatus?.configured === false && (
                  <div
                    className="oauth-setup-notice"
                    style={{
                      marginTop: '0.85rem',
                      padding: '0.75rem 0.95rem',
                      background: 'rgba(56, 189, 248, 0.08)',
                      borderRadius: '8px',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      fontSize: '0.83rem',
                      color: '#94a3b8',
                      lineHeight: '1.45'
                    }}
                  >
                    <div style={{ color: '#f1f5f9', fontWeight: 600, marginBottom: '0.35rem' }}>
                      ℹ️ Google Cloud Setup Guide (or use 1-Click Sandbox above):
                    </div>
                    <div>
                      To link a real Google account:
                      <ol style={{ margin: '0.35rem 0 0.5rem 1.2rem', padding: 0 }}>
                        <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" style={{ color: '#38bdf8' }}>Google Cloud Console &rarr; Credentials</a>.</li>
                        <li>Create a project &amp; configure OAuth consent screen (External / add your email as test user).</li>
                        <li>Click <strong>Create Credentials &rarr; OAuth client ID</strong> (Application type: <em>Web application</em>).</li>
                        <li>Add Authorized redirect URI: <code>http://localhost:5173/auth/callback</code>.</li>
                        <li>Copy Client ID &amp; Secret into your <code>.env</code> file:</li>
                      </ol>
                      <pre style={{ background: '#090d16', padding: '0.4rem 0.6rem', borderRadius: '4px', color: '#38bdf8', margin: '0.2rem 0', fontFamily: 'monospace', fontSize: '0.8rem' }}>
GOOGLE_CLIENT_ID=your-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-your-secret
                      </pre>
                    </div>
                  </div>
                )}

                {authUrl && (
                  <form onSubmit={handleExchangeCode} className="oauth-code-exchange-form">
                    <div className="oauth-helper-text">
                      Complete sign-in in the opened browser window, then paste the authorization
                      code below:
                    </div>
                    <div className="oauth-input-group">
                      <input
                        type="text"
                        placeholder="Paste OAuth authorization code"
                        value={authCode}
                        onChange={(e) => setAuthCode(e.target.value)}
                        className="oauth-code-input"
                      />
                      <button type="submit" className="submit-code-btn">
                        Exchange Token
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Card 2: Local AI Model Inference (Ollama) */}
        <section className="integration-card" aria-label="Local AI Telemetry">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">🦙</span>
              <div>
                <h3 className="card-title">Local Inference Engine</h3>
                <span className="card-subtitle">Local-First Air-Gapped LLM</span>
              </div>
            </div>
            <span className="integration-badge badge-connected">● Active</span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              In-process reasoning and proposal generation running without data transmission outside
              this machine.
            </p>
            <div className="connected-details">
              <div className="detail-row">
                <span className="detail-label">Backend Provider:</span>
                <span className="detail-value">Local Mock / Ollama Bridge</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Privacy Boundary:</span>
                <span className="detail-value highlight">Zero Cloud Data Transmission</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Hardware Profile:</span>
                <span className="detail-value">Desktop Linux / WSL2 Sandbox</span>
              </div>
            </div>
          </div>
        </section>

        {/* Card 3: Docker Sandbox Execution */}
        <section className="integration-card" aria-label="Docker Sandbox Runtime">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">📦</span>
              <div>
                <h3 className="card-title">Docker Sandbox</h3>
                <span className="card-subtitle">Confined Container Runtime</span>
              </div>
            </div>
            <span className="integration-badge badge-connected">● Enforced</span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Browser supervision and isolated execution confinement (ADR-032 & ADR-033).
            </p>
            <div className="connected-details">
              <div className="detail-row">
                <span className="detail-label">Dual-Key Security Gate:</span>
                <span className="detail-value highlight">Enforced Fail-Closed</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Network Confinement:</span>
                <span className="detail-value">Internal Docker Bridge Only</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Filesystem Mount:</span>
                <span className="detail-value">Workspace Root Only</span>
              </div>
            </div>
          </div>
        </section>

        {/* Card 4: Personal Workflows & Routine Engine (ADR-034) */}
        <section
          className="integration-card full-width-card"
          aria-label="Personal Routines & Workflows"
        >
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">⚡</span>
              <div>
                <h3 className="card-title">Personal Workflows & Routine Engine</h3>
                <span className="card-subtitle">ADR-034 Declarative Routine Templates</span>
              </div>
            </div>
            <span className="integration-badge badge-connected">
              {routines.length} Routines Ready
            </span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Pre-defined multi-step workflows that can be executed on-demand with automated
              parameter interpolation and safety policy evaluation.
            </p>

            <div className="routines-list">
              {routines.map((routine) => (
                <div key={routine.id} className="routine-row-item">
                  <div className="routine-info">
                    <span className="routine-name">{routine.name}</span>
                    <span className="routine-desc">{routine.description}</span>
                    <div className="routine-meta">
                      <span className="step-count">{routine.steps.length} steps</span>
                      {routine.parameters.length > 0 && (
                        <span className="param-count">
                          Parameters: {routine.parameters.map((p) => p.name).join(', ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="routine-action">
                    <button
                      type="button"
                      className="run-routine-btn"
                      disabled={runningRoutineId === routine.id}
                      onClick={() => void handleRunRoutine(routine.id)}
                    >
                      {runningRoutineId === routine.id ? '⚡ Running...' : '▶ Execute Routine'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {routineReport && (
              <div className="routine-report-box">
                <div className="report-header">
                  <span className="report-title">Latest Execution Report:</span>
                  <span className={`status-pill status-${routineReport.status}`}>
                    {routineReport.status.toUpperCase()}
                  </span>
                </div>
                <div className="report-goal">{routineReport.goal}</div>
                <div className="report-steps">
                  {routineReport.steps.map((st) => (
                    <div key={st.id} className="report-step-item">
                      <span className="step-tool">{st.toolName}</span>
                      <span className={`step-badge badge-${st.status}`}>{st.status}</span>
                      {st.error && <span className="step-err">{st.error}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Card 5: Proactive Scheduled Automations & Daemon (ADR-035) */}
        <section className="integration-card full-width-card" aria-label="Scheduled Automations">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">⏰</span>
              <div>
                <h3 className="card-title">Scheduled Automations & Proactive Daemon</h3>
                <span className="card-subtitle">ADR-035 Recurring Multi-Step Job Dispatcher</span>
              </div>
            </div>
            <span className="integration-badge badge-connected">
              {schedules.filter((s) => s.enabled).length} Active Schedules
            </span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Autonomously evaluates periodic intervals and time-based schedules in the background.
              If any workflow step encounters a <code>YELLOW</code> or <code>RED</code> policy gate,
              it strictly pauses execution and queues an item in the Approvals Queue.
            </p>

            {/* Create Schedule Form */}
            <form onSubmit={handleCreateSchedule} className="schedule-create-form">
              <div className="form-row-group">
                <div className="form-field-group">
                  <label htmlFor="sched-routine-select" className="form-label">
                    Routine Blueprint
                  </label>
                  <select
                    id="sched-routine-select"
                    value={newScheduleRoutineId}
                    onChange={(e) => setNewScheduleRoutineId(e.target.value)}
                    className="schedule-select"
                  >
                    {routines.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-field-group">
                  <label htmlFor="sched-cron-input" className="form-label">
                    Schedule (Interval or Cron)
                  </label>
                  <input
                    id="sched-cron-input"
                    type="text"
                    placeholder="e.g. every 30m, every 1h, 0 8 * * *"
                    value={newScheduleCron}
                    onChange={(e) => setNewScheduleCron(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-field-group">
                  <label htmlFor="sched-name-input" className="form-label">
                    Schedule Label (Optional)
                  </label>
                  <input
                    id="sched-name-input"
                    type="text"
                    placeholder="e.g. Daily Morning Digest"
                    value={newScheduleName}
                    onChange={(e) => setNewScheduleName(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-button-group">
                  <button type="submit" className="add-schedule-btn">
                    + Add Schedule
                  </button>
                </div>
              </div>
            </form>

            {/* Schedules List */}
            <div className="schedules-list">
              {schedules.length === 0 ? (
                <div className="empty-schedules-placeholder">
                  No automated schedules active. Select a routine above and configure an interval.
                </div>
              ) : (
                schedules.map((sched) => (
                  <div key={sched.id} className="schedule-row-item">
                    <div className="schedule-identity">
                      <div className="schedule-title-line">
                        <span className="sched-name">{sched.name}</span>
                        <span className="sched-cron-badge">{sched.scheduleCron}</span>
                        <span
                          className={`sched-status-badge ${sched.enabled ? 'sched-active' : 'sched-paused'}`}
                        >
                          {sched.enabled ? 'ENABLED' : 'PAUSED'}
                        </span>
                      </div>
                      <div className="sched-meta-line">
                        {sched.nextRunAt && (
                          <span>Next Run: {new Date(sched.nextRunAt).toLocaleTimeString()}</span>
                        )}
                        {sched.lastRunAt && (
                          <span>
                            Last: {new Date(sched.lastRunAt).toLocaleTimeString()} (
                            {sched.lastRunStatus || 'none'})
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="schedule-actions-group">
                      <button
                        type="button"
                        className="schedule-action-btn"
                        onClick={() => void handleToggleSchedule(sched)}
                      >
                        {sched.enabled ? '⏸ Pause' : '▶ Resume'}
                      </button>
                      <button
                        type="button"
                        className="schedule-action-btn run-now"
                        disabled={runningRoutineId === sched.id}
                        onClick={() => void handleRunScheduledRoutineNow(sched.id)}
                      >
                        {runningRoutineId === sched.id ? '⚡ Running...' : '▶ Run Now'}
                      </button>
                      <button
                        type="button"
                        className="schedule-action-btn delete"
                        onClick={() => void handleDeleteSchedule(sched.id)}
                      >
                        🗑️ Delete
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Card 6: Social, Developer & Content Operations (ADR-036) */}
        <section className="integration-card full-width-card" aria-label="Content Operations">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">📝</span>
              <div>
                <h3 className="card-title">Social, Developer & Content Operations</h3>
                <span className="card-subtitle">
                  ADR-036 Release Notes, Issues & Safe Content Publishing
                </span>
              </div>
            </div>
            <span className="integration-badge badge-connected">{drafts.length} Drafts Stored</span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Draft structured changelogs, release notes, and social announcements. Formats and
              validates markdown previews locally; any publication to external platforms is strictly{' '}
              <code>RED</code>-gated.
            </p>

            {publishNotice && (
              <div className="integrations-alert notice-banner">
                <span className="alert-icon">⚖️</span>
                <span>{publishNotice}</span>
              </div>
            )}

            {/* Create Draft Form */}
            <form onSubmit={handleCreateDraft} className="schedule-create-form">
              <div className="form-row-group">
                <div className="form-field-group">
                  <label htmlFor="draft-title-input" className="form-label">
                    Draft Title
                  </label>
                  <input
                    id="draft-title-input"
                    type="text"
                    placeholder="e.g. Release v2.0 - Core Engine Highlights"
                    value={newDraftTitle}
                    onChange={(e) => setNewDraftTitle(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-field-group">
                  <label htmlFor="draft-platform-select" className="form-label">
                    Destination Platform
                  </label>
                  <select
                    id="draft-platform-select"
                    value={newDraftPlatform}
                    onChange={(e) => setNewDraftPlatform(e.target.value as ContentPlatform)}
                    className="schedule-select"
                  >
                    <option value="github_release">GitHub Release</option>
                    <option value="github_issue">GitHub Issue / Discussion</option>
                    <option value="webhook">Internal Webhook Broadcast</option>
                    <option value="social_digest">Short-form Social Digest</option>
                  </select>
                </div>

                <div className="form-field-group full-width-input">
                  <label htmlFor="draft-content-textarea" className="form-label">
                    Markdown Content
                  </label>
                  <textarea
                    id="draft-content-textarea"
                    rows={3}
                    placeholder="Enter markdown changelog, release notes, or summary body..."
                    value={newDraftContent}
                    onChange={(e) => setNewDraftContent(e.target.value)}
                    className="draft-textarea"
                  />
                </div>

                <div className="form-button-group">
                  <button type="submit" className="add-schedule-btn">
                    + Save Draft
                  </button>
                </div>
              </div>
            </form>

            {/* Preview Box */}
            {selectedPreview && (
              <div className="content-preview-box">
                <div className="preview-header">
                  <span className="preview-title">
                    Markdown Preview ({selectedPreview.targetPlatform})
                  </span>
                  <div className="preview-metrics">
                    <span>{selectedPreview.characterCount} chars</span>
                    <span>{selectedPreview.wordCount} words</span>
                    <button
                      type="button"
                      className="preview-close-btn"
                      onClick={() => setSelectedPreview(null)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {selectedPreview.warnings.length > 0 && (
                  <div className="preview-warnings">
                    {selectedPreview.warnings.map((w, idx) => (
                      <span key={idx} className="warning-text">
                        ⚠️ {w}
                      </span>
                    ))}
                  </div>
                )}
                <pre className="preview-rendered-pre">{selectedPreview.renderedMarkdown}</pre>
              </div>
            )}

            {/* Drafts List */}
            <div className="schedules-list">
              {drafts.length === 0 ? (
                <div className="empty-schedules-placeholder">
                  No content drafts created yet. Compose your first release note or summary above.
                </div>
              ) : (
                drafts.map((d) => (
                  <div key={d.id} className="schedule-row-item">
                    <div className="schedule-identity">
                      <div className="schedule-title-line">
                        <span className="sched-name">{d.title}</span>
                        <span className="sched-cron-badge">{d.targetPlatform}</span>
                        <span
                          className={`sched-status-badge ${
                            d.status === 'published'
                              ? 'sched-active'
                              : d.status === 'previewed'
                                ? 'badge-previewed'
                                : 'sched-paused'
                          }`}
                        >
                          {d.status.toUpperCase()}
                        </span>
                      </div>
                      <div className="sched-meta-line">
                        <span>Created: {new Date(d.createdAt).toLocaleTimeString()}</span>
                        {d.publishedUrl && (
                          <span className="published-url-link">URL: {d.publishedUrl}</span>
                        )}
                      </div>
                    </div>

                    <div className="schedule-actions-group">
                      <button
                        type="button"
                        className="schedule-action-btn"
                        onClick={() => void handlePreviewDraft(d.id)}
                      >
                        👁 Preview
                      </button>
                      {d.status !== 'published' && (
                        <button
                          type="button"
                          className="schedule-action-btn run-now"
                          onClick={() => void handlePublishDraft(d.id)}
                        >
                          🚀 Publish (RED)
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Card 7: Consented Client Workflows & CRM Engine (ADR-037) */}
        <section className="integration-card full-width-card" aria-label="Client Workflows & CRM">
          <div className="card-top">
            <div className="card-identity">
              <span className="card-icon">🤝</span>
              <div>
                <h3 className="card-title">Client Workflows & CRM Engine</h3>
                <span className="card-subtitle">
                  ADR-037 Consented CRM Relationships, Timeline Tracking & Reporting
                </span>
              </div>
            </div>
            <span className="integration-badge badge-connected">
              {clients.length} Clients Tracked
            </span>
          </div>

          <div className="card-body-content">
            <p className="card-description">
              Manage client records, track meeting/call timelines, and compile progress reports with
              strict data minimization. Status reports are local <code>GREEN</code>; interaction
              logging is <code>YELLOW</code>; stage/profile updates require <code>RED</code>{' '}
              authorization.
            </p>

            {crmNotice && (
              <div className="integrations-alert notice-banner">
                <span className="alert-icon">⚖️</span>
                <span>{crmNotice}</span>
              </div>
            )}

            {/* Create Client Form */}
            <form onSubmit={handleCreateClient} className="schedule-create-form">
              <div className="form-row-group">
                <div className="form-field-group">
                  <label htmlFor="client-name-input" className="form-label">
                    Client Name
                  </label>
                  <input
                    id="client-name-input"
                    type="text"
                    placeholder="e.g. Sarah Connor"
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-field-group">
                  <label htmlFor="client-company-input" className="form-label">
                    Company / Account
                  </label>
                  <input
                    id="client-company-input"
                    type="text"
                    placeholder="e.g. Resistance Tech"
                    value={newClientCompany}
                    onChange={(e) => setNewClientCompany(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-field-group">
                  <label htmlFor="client-email-input" className="form-label">
                    Primary Email
                  </label>
                  <input
                    id="client-email-input"
                    type="email"
                    placeholder="sarah@resistance.internal"
                    value={newClientEmail}
                    onChange={(e) => setNewClientEmail(e.target.value)}
                    className="schedule-input"
                  />
                </div>

                <div className="form-field-group">
                  <label htmlFor="client-stage-select" className="form-label">
                    Stage
                  </label>
                  <select
                    id="client-stage-select"
                    value={newClientStage}
                    onChange={(e) => setNewClientStage(e.target.value as ClientLifecycleStage)}
                    className="schedule-select"
                  >
                    <option value="lead">Lead</option>
                    <option value="active">Active</option>
                    <option value="on_hold">On Hold</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>

                <div className="form-button-group">
                  <button type="submit" className="add-schedule-btn">
                    + Add Client
                  </button>
                </div>
              </div>
            </form>

            {/* Client Report Box */}
            {selectedClientReport && (
              <div className="content-preview-box">
                <div className="preview-header">
                  <span className="preview-title">
                    Client Report: {selectedClientReport.clientName} ({selectedClientReport.company}
                    )
                  </span>
                  <div className="preview-metrics">
                    <span>{selectedClientReport.interactionCount} interactions</span>
                    <button
                      type="button"
                      className="preview-close-btn"
                      onClick={() => setSelectedClientReport(null)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
                <pre className="preview-rendered-pre">{selectedClientReport.summaryMarkdown}</pre>
              </div>
            )}

            {/* Clients List */}
            <div className="schedules-list">
              {clients.length === 0 ? (
                <div className="empty-schedules-placeholder">
                  No client records tracked yet. Add your first client account above.
                </div>
              ) : (
                clients.map((c) => (
                  <div key={c.id} className="schedule-row-item">
                    <div className="schedule-identity">
                      <div className="schedule-title-line">
                        <span className="sched-name">{c.name}</span>
                        <span className="sched-cron-badge">{c.company}</span>
                        <span
                          className={`sched-status-badge ${
                            c.stage === 'active'
                              ? 'sched-active'
                              : c.stage === 'lead'
                                ? 'badge-previewed'
                                : 'sched-paused'
                          }`}
                        >
                          {c.stage.toUpperCase()}
                        </span>
                      </div>
                      <div className="sched-meta-line">
                        <span>Email: {c.primaryEmail}</span>
                        {c.phone && <span>Phone: {c.phone}</span>}
                        {c.tags && c.tags.length > 0 && <span>Tags: {c.tags.join(', ')}</span>}
                      </div>
                    </div>

                    <div className="schedule-actions-group">
                      <button
                        type="button"
                        className="schedule-action-btn"
                        onClick={() => void handleGenerateReport(c.id)}
                      >
                        📊 Report
                      </button>
                      <button
                        type="button"
                        className="schedule-action-btn"
                        onClick={() => void handleLogNote(c.id)}
                      >
                        📝 Log Note (YELLOW)
                      </button>
                      {c.stage !== 'active' && (
                        <button
                          type="button"
                          className="schedule-action-btn run-now"
                          onClick={() => void handlePromoteClient(c.id)}
                        >
                          ⭐ Activate (RED)
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
