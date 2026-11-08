import { useEffect, useState } from 'react';
import type {
  AuditVerificationReport,
  ToolAuditEvent,
  ApprovalAuditEvent
} from '@ultron/contracts';

type EventFilter = 'all' | 'tools' | 'approvals';

export function AuditPanel() {
  const [report, setReport] = useState<AuditVerificationReport | null>(null);
  const [toolEvents, setToolEvents] = useState<ToolAuditEvent[]>([]);
  const [approvalEvents, setApprovalEvents] = useState<ApprovalAuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live streaming / auto-refresh toggle
  const [isLiveStreaming, setIsLiveStreaming] = useState(true);

  // Filters
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Selected event for deep inspection
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const verifyAudit = async (showLoading = true) => {
    if (showLoading) setLoading(true);
    setError(null);
    try {
      const [verRes, toolRes, appRes] = await Promise.all([
        fetch('/api/v1/audit/verify'),
        fetch('/api/v1/audit/events'),
        fetch('/api/v1/audit/approvals')
      ]);

      if (!verRes.ok) throw new Error(`Verify failed (HTTP ${verRes.status})`);
      const verData = (await verRes.json()) as AuditVerificationReport;
      setReport(verData);

      if (toolRes.ok) {
        const toolData = (await toolRes.json()) as { events: ToolAuditEvent[] };
        setToolEvents(toolData.events.slice(-50).reverse());
      }

      if (appRes.ok) {
        const appData = (await appRes.json()) as { approvalEvents: ApprovalAuditEvent[] };
        setApprovalEvents(appData.approvalEvents.slice(-50).reverse());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audit verification failed');
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  useEffect(() => {
    void verifyAudit(true);
  }, []);

  // Polling stream effect
  useEffect(() => {
    if (!isLiveStreaming) return;
    const interval = setInterval(() => {
      void verifyAudit(false);
    }, 2500);
    return () => clearInterval(interval);
  }, [isLiveStreaming]);

  // Filtered Tool Events
  const filteredTools = toolEvents.filter((e) => {
    if (searchTerm.trim() === '') return true;
    const term = searchTerm.toLowerCase();
    return (
      e.toolId.toLowerCase().includes(term) ||
      e.invocationId.toLowerCase().includes(term) ||
      e.eventHash.toLowerCase().includes(term)
    );
  });

  // Filtered Approval Events
  const filteredApprovals = approvalEvents.filter((a) => {
    if (searchTerm.trim() === '') return true;
    const term = searchTerm.toLowerCase();
    return (
      a.toolId.toLowerCase().includes(term) ||
      a.invocationId.toLowerCase().includes(term) ||
      a.eventHash.toLowerCase().includes(term)
    );
  });

  const selectedEvent =
    toolEvents.find((e) => e.eventId === selectedEventId) ||
    approvalEvents.find((a) => a.eventId === selectedEventId);

  return (
    <div className="panel audit-panel">
      <div className="panel-header">
        <div className="audit-header-title">
          <h2>Cryptographic Audit Integrity</h2>
          <span className="audit-header-sub">Immutable append-only SHA-256 HMAC hash chains</span>
        </div>
        <div className="audit-header-actions">
          <button
            type="button"
            className={`btn btn-sm ${isLiveStreaming ? 'btn-live-active' : 'btn-secondary'}`}
            onClick={() => setIsLiveStreaming((prev) => !prev)}
            title="Toggle automatic 2.5s live polling"
          >
            <span className={`live-pulse-dot ${isLiveStreaming ? 'pulsing' : ''}`} />
            {isLiveStreaming ? '⚡ Live Stream (2.5s)' : '⏸️ Polling Paused'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void verifyAudit(true)}
            disabled={loading}
          >
            {loading ? 'Verifying…' : '🛡️ Re-Verify Chains'}
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {/* 1. Cryptographic HMAC Anchor Cards */}
      {report && (
        <div className="audit-verification-cards">
          <div className={`card verify-card ${report.events.valid ? 'is-valid' : 'is-invalid'}`}>
            <div className="card-top-row">
              <h3>Tool Execution Chain</h3>
              <span className="chain-length-badge">{toolEvents.length} events logged</span>
            </div>
            <div className="verification-badge">
              {report.events.valid ? (
                <>
                  <span className="badge-shield">🛡️</span>
                  <span>HMAC-SHA256 ANCHOR INTACT (Valid to Head)</span>
                </>
              ) : (
                <>
                  <span className="badge-shield">❌</span>
                  <span>CHAIN INTEGRITY COMPROMISED</span>
                </>
              )}
            </div>
            {!report.events.valid && (
              <p className="verify-reason">
                Broken at index: {report.events.brokenAtIndex ?? 'unknown'} — {report.events.reason}
              </p>
            )}
          </div>

          <div
            className={`card verify-card ${report.approvalEvents.valid ? 'is-valid' : 'is-invalid'}`}
          >
            <div className="card-top-row">
              <h3>Approval Decisions Chain</h3>
              <span className="chain-length-badge">{approvalEvents.length} events logged</span>
            </div>
            <div className="verification-badge">
              {report.approvalEvents.valid ? (
                <>
                  <span className="badge-shield">🛡️</span>
                  <span>HMAC-SHA256 ANCHOR INTACT (Valid to Head)</span>
                </>
              ) : (
                <>
                  <span className="badge-shield">❌</span>
                  <span>CHAIN INTEGRITY COMPROMISED</span>
                </>
              )}
            </div>
            {!report.approvalEvents.valid && (
              <p className="verify-reason">
                Broken at index: {report.approvalEvents.brokenAtIndex ?? 'unknown'} —{' '}
                {report.approvalEvents.reason}
              </p>
            )}
          </div>
        </div>
      )}

      {/* 2. Filter & Search Controls */}
      <div className="audit-filter-bar">
        <div className="filter-chips">
          <button
            type="button"
            className={`filter-chip ${eventFilter === 'all' ? 'active' : ''}`}
            onClick={() => setEventFilter('all')}
          >
            All Events ({toolEvents.length + approvalEvents.length})
          </button>
          <button
            type="button"
            className={`filter-chip ${eventFilter === 'tools' ? 'active' : ''}`}
            onClick={() => setEventFilter('tools')}
          >
            Tool Executions ({toolEvents.length})
          </button>
          <button
            type="button"
            className={`filter-chip ${eventFilter === 'approvals' ? 'active' : ''}`}
            onClick={() => setEventFilter('approvals')}
          >
            Approval Decisions ({approvalEvents.length})
          </button>
        </div>

        <div className="audit-search-box">
          <input
            type="text"
            className="audit-search-input"
            placeholder="Search by tool ID, invocation ID, or hash..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          {searchTerm && (
            <button type="button" className="search-clear-btn" onClick={() => setSearchTerm('')}>
              ✕
            </button>
          )}
        </div>
      </div>

      {/* 3. Event Tables & Inspector Layout */}
      <div className="audit-workspace-layout">
        <div className="audit-events-stream">
          {(eventFilter === 'all' || eventFilter === 'tools') && (
            <div className="audit-table-section">
              <div className="table-section-header">
                <h3>Tool Execution Events</h3>
                <span className="table-count-sub">{filteredTools.length} matching</span>
              </div>
              {filteredTools.length === 0 ? (
                <p className="empty-text">No tool events matching criteria.</p>
              ) : (
                <div className="event-table-wrapper">
                  <table className="audit-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Tool</th>
                        <th>Risk</th>
                        <th>Policy</th>
                        <th>State</th>
                        <th>Hash</th>
                        <th>Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTools.map((e) => (
                        <tr
                          key={e.eventId}
                          className={selectedEventId === e.eventId ? 'row-selected' : ''}
                          onClick={() => setSelectedEventId(e.eventId)}
                        >
                          <td>{new Date(e.timestampUtc).toLocaleTimeString()}</td>
                          <td>
                            <code>{e.toolId}</code>
                          </td>
                          <td>
                            <span
                              className={`badge badge-risk-${e.riskClassification || 'unknown'}`}
                            >
                              {e.riskClassification || 'unknown'}
                            </span>
                          </td>
                          <td>
                            <span
                              className={`policy-tag decision-${(e.policyDecision || 'unknown').toLowerCase()}`}
                            >
                              {e.policyDecision || 'unknown'}
                            </span>
                          </td>
                          <td>
                            <code>{e.executionState || 'unknown'}</code>
                          </td>
                          <td>
                            <code className="hash-code" title={e.eventHash}>
                              {e.eventHash.substring(0, 10)}…
                            </code>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn-inspect"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setSelectedEventId(e.eventId);
                              }}
                            >
                              Details →
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {(eventFilter === 'all' || eventFilter === 'approvals') && (
            <div className="audit-table-section">
              <div className="table-section-header">
                <h3>Approval Decision Events</h3>
                <span className="table-count-sub">{filteredApprovals.length} matching</span>
              </div>
              {filteredApprovals.length === 0 ? (
                <p className="empty-text">No approval events matching criteria.</p>
              ) : (
                <div className="event-table-wrapper">
                  <table className="audit-table">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Tool</th>
                        <th>Decision</th>
                        <th>Invocation ID</th>
                        <th>Hash</th>
                        <th>Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredApprovals.map((a) => (
                        <tr
                          key={a.eventId}
                          className={selectedEventId === a.eventId ? 'row-selected' : ''}
                          onClick={() => setSelectedEventId(a.eventId)}
                        >
                          <td>{new Date(a.timestampUtc).toLocaleTimeString()}</td>
                          <td>
                            <code>{a.toolId}</code>
                          </td>
                          <td>
                            <span className={`badge badge-decision-${a.decision}`}>
                              {a.decision}
                            </span>
                          </td>
                          <td>
                            <code>{a.invocationId.substring(0, 8)}…</code>
                          </td>
                          <td>
                            <code className="hash-code" title={a.eventHash}>
                              {a.eventHash.substring(0, 10)}…
                            </code>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn-inspect"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setSelectedEventId(a.eventId);
                              }}
                            >
                              Details →
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 4. Event Deep Inspector Drawer */}
        {selectedEvent && (
          <aside className="audit-inspector-drawer">
            <div className="drawer-header">
              <div className="drawer-title-row">
                <span className="drawer-icon">🔍</span>
                <h4>Cryptographic Event Inspector</h4>
              </div>
              <button
                type="button"
                className="drawer-close-btn"
                onClick={() => setSelectedEventId(null)}
              >
                ✕
              </button>
            </div>

            <div className="drawer-body">
              <div className="drawer-field">
                <label>Event ID:</label>
                <code>{selectedEvent.eventId}</code>
              </div>
              <div className="drawer-field">
                <label>Timestamp (UTC):</label>
                <span>{selectedEvent.timestampUtc}</span>
              </div>
              <div className="drawer-field">
                <label>Tool ID:</label>
                <code>{selectedEvent.toolId}</code>
              </div>
              {selectedEvent.target && (
                <div className="drawer-field">
                  <label>Target:</label>
                  <code>{selectedEvent.target}</code>
                </div>
              )}
              <div className="drawer-field">
                <label>Invocation ID:</label>
                <code>{selectedEvent.invocationId}</code>
              </div>

              <div className="drawer-hash-card">
                <div className="hash-card-title">HMAC-SHA256 Proof</div>
                <div className="hash-item">
                  <span className="hash-label">Current Node Hash:</span>
                  <code className="full-hash">{selectedEvent.eventHash}</code>
                </div>
                <div className="hash-item">
                  <span className="hash-label">Previous Node Hash (Link):</span>
                  <code className="full-hash">
                    {selectedEvent.previousEventHash || '(Genesis Node)'}
                  </code>
                </div>
              </div>

              <div className="drawer-json-section">
                <label>Full Verified Record:</label>
                <pre className="audit-json-box">{JSON.stringify(selectedEvent, null, 2)}</pre>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
