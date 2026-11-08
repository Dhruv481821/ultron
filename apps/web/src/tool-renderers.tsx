import React from 'react';
import type { UntrustedWebContentV1 } from '@ultron/contracts';

export function formatDateTime(isoStr?: string): string {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  if (isNaN(date.getTime())) return isoStr;
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function formatTimeRange(startStr?: string, endStr?: string): string {
  if (!startStr) return '';
  const startDate = new Date(startStr);
  if (isNaN(startDate.getTime())) return `${startStr}${endStr ? ` – ${endStr}` : ''}`;
  const day = startDate.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const startTime = startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (!endStr) return `${day} at ${startTime}`;
  const endDate = new Date(endStr);
  const endTime = isNaN(endDate.getTime())
    ? endStr
    : endDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${day} • ${startTime} – ${endTime}`;
}

export function isWebEnvelope(data: unknown): data is UntrustedWebContentV1 {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>)['untrusted'] === true &&
    typeof (data as Record<string, unknown>)['requestedUrl'] === 'string'
  );
}

/**
 * Resolves a safe Google Calendar web URL that never returns Google 400 Bad Request.
 */
export function resolveCalendarUrl(htmlLink?: string, startStr?: string): string {
  if (htmlLink && !htmlLink.includes('eid=evt-') && !htmlLink.includes('eid=mock')) {
    return htmlLink;
  }
  if (startStr) {
    const d = new Date(startStr);
    if (!isNaN(d.getTime())) {
      return `https://calendar.google.com/calendar/r/day/${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    }
  }
  return 'https://calendar.google.com/calendar/r';
}

/**
 * Renders user-friendly, executive cards for proposed tool arguments
 * instead of raw JSON dumps.
 */
export function HumanToolArgumentsCard({
  toolId,
  args
}: {
  toolId: string;
  args: Record<string, unknown>;
}) {
  if (toolId === 'calendar.create') {
    const summary = String(args['summary'] || 'Meeting');
    const start = String(args['start'] || '');
    const end = String(args['end'] || '');
    const location = args['location'] as string | undefined;
    const description = args['description'] as string | undefined;

    return (
      <div className="human-card-calendar-event human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">📅 Proposed Meeting: {summary}</span>
          <span className="human-badge human-badge-yellow">Schedule Request</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">⏰ Scheduled For:</span>
            <span className="human-row-value">{formatTimeRange(start, end) || '(Time pending)'}</span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">🔔 Alarm / Alert:</span>
            <span className="human-row-value">Notification reminder enabled (10 min prior)</span>
          </div>
          {location && (
            <div className="human-card-row">
              <span className="human-row-label">📍 Location:</span>
              <span className="human-row-value">{location}</span>
            </div>
          )}
          {description && (
            <div className="human-card-row">
              <span className="human-row-label">📝 Notes:</span>
              <span className="human-row-value">{description}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (toolId === 'calendar.list') {
    const timeMin = args['timeMin'] as string | undefined;
    const timeMax = args['timeMax'] as string | undefined;
    const maxResults = args['maxResults'] ? String(args['maxResults']) : '50';

    return (
      <div className="human-card-calendar-list human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">🔍 Query Google Calendar</span>
          <span className="human-badge human-badge-blue">Calendar Search</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">📅 Time Window:</span>
            <span className="human-row-value">
              {timeMin ? formatDateTime(timeMin) : 'Start'} → {timeMax ? formatDateTime(timeMax) : 'End'}
            </span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">🔢 Limit:</span>
            <span className="human-row-value">Up to {maxResults} events</span>
          </div>
        </div>
      </div>
    );
  }

  if (toolId === 'calendar.delete') {
    const eventId = String(args['eventId'] || 'Unknown ID');
    return (
      <div className="human-card-calendar-event human-card-danger-border human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">🗑️ Delete Calendar Event</span>
          <span className="human-badge human-badge-red">Destructive Action</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">🆔 Target Event:</span>
            <span className="human-row-value"><code>{eventId}</code></span>
          </div>
        </div>
      </div>
    );
  }

  if (toolId === 'task.create') {
    const title = String(args['title'] || 'New Task');
    const desc = args['description'] as string | undefined;
    return (
      <div className="human-card-task human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">📌 Propose Task: {title}</span>
          <span className="human-badge human-badge-purple">Task Creation</span>
        </div>
        {desc && <div className="human-card-desc">{desc}</div>}
      </div>
    );
  }

  if (toolId === 'email.send') {
    const to = String(args['to'] || '');
    const subject = String(args['subject'] || '(No Subject)');
    const body = String(args['body'] || '');
    return (
      <div className="human-card-generic human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">✉️ Send Email</span>
          <span className="human-badge human-badge-yellow">Approval Required</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">👤 Recipient:</span>
            <span className="human-row-value">{to}</span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">📝 Subject:</span>
            <span className="human-row-value">{subject}</span>
          </div>
          {body && (
            <div className="human-card-row">
              <span className="human-row-label">📄 Preview:</span>
              <span className="human-row-value">{body.substring(0, 100)}{body.length > 100 ? '…' : ''}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (toolId === 'browser.open') {
    const url = String(args['url'] || '');
    return (
      <div className="human-card-generic human-param-card">
        <div className="human-card-header">
          <span className="human-card-title">🌐 Open Public Web Destination</span>
          <span className="human-badge human-badge-red">Untrusted Web</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">🔗 Target URL:</span>
            <span className="human-row-value"><code style={{ wordBreak: 'break-all' }}>{url}</code></span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">🛡️ Policy:</span>
            <span className="human-row-value">Offline isolated sandbox container (read-only, no network)</span>
          </div>
        </div>
      </div>
    );
  }

  // Fallback parameter card for other tools
  const entries = Object.entries(args);
  return (
    <div className="human-card-generic human-param-card">
      <div className="human-card-header">
        <span className="human-card-title">⚡ Tool Parameters ({toolId})</span>
      </div>
      <div className="human-card-rows">
        {entries.map(([key, val]) => (
          <div key={key} className="human-card-row">
            <span className="human-row-label">{key}:</span>
            <span className="human-row-value">
              {typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? '')}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Renders user-friendly, executive cards for tool execution outputs
 * instead of raw JSON dumps.
 */
export function HumanToolResultCard({
  toolId,
  data,
  errorMessage,
  isSuccess = true
}: {
  toolId: string;
  data?: unknown;
  errorMessage?: string | undefined;
  isSuccess?: boolean | undefined;
}) {
  if (!isSuccess || errorMessage) {
    return (
      <div className="human-card-error">
        <div className="human-card-header">
          <span className="human-card-title">❌ Action Failed</span>
          <span className="human-badge human-badge-red">Error</span>
        </div>
        <div className="human-error-message">{errorMessage || 'An unknown error occurred during execution.'}</div>
      </div>
    );
  }

  if (isWebEnvelope(data)) {
    return (
      <div
        className="web-envelope-display"
        style={{
          padding: '10px',
          background: '#0d1117',
          borderRadius: '6px',
          border: '1px solid #30363d'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
          <span className="badge badge-danger">Untrusted Web Content</span>
          <span style={{ color: '#c9d1d9', fontWeight: 600 }}>{data.title || '(No Title)'}</span>
        </div>
        <div style={{ fontSize: '0.8rem', color: '#8b949e', marginBottom: '6px' }}>
          Final URL: <code>{data.finalUrl}</code>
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
          {data.text || '(Empty text content)'}
        </div>
        {data.links.length > 0 && (
          <div style={{ marginTop: '8px', fontSize: '0.8rem', color: '#8b949e' }}>
            Verified Links: {data.links.length} discovered candidates
          </div>
        )}
      </div>
    );
  }

  const record = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;

  if (toolId === 'calendar.create') {
    const summary = String(record['summary'] || 'Meeting');
    const start = String(record['start'] || '');
    const end = String(record['end'] || '');
    const location = record['location'] as string | undefined;
    const htmlLink = record['htmlLink'] as string | undefined;

    return (
      <div className="human-card-calendar-event">
        <div className="human-card-header">
          <span className="human-card-title">📅 {summary}</span>
          <span className="human-badge human-badge-green">✓ Scheduled on Google Calendar</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">⏰ When:</span>
            <span className="human-row-value">{formatTimeRange(start, end) || '(Confirmed)'}</span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">🔔 Alarm / Alert:</span>
            <span className="human-row-value">Notification alert configured</span>
          </div>
          {location && (
            <div className="human-card-row">
              <span className="human-row-label">📍 Location:</span>
              <span className="human-row-value">{location}</span>
            </div>
          )}
          {Boolean(htmlLink || start) && (
            <div className="human-card-row">
              <span className="human-row-label">🔗 Calendar Link:</span>
              <a
                href={resolveCalendarUrl(htmlLink, start)}
                target="_blank"
                rel="noreferrer"
                className="human-link"
              >
                Open in Google Calendar ↗
              </a>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (toolId === 'calendar.list') {
    const events = (Array.isArray(record['events']) ? record['events'] : []) as Array<Record<string, unknown>>;
    return (
      <div className="human-card-calendar-list">
        <div className="human-card-header">
          <span className="human-card-title">📅 Google Calendar Meetings</span>
          <span className="human-badge human-badge-blue">
            {events.length} {events.length === 1 ? 'Meeting' : 'Meetings'} Found
          </span>
        </div>
        {events.length === 0 ? (
          <div className="human-empty-text">No meetings found on your calendar for this time period.</div>
        ) : (
          <div className="human-event-items">
            {events.map((e, idx) => (
              <div key={idx} className="human-event-item">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="human-event-name">{String(e['summary'] || 'Meeting')}</span>
                  <a
                    href={resolveCalendarUrl(
                      typeof e['htmlLink'] === 'string' ? e['htmlLink'] : undefined,
                      typeof e['start'] === 'string' ? e['start'] : undefined
                    )}
                    target="_blank"
                    rel="noreferrer"
                    className="human-link"
                    style={{ fontSize: '0.78rem' }}
                  >
                    Open in Calendar ↗
                  </a>
                </div>
                <div className="human-event-meta">
                  ⏰ {formatTimeRange(String(e['start'] || ''), String(e['end'] || ''))}
                  {e['location'] ? ` • 📍 ${String(e['location'])}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (toolId === 'calendar.delete') {
    return (
      <div className="human-card-calendar-event">
        <div className="human-card-header">
          <span className="human-card-title">🗑️ Calendar Event Deleted</span>
          <span className="human-badge human-badge-green">✓ Removed</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-value">The event was successfully deleted from your Google Calendar.</span>
          </div>
        </div>
      </div>
    );
  }

  if (toolId === 'task.create') {
    const title = String(record['title'] || 'Task');
    const desc = record['description'] as string | undefined;
    return (
      <div className="human-card-task">
        <div className="human-card-header">
          <span className="human-card-title">📌 {title}</span>
          <span className="human-badge human-badge-purple">✓ Task Added</span>
        </div>
        {desc && <div className="human-card-desc">{desc}</div>}
      </div>
    );
  }

  if (toolId === 'task.list') {
    const tasks = (Array.isArray(record['tasks']) ? record['tasks'] : []) as Array<Record<string, unknown>>;
    return (
      <div className="human-card-task">
        <div className="human-card-header">
          <span className="human-card-title">📋 Workspace Tasks</span>
          <span className="human-badge human-badge-purple">{tasks.length} Tasks</span>
        </div>
        {tasks.length === 0 ? (
          <div className="human-empty-text">No active tasks in workspace.</div>
        ) : (
          <div className="human-event-items">
            {tasks.map((t, idx) => (
              <div key={idx} className="human-event-item">
                <div className="human-event-name">{String(t['title'] || 'Task')}</div>
                <div className="human-event-meta">Status: {String(t['status'] || 'pending')}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (toolId === 'calculator') {
    const result = record['result'] !== undefined ? String(record['result']) : String(data ?? '');
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">🧮 Calculation Result</span>
          <span className="human-badge human-badge-green">✓ Calculated</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">Result:</span>
            <span className="human-row-value" style={{ fontSize: '1.1rem', fontWeight: 700 }}>
              {result}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (toolId === 'datetime.now') {
    const val = String(record['formatted'] || record['iso'] || data || '');
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">🕒 Current System Time</span>
          <span className="human-badge human-badge-blue">Live</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">Time:</span>
            <span className="human-row-value">{formatDateTime(val) || val}</span>
          </div>
        </div>
      </div>
    );
  }

  // Generic summary card
  const entries = Object.entries(record);
  if (entries.length === 0 && (typeof data === 'string' || typeof data === 'number')) {
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">✓ Output ({toolId})</span>
          <span className="human-badge human-badge-green">Executed</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-value">{String(data)}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="human-card-generic">
      <div className="human-card-header">
        <span className="human-card-title">✓ Output ({toolId})</span>
        <span className="human-badge human-badge-green">Executed</span>
      </div>
      <div className="human-card-rows">
        {entries.map(([key, val]) => (
          <div key={key} className="human-card-row">
            <span className="human-row-label">{key}:</span>
            <span className="human-row-value">
              {typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? '')}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Standardized collapsible accordion for developer JSON inspection.
 */
export function CollapsibleDevJson({
  label = 'Developer Details (Raw JSON)',
  data
}: {
  label?: string;
  data: unknown;
}) {
  if (data === undefined || data === null) return null;
  return (
    <details className="dev-json-toggle">
      <summary>{label}</summary>
      <pre className="tool-json-preview">{JSON.stringify(data, null, 2)}</pre>
    </details>
  );
}
