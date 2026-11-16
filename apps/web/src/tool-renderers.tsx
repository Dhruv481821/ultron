import React, { useState, useEffect } from 'react';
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

export function getFileIcon(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'html':
    case 'htm':
      return '🌐';
    case 'css':
      return '🎨';
    case 'js':
    case 'jsx':
    case 'ts':
    case 'tsx':
      return '💻';
    case 'json':
      return '⚙️';
    case 'md':
      return '📝';
    case 'py':
      return '🐍';
    case 'sh':
      return '🐚';
    default:
      return '📄';
  }
}

export function beautifyCode(raw: string, path = ''): string {
  if (!raw) return '';
  const ext = path.split('.').pop()?.toLowerCase();

  // If already indented with linebreaks, keep as is
  if (raw.includes('\n  ')) return raw;

  // HTML & CSS formatting
  if (
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'css' ||
    raw.includes('<html') ||
    raw.includes('<!DOCTYPE') ||
    raw.includes('<style')
  ) {
    try {
      const str = raw
        .replace(/>\s*</g, '>\n<')
        .replace(/\{\s*/g, ' {\n')
        .replace(/;\s*/g, ';\n')
        .replace(/\}\s*/g, '\n}\n');

      const lines = str
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      let indent = 0;
      const result: string[] = [];
      const selfClosing =
        /^(<meta|<link|<img|<br|<hr|<input|<col|<base|<area|<embed|<param|<source|<track|<wbr)/i;

      for (const line of lines) {
        if (line.startsWith('</') || line.startsWith('}')) {
          indent = Math.max(0, indent - 1);
        }
        result.push('  '.repeat(indent) + line);
        if (
          (line.startsWith('<') &&
            !line.startsWith('</') &&
            !line.endsWith('/>') &&
            !selfClosing.test(line) &&
            !line.includes('</')) ||
          line.endsWith('{')
        ) {
          indent++;
        }
      }
      return result.join('\n');
    } catch {
      return raw;
    }
  }

  // JSON formatting
  if (ext === 'json') {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }

  return raw;
}

export function HumanCodeFileCard({
  path,
  content,
  badge = 'Workspace Code File',
  badgeClass = 'human-badge-blue',
  onOpenStudio
}: {
  path: string;
  content: string;
  badge?: string | undefined;
  badgeClass?: string | undefined;
  onOpenStudio?: ((filePath?: string | undefined, content?: string | undefined) => void) | undefined;
}) {
  const isHtml =
    path.toLowerCase().endsWith('.html') ||
    path.toLowerCase().endsWith('.htm') ||
    content.includes('<html') ||
    content.includes('<!DOCTYPE') ||
    content.includes('<style');

  const [activeTab, setActiveTab] = React.useState<'code' | 'preview'>(() =>
    isHtml ? 'preview' : 'code'
  );
  const [copied, setCopied] = React.useState(false);
  const [previewKey, setPreviewKey] = React.useState(0);

  const formatted = React.useMemo(() => beautifyCode(content, path), [content, path]);
  const lines = React.useMemo(() => formatted.split('\n'), [formatted]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(formatted);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="human-code-card">
      <div className="human-code-header">
        <div className="human-code-title-group">
          <span className="human-code-icon">{getFileIcon(path)}</span>
          <span className="human-code-path">{path || 'index.html'}</span>
          <span className={`human-badge ${badgeClass}`}>{badge}</span>
          <span className="human-code-lines-badge">{lines.length} lines</span>
        </div>

        <div className="human-code-actions">
          {isHtml && (
            <div className="human-code-tab-toggle">
              <button
                type="button"
                className={`code-tab-btn ${activeTab === 'preview' ? 'active' : ''}`}
                onClick={() => setActiveTab('preview')}
                title="View live rendered page"
              >
                🌐 Live Preview
              </button>
              <button
                type="button"
                className={`code-tab-btn ${activeTab === 'code' ? 'active' : ''}`}
                onClick={() => setActiveTab('code')}
                title="View formatted source code"
              >
                💻 Code
              </button>
            </div>
          )}

          <button
            type="button"
            className="human-code-action-btn"
            onClick={handleCopy}
            title="Copy code to clipboard"
          >
            {copied ? '✓ Copied' : '📋 Copy'}
          </button>

          {onOpenStudio && (
            <button
              type="button"
              className="human-code-action-btn studio-btn"
              onClick={() => onOpenStudio(path, content)}
              title="Open full interactive Code Studio & Terminal"
            >
              🖥️ Open in Studio & Terminal ↗
            </button>
          )}
        </div>
      </div>

      {activeTab === 'preview' && isHtml ? (
        <div className="human-code-preview-container">
          <div className="preview-toolbar">
            <span className="preview-indicator">● Live Sandbox Rendered</span>
            <button
              type="button"
              className="preview-reload-btn"
              onClick={() => setPreviewKey((k) => k + 1)}
              title="Reload preview"
            >
              🔄 Refresh
            </button>
          </div>
          <iframe
            key={previewKey}
            srcDoc={content}
            sandbox="allow-scripts"
            title={`Preview of ${path}`}
            className="human-code-iframe"
          />
        </div>
      ) : (
        <div className="human-code-editor-container">
          <div className="code-line-numbers">
            {lines.map((_, i) => (
              <span key={i} className="line-num">
                {i + 1}
              </span>
            ))}
          </div>
          <pre className="code-content-pre">
            <code>{formatted}</code>
          </pre>
        </div>
      )}
    </div>
  );
}

/**
 * Renders user-friendly, executive cards for proposed tool arguments
 * instead of raw JSON dumps.
 */
export function HumanToolArgumentsCard({
  toolId,
  args,
  onOpenStudio
}: {
  toolId: string;
  args: Record<string, unknown>;
  onOpenStudio?: ((filePath?: string | undefined, content?: string | undefined) => void) | undefined;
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

  if (toolId === 'file.write') {
    const path = String(args['path'] || 'index.html');
    const content = String(args['content'] || '');
    return (
      <HumanCodeFileCard
        path={path}
        content={content}
        badge="Proposed Code File"
        badgeClass="human-badge-yellow"
        onOpenStudio={onOpenStudio}
      />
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

const BUTTON_COORDS: Record<string, { x: string; y: string }> = {
  '7': { x: '12%', y: '14%' },
  '8': { x: '37%', y: '14%' },
  '9': { x: '62%', y: '14%' },
  '/': { x: '87%', y: '14%' },
  '4': { x: '12%', y: '39%' },
  '5': { x: '37%', y: '39%' },
  '6': { x: '62%', y: '39%' },
  '*': { x: '87%', y: '39%' },
  '1': { x: '12%', y: '64%' },
  '2': { x: '37%', y: '64%' },
  '3': { x: '62%', y: '64%' },
  '-': { x: '87%', y: '64%' },
  '0': { x: '12%', y: '89%' },
  'C': { x: '37%', y: '89%' },
  '=': { x: '62%', y: '89%' },
  '+': { x: '87%', y: '89%' }
};

export function UltronPointerCalculatorCard({
  expression = '10+2',
  result = '12'
}: {
  expression?: string;
  result?: string;
}) {
  const [displayValue, setDisplayValue] = useState<string>('');
  const [pressedBtn, setPressedBtn] = useState<string | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: string; y: string }>({ x: '50%', y: '50%' });
  const [isSpinning, setIsSpinning] = useState<boolean>(true);

  const sequence = React.useMemo(() => {
    const chars = expression.replace(/\s+/g, '').split('');
    return [...chars, '='];
  }, [expression]);

  const runAnimation = () => {
    setDisplayValue('');
    setPressedBtn(null);
    setPointerPos({ x: '50%', y: '50%' });
    setIsSpinning(true);

    const spinTimer = setTimeout(() => {
      setIsSpinning(false);
      let step = 0;
      let accum = '';

      const interval = setInterval(() => {
        if (step >= sequence.length) {
          clearInterval(interval);
          setPressedBtn(null);
          setDisplayValue(result);
          return;
        }

        const char = sequence[step];
        if (!char) return;
        const targetCoord = BUTTON_COORDS[char] || { x: '50%', y: '50%' };
        setPointerPos(targetCoord);
        setPressedBtn(char);

        if (char === '=') {
          accum = result;
        } else {
          accum += char;
        }
        setDisplayValue(accum);

        setTimeout(() => {
          setPressedBtn(null);
        }, 220);

        step++;
      }, 550);
    }, 600);

    return () => clearTimeout(spinTimer);
  };

  useEffect(() => {
    const cleanup = runAnimation();
    return () => cleanup?.();
  }, [expression, result]);

  const buttons = [
    ['7', '8', '9', '/'],
    ['4', '5', '6', '*'],
    ['1', '2', '3', '-'],
    ['0', 'C', '=', '+']
  ];

  return (
    <div
      style={{
        background: 'linear-gradient(145deg, #090d16 0%, #030712 100%)',
        border: '1px solid #1e293b',
        borderRadius: '12px',
        padding: '16px',
        maxWidth: '380px',
        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.5), 0 0 15px rgba(56, 189, 248, 0.15)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        position: 'relative',
        overflow: 'hidden'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '1.2rem' }}>🧮</span>
          <span style={{ fontWeight: 700, fontSize: '0.9rem', color: '#f8fafc', letterSpacing: '0.02em' }}>
            ULTRON Cyber-Calculator
          </span>
        </div>
        <span
          style={{
            fontSize: '0.72rem',
            background: '#064e3b',
            color: '#34d399',
            padding: '2px 8px',
            borderRadius: '9999px',
            fontWeight: 600,
            border: '1px solid #059669'
          }}
        >
          ✓ Desktop Calc Active
        </span>
      </div>

      {/* Digital LCD Display */}
      <div
        style={{
          background: '#020617',
          border: '1px solid #334155',
          borderRadius: '8px',
          padding: '10px 14px',
          marginBottom: '12px',
          textAlign: 'right',
          boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.6)'
        }}
      >
        <div style={{ fontSize: '0.75rem', color: '#64748b', minHeight: '16px', fontFamily: 'monospace' }}>
          {expression} =
        </div>
        <div
          style={{
            fontSize: '1.7rem',
            fontWeight: 700,
            color: '#38bdf8',
            fontFamily: 'monospace',
            letterSpacing: '0.05em',
            textShadow: '0 0 10px rgba(56, 189, 248, 0.5)'
          }}
        >
          {displayValue || '0'}
        </div>
      </div>

      {/* Keypad Grid with Pointer Animation */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: '8px',
          position: 'relative',
          paddingBottom: '4px'
        }}
      >
        {buttons.flat().map((btn) => {
          const isPressed = pressedBtn === btn;
          const isOp = ['/', '*', '-', '+', '='].includes(btn);
          return (
            <button
              key={btn}
              type="button"
              onClick={() => {
                setPressedBtn(btn);
                if (btn === 'C') setDisplayValue('');
                else if (btn === '=') setDisplayValue(result);
                else setDisplayValue((prev) => prev + btn);
                setTimeout(() => setPressedBtn(null), 200);
              }}
              style={{
                background: isPressed ? '#0284c7' : isOp ? '#1e293b' : '#0f172a',
                color: isPressed ? '#ffffff' : isOp ? '#38bdf8' : '#e2e8f0',
                border: isPressed ? '1px solid #38bdf8' : '1px solid #334155',
                borderRadius: '6px',
                padding: '9px 0',
                fontSize: '0.95rem',
                fontWeight: 600,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                transform: isPressed ? 'scale(0.92)' : 'scale(1)',
                boxShadow: isPressed
                  ? '0 0 15px rgba(56, 189, 248, 0.8)'
                  : '0 2px 4px rgba(0,0,0,0.2)'
              }}
            >
              {btn}
            </button>
          );
        })}

        {/* Animated Robotic Pointer Cursor */}
        <div
          style={{
            position: 'absolute',
            left: pointerPos.x,
            top: pointerPos.y,
            pointerEvents: 'none',
            transition: 'all 0.35s cubic-bezier(0.34, 1.56, 0.64, 1)',
            transform: `translate(-50%, -50%) ${isSpinning ? 'rotate(360deg) scale(1.4)' : 'rotate(-25deg) scale(1)'}`,
            filter: 'drop-shadow(0 0 8px #38bdf8)',
            zIndex: 10
          }}
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="#38bdf8">
            <path d="M7 2l12 11.2-5.8.5 3.3 7.3-2.2 1-3.2-7.4L7 18.5V2z" />
          </svg>
        </div>
      </div>

      {/* Action Toolbar */}
      <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <button
          type="button"
          onClick={() => runAnimation()}
          style={{
            background: '#0369a1',
            color: '#f0f9ff',
            border: 'none',
            borderRadius: '6px',
            padding: '5px 10px',
            fontSize: '0.75rem',
            fontWeight: 600,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '4px'
          }}
        >
          ▶ Replay Pointer Action
        </button>

        <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
          Clipboard: <code>{result}</code>
        </span>
      </div>

      <div
        style={{
          marginTop: '10px',
          padding: '8px 10px',
          background: '#0f172a',
          borderRadius: '6px',
          fontSize: '0.72rem',
          color: '#cbd5e1',
          borderLeft: '3px solid #38bdf8',
          lineHeight: 1.4
        }}
      >
        🤖 <strong>Desktop Physical Mouse Mode:</strong> To see Ultron spin and glide your real Windows mouse pointer across your laptop screen, run <code>scripts\calc-robot.bat</code>.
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
  isSuccess = true,
  args,
  onOpenStudio
}: {
  toolId: string;
  data?: unknown;
  errorMessage?: string | undefined;
  isSuccess?: boolean | undefined;
  args?: Record<string, unknown> | undefined;
  onOpenStudio?: ((filePath?: string | undefined, content?: string | undefined) => void) | undefined;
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

  if (toolId === 'file.write') {
    const path = String(record['path'] || args?.['path'] || 'index.html');
    const content = String(record['content'] || args?.['content'] || '');
    return (
      <HumanCodeFileCard
        path={path}
        content={content}
        badge="✓ Written to Workspace"
        badgeClass="human-badge-green"
        onOpenStudio={onOpenStudio}
      />
    );
  }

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

  if (toolId === 'antigravity.open') {
    const target = String(record['targetPath'] || args?.['targetPath'] || 'Current Workspace');
    const msg = String(record['message'] || 'Google Antigravity IDE opened successfully.');
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">🚀 Google Antigravity IDE</span>
          <span className="human-badge human-badge-blue">✓ Launched</span>
        </div>
        <div className="human-card-rows">
          <div className="human-card-row">
            <span className="human-row-label">Workspace:</span>
            <span className="human-row-value"><code>{target}</code></span>
          </div>
          <div className="human-card-row">
            <span className="human-row-label">Status:</span>
            <span className="human-row-value">{msg}</span>
          </div>
        </div>
      </div>
    );
  }

  if (toolId === 'antigravity.command') {
    const cmd = String(record['command'] || args?.['command'] || '');
    const msg = String(record['message'] || 'Command delivered to Antigravity.');
    const out = String(record['output'] || '');
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">🚀 Antigravity Agent Command</span>
          <span className="human-badge human-badge-green">✓ Dispatched</span>
        </div>
        <div className="human-card-rows">
          {cmd && (
            <div className="human-card-row">
              <span className="human-row-label">Command:</span>
              <span className="human-row-value" style={{ fontWeight: 600, color: '#38bdf8' }}>
                "{cmd}"
              </span>
            </div>
          )}
          <div className="human-card-row">
            <span className="human-row-label">Status:</span>
            <span className="human-row-value">{msg}</span>
          </div>
          {out && out !== 'Command accepted by Antigravity.' && (
            <div className="human-card-row">
              <span className="human-row-label">Response:</span>
              <span className="human-row-value">{out}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (toolId === 'app.open' && (record['app'] === 'calc' || record['app'] === 'calculator')) {
    const calc = record['calculation'];
    const expr = String(record['expression'] || args?.['target'] || '10+2');
    return (
      <UltronPointerCalculatorCard
        expression={expr}
        result={calc !== undefined ? String(calc) : '12'}
      />
    );
  }

  if (toolId === 'math.calculate') {
    const calc = record['result'];
    const expr = String(args?.['expression'] || '10+2');
    return (
      <UltronPointerCalculatorCard
        expression={expr}
        result={calc !== undefined ? String(calc) : '12'}
      />
    );
  }

  if (toolId === 'web.search') {
    const query = String(args?.['query'] || record['query'] || 'web search');
    const results = Array.isArray(record['results'])
      ? (record['results'] as Array<{ title?: string; url?: string; snippet?: string }>)
      : [];
    return (
      <div className="human-card-generic">
        <div className="human-card-header">
          <span className="human-card-title">🔍 Web Search: "{query}"</span>
          <span className="human-badge human-badge-green">{results.length} Sources Found</span>
        </div>
        <div className="human-card-rows" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {results.slice(0, 4).map((r, i) => (
            <div key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '6px' }}>
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer noopener"
                style={{ color: '#60a5fa', fontWeight: 600, textDecoration: 'none', fontSize: '0.9rem' }}
              >
                {r.title || r.url} ↗
              </a>
              {r.snippet && (
                <div style={{ color: 'rgba(255,255,255,0.7)', fontSize: '0.8rem', marginTop: '2px', lineHeight: 1.4 }}>
                  {r.snippet}
                </div>
              )}
            </div>
          ))}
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
