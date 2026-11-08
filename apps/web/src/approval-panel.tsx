import { useEffect, useState } from 'react';
import type {
  ApprovalRequest,
  ApprovalResponse,
  PendingInvocation,
  PendingInvocationList,
  UntrustedWebContentV1
} from '@ultron/contracts';

interface Props {
  isEmergencyStopped?: boolean;
}

function isWebEnvelope(data: unknown): data is UntrustedWebContentV1 {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>)['untrusted'] === true &&
    typeof (data as Record<string, unknown>)['requestedUrl'] === 'string'
  );
}

export function ApprovalPanel({ isEmergencyStopped }: Props) {
  const [invocations, setInvocations] = useState<PendingInvocation[]>([]);
  const [loading, setLoading] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [decisionResults, setDecisionResults] = useState<Record<string, ApprovalResponse>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchApprovals = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/approvals');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as PendingInvocationList;
      setInvocations(data.invocations);
      setErrorMessage(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to fetch pending approvals');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchApprovals();
    const interval = setInterval(() => {
      void fetchApprovals();
    }, 4000);
    return () => clearInterval(interval);
  }, []);

  const handleDecision = async (inv: PendingInvocation, action: 'approve' | 'reject') => {
    setDecidingId(inv.invocationId);
    setErrorMessage(null);

    const body: ApprovalRequest = {
      invocationId: inv.invocationId,
      toolId: inv.toolId,
      arguments: inv.arguments
    };

    try {
      const res = await fetch('/api/v1/approvals', {
        method: action === 'approve' ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const data = (await res.json()) as ApprovalResponse | { error?: { message: string } };

      if (!res.ok) {
        const errorDetail = 'error' in data ? data.error?.message : `HTTP ${res.status}`;
        throw new Error(errorDetail ?? 'Approval decision failed');
      }

      setDecisionResults((prev) => ({
        ...prev,
        [inv.invocationId]: data as ApprovalResponse
      }));

      // Refresh list to show updated pending items
      await fetchApprovals();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <div className="panel approval-panel">
      <div className="panel-header">
        <h2>Action Approval Queue</h2>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void fetchApprovals()}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : '↻ Refresh'}
        </button>
      </div>

      {isEmergencyStopped && (
        <div className="alert alert-danger">
          ⚠️ Emergency Stop is ACTIVE. All approval requests will be refused (HTTP 423) until the
          stop is cleared.
        </div>
      )}

      {errorMessage && <div className="alert alert-error">{errorMessage}</div>}

      {invocations.length === 0 ? (
        <div className="empty-state">
          <p>No tool invocations awaiting approval.</p>
          <small>
            YELLOW and RED risk actions proposed by the model will appear here for review.
          </small>
        </div>
      ) : (
        <div className="approval-list">
          {invocations.map((inv) => {
            const isPending = inv.status === 'pending';
            const isDeciding = decidingId === inv.invocationId;
            const pastResult = decisionResults[inv.invocationId];
            const isBrowserTool = inv.toolId === 'browser.open';

            return (
              <div key={inv.invocationId} className={`card approval-card status-${inv.status}`}>
                <div className="card-header">
                  <span className={`badge ${isBrowserTool ? 'badge-danger' : 'badge-warning'}`}>
                    Tool: {inv.toolId}
                  </span>
                  {isBrowserTool && (
                    <span
                      className="badge badge-warning"
                      title="Container sandbox with --network none"
                    >
                      🛡️ Container Sandbox Confined
                    </span>
                  )}
                  <span className="badge badge-neutral">Status: {inv.status}</span>
                  <span className="timestamp">
                    Expires: {new Date(inv.expiresAt).toLocaleTimeString()}
                  </span>
                </div>

                <div className="card-body">
                  <div className="meta-row">
                    <strong>Invocation ID:</strong> <code>{inv.invocationId}</code>
                  </div>
                  <div className="meta-row">
                    <strong>Argument Fingerprint:</strong>{' '}
                    <code title={inv.argumentsFingerprint}>
                      {inv.argumentsFingerprint.substring(0, 16)}…
                    </code>
                  </div>

                  {isBrowserTool && typeof inv.arguments['url'] === 'string' && (
                    <div
                      className="url-preview-box"
                      style={{
                        margin: '8px 0',
                        padding: '10px',
                        background: '#141416',
                        border: '1px solid #ffaa0044',
                        borderRadius: '6px'
                      }}
                    >
                      <div
                        style={{
                          color: '#ffaa00',
                          fontWeight: 600,
                          fontSize: '0.85rem',
                          marginBottom: '4px'
                        }}
                      >
                        🌐 Target Public Web Destination:
                      </div>
                      <code style={{ color: '#58a6ff', wordBreak: 'break-all' }}>
                        {String(inv.arguments['url'])}
                      </code>
                      <div style={{ fontSize: '0.75rem', color: '#8b949e', marginTop: '6px' }}>
                        Policy: Pinned public IP only; executed offline in read-only sandbox
                        container (UID 10001, no network).
                      </div>
                    </div>
                  )}

                  <div className="arguments-section">
                    <strong>Proposed Parameters:</strong>
                    <pre className="code-block">{JSON.stringify(inv.arguments, null, 2)}</pre>
                  </div>

                  {pastResult && (
                    <div className="decision-result">
                      <strong>Execution Outcome ({pastResult.status}):</strong>
                      {pastResult.toolResult ? (
                        <div className={`result-box success-${pastResult.toolResult.success}`}>
                          <span>
                            {pastResult.toolResult.success ? '✅ Succeeded' : '❌ Failed'}:
                          </span>

                          {isWebEnvelope(pastResult.toolResult.data) ? (
                            <div
                              className="web-envelope-display"
                              style={{
                                marginTop: '8px',
                                padding: '10px',
                                background: '#0d1117',
                                borderRadius: '6px',
                                border: '1px solid #30363d'
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '8px',
                                  marginBottom: '6px'
                                }}
                              >
                                <span className="badge badge-danger">Untrusted Web Content</span>
                                <span style={{ color: '#c9d1d9', fontWeight: 600 }}>
                                  {pastResult.toolResult.data.title || '(No Title)'}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: '0.8rem',
                                  color: '#8b949e',
                                  marginBottom: '6px'
                                }}
                              >
                                Final URL: <code>{pastResult.toolResult.data.finalUrl}</code>
                              </div>
                              <div
                                style={{
                                  maxHeight: '140px',
                                  overflowY: 'auto',
                                  background: '#161b22',
                                  padding: '8px',
                                  borderRadius: '4px',
                                  fontSize: '0.85rem',
                                  color: '#e6edf3',
                                  whiteSpace: 'pre-wrap'
                                }}
                              >
                                {pastResult.toolResult.data.text || '(Empty text content)'}
                              </div>
                              {pastResult.toolResult.data.links.length > 0 && (
                                <div
                                  style={{ marginTop: '8px', fontSize: '0.8rem', color: '#8b949e' }}
                                >
                                  Verified Links: {pastResult.toolResult.data.links.length}{' '}
                                  discovered candidates
                                </div>
                              )}
                            </div>
                          ) : (
                            <pre className="code-block">
                              {JSON.stringify(
                                pastResult.toolResult.data ?? pastResult.toolResult.errorMessage,
                                null,
                                2
                              )}
                            </pre>
                          )}
                        </div>
                      ) : (
                        <p>Invocation was rejected and will never execute.</p>
                      )}
                    </div>
                  )}
                </div>

                {isPending && (
                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={isDeciding || isEmergencyStopped}
                      onClick={() => void handleDecision(inv, 'approve')}
                    >
                      {isDeciding ? 'Executing…' : '✓ Approve & Run Once'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={isDeciding}
                      onClick={() => void handleDecision(inv, 'reject')}
                    >
                      {isDeciding ? 'Rejecting…' : '✗ Reject Action'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {Object.keys(decisionResults).length > 0 && (
        <div className="recent-decisions-section" style={{ marginTop: '1.75rem' }}>
          <h3
            style={{
              color: '#94a3b8',
              fontSize: '0.9rem',
              marginBottom: '0.75rem',
              textTransform: 'uppercase',
              letterSpacing: '0.05em'
            }}
          >
            Recent Execution Results
          </h3>
          <div className="approval-list">
            {Object.entries(decisionResults).map(([id, res]) => (
              <div
                key={id}
                className="card approval-card"
                style={{ borderColor: 'rgba(34, 197, 94, 0.4)' }}
              >
                <div className="card-header">
                  <span className="badge badge-success">✓ Executed: {res.toolId}</span>
                  <span className="timestamp">ID: {id}</span>
                </div>
                <div className="card-body">
                  <div className="meta-row">
                    <strong>Status:</strong>
                    <span style={{ color: '#22c55e', fontWeight: 600 }}>Executed Successfully</span>
                  </div>
                  {res.toolResult && (
                    <div className="meta-row">
                      <strong>Tool Output:</strong>
                      <pre className="tool-json-preview" style={{ maxHeight: '200px', overflowY: 'auto' }}>
                        {JSON.stringify(res.toolResult.data ?? res.toolResult, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
