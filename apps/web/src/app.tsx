import { useEffect, useRef, useState } from 'react';
import './companion.css';
import type { EmergencyStopStatus, PendingInvocationList, Task } from '@ultron/contracts';
import { StatusPanel } from './status-panel.js';
import { EmergencyStopControl } from './emergency-stop-control.js';
import { ChatPanel } from './chat-panel.js';
import { ApprovalPanel } from './approval-panel.js';
import { TaskPanel } from './task-panel.js';
import { AuditPanel } from './audit-panel.js';
import { MemoryPanel } from './memory-panel.js';
import { WorkspacePanel } from './workspace-panel.js';
import { PlanPanel } from './plan-panel.js';
import { IntegrationsPanel } from './integrations-panel.js';
import { CodeStudioPanel } from './code-studio-panel.js';
import {
  DEFAULT_FALLBACK_HANDLES,
  getAppLogoUrl,
  HANDLES_CACHE_KEY,
  HANDLES_UPDATED_EVENT,
  HandlesPanel,
  type SocialHandle
} from './handles-panel.js';
import { getBridgeConfig, saveBridgeConfig } from './remote-bridge.js';

type Tab =
  | 'overview'
  | 'calendar'
  | 'email'
  | 'handles'
  | 'settings'
  | 'chat'
  | 'studio'
  | 'plans'
  | 'approvals'
  | 'tasks'
  | 'workspace'
  | 'memory'
  | 'audit'
  | 'integrations';

const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  calendar: 'Calendar',
  email: 'Email',
  handles: 'Handles',
  settings: 'Settings',
  chat: 'Chat & Planning',
  studio: 'Code Studio & Live Preview',
  plans: 'Multi-Step Plans',
  approvals: 'Approvals Queue',
  tasks: 'Task Management',
  workspace: 'Workspace Files',
  memory: 'Memory Subsystem',
  audit: 'Audit Integrity',
  integrations: 'Integrations & Routines'
};

interface ConversationSummary {
  id: string;
  title: string;
  startedAt?: string;
  updatedAt?: string;
  messageCount?: number;
}

export function App() {
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [emergencyStatus, setEmergencyStatus] = useState<EmergencyStopStatus | null>(null);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [initialPrompt, setInitialPrompt] = useState<string>('');
  const [conversationId, setConversationId] = useState<string>(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      return localStorage.getItem('ultron_active_conv_id') || 'default';
    }
    return 'default';
  });
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [studioFile, setStudioFile] = useState<{
    path?: string | undefined;
    content?: string | undefined;
  } | null>(null);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return false;
    }
    return true;
  });
  const [notificationPermission, setNotificationPermission] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const prevPendingRef = useRef(0);

  const fetchConversations = async () => {
    try {
      const res = await fetch('/api/v1/chat/conversations');
      if (res.ok) {
        const data = (await res.json()) as { conversations: ConversationSummary[] };
        if (data?.conversations && Array.isArray(data.conversations)) {
          setConversations(data.conversations);
        }
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void fetchConversations();
  }, []);

  useEffect(() => {
    const fetchPending = async () => {
      try {
        const res = await fetch('/api/v1/approvals');
        if (res.ok) {
          const data = (await res.json()) as PendingInvocationList;
          const pending = data.invocations.filter((i) => i.status === 'pending').length;
          if (pending > prevPendingRef.current && pending > 0) {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try {
                new Notification('ULTRON: Approval Required', {
                  body: `${pending} action(s) require owner authorization (Yellow/Red gate).`,
                  tag: 'ultron-approval'
                });
              } catch {
                // Ignore notification construction errors in sandboxed contexts
              }
            }
          }
          prevPendingRef.current = pending;
          setPendingCount(pending);
        } else {
          setPendingCount(null);
        }
      } catch {
        setPendingCount(null);
      }

      try {
        const stopRes = await fetch('/api/v1/emergency-stop');
        if (stopRes.ok) {
          const stopData = (await stopRes.json()) as EmergencyStopStatus;
          if (stopData && (stopData.state === 'running' || stopData.state === 'stopped')) {
            setEmergencyStatus(stopData);
          } else {
            setEmergencyStatus(null);
          }
        } else {
          setEmergencyStatus(null);
        }
      } catch {
        setEmergencyStatus(null);
      }
    };

    void fetchPending();
    const interval = setInterval(() => void fetchPending(), 4000);
    return () => clearInterval(interval);
  }, [activeTab]);

  const handleToggleNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    } catch {
      // Ignore
    }
  };

  const [bridgeUrl, setBridgeUrl] = useState(() => getBridgeConfig().apiUrl);
  const [sidebarHandles, setSidebarHandles] = useState<SocialHandle[]>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(HANDLES_CACHE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as SocialHandle[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_FALLBACK_HANDLES;
  });

  useEffect(() => {
    const onHandlesUpdated = (e: Event) => {
      const detail = (e as CustomEvent<SocialHandle[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        setSidebarHandles(detail);
      }
    };
    window.addEventListener(HANDLES_UPDATED_EVENT, onHandlesUpdated);
    return () => window.removeEventListener(HANDLES_UPDATED_EVENT, onHandlesUpdated);
  }, []);
  const [bridgeToken, setBridgeToken] = useState(() => getBridgeConfig().apiToken);
  const [bridgeStatus, setBridgeStatus] = useState<string | null>(null);

  const handleTestBridge = async () => {
    setBridgeStatus('Testing connection...');
    const targetUrl = bridgeUrl.trim().replace(/\/+$/, '');
    const endpoint = targetUrl ? `${targetUrl}/v1/status` : '/api/v1/status';
    const headers: Record<string, string> = {};
    if (bridgeToken.trim()) {
      headers['Authorization'] = `Bearer ${bridgeToken.trim()}`;
    }
    const started = performance.now();
    try {
      const res = await fetch(endpoint, { headers });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        setBridgeStatus(`Error: HTTP ${res.status} (expected JSON from Ultron API)`);
        return;
      }
      const ms = Math.round(performance.now() - started);
      setBridgeStatus(`Connected (${ms} ms)`);
    } catch (err) {
      setBridgeStatus(
        `Connection failed: ${err instanceof Error ? err.message : 'Network error'}`
      );
    }
  };

  const handlePowerToggle = async (wake: boolean) => {
    try {
      await fetch(wake ? '/api/v1/power/wake' : '/api/v1/power/sleep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ withVoice: false })
      });
      const res = await fetch('/api/v1/emergency-stop');
      if (res.ok) {
        const data = (await res.json()) as EmergencyStopStatus;
        setEmergencyStatus(data);
      }
    } catch {
      // ignore if backend offline
    }
  };

  const handleSaveBridge = () => {
    saveBridgeConfig({ apiUrl: bridgeUrl.trim(), apiToken: bridgeToken.trim() });
    setBridgeStatus('Saved! Reloading to connect...');
    window.location.reload();
  };

  const handleResetBridge = () => {
    setBridgeUrl('');
    setBridgeToken('');
    saveBridgeConfig({ apiUrl: '', apiToken: '' });
    setBridgeStatus('Reset to same-origin local mode. Reloading...');
    window.location.reload();
  };

  // Unknown stop state must not look like permission to dispatch. The backend remains authoritative.
  const isStopped = emergencyStatus?.state !== 'running' || emergencyStatus.stopped !== false;

  const handleNewConversation = () => {
    const newId = `conv-${Date.now()}`;
    setConversationId(newId);
    try {
      localStorage.setItem('ultron_active_conv_id', newId);
    } catch {
      // ignore
    }
    setInitialPrompt('');
    setActiveTab('chat');
  };

  const handleSelectConversation = (id: string) => {
    setConversationId(id);
    try {
      localStorage.setItem('ultron_active_conv_id', id);
    } catch {
      // ignore
    }
    setActiveTab('chat');
  };

  const handleDeleteConversation = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.removeItem(`ultron_chat_messages_v1_${id}`);
      }
      await fetch(`/api/v1/chat/messages?conversationId=${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (conversationId === id) {
        handleNewConversation();
      }
    } catch {
      // ignore
    }
  };

  const handleExecuteTask = (task: Task) => {
    const promptText = `Execute task: ${task.title}${task.description ? ' - ' + task.description : ''}. Propose any necessary tools.`;
    setInitialPrompt(promptText);
    setActiveTab('chat');
  };

  const handleSendFileToChat = (prompt: string) => {
    setInitialPrompt(prompt);
    setActiveTab('chat');
  };

  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' && window.localStorage?.getItem('ultron_companion_theme') === 'dark' ? 'dark' : 'light'
  );
  const [name, setName] = useState(() => (typeof window !== 'undefined' && window.localStorage?.getItem('ultron_companion_name')) || 'Dhruv');
  const [showCompanion, setShowCompanion] = useState(
    () => (typeof window !== 'undefined' ? window.localStorage?.getItem('ultron_companion_show') !== 'false' : true)
  );
  const [companionOpen, setCompanionOpen] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem('ultron_companion_theme', theme);
      window.localStorage.setItem('ultron_companion_name', name);
      window.localStorage.setItem('ultron_companion_show', String(showCompanion));
    }
  }, [theme, name, showCompanion]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setCompanionOpen(false);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const navigation: { tab: Tab; icon: string; title: string }[] = [
    { tab: 'overview', icon: '⌂', title: 'Overview' },
    { tab: 'chat', icon: '◌', title: 'Chat' },
    { tab: 'integrations', icon: '◇', title: 'Automation' },
    { tab: 'memory', icon: '✧', title: 'Memory' },
    { tab: 'calendar', icon: '▣', title: 'Calendar' },
    { tab: 'email', icon: '✉', title: 'Email' },
    { tab: 'handles', icon: '@', title: 'Handles' },
    { tab: 'approvals', icon: '✓', title: 'Approvals' },
    { tab: 'audit', icon: '⛨', title: 'Security' },
    { tab: 'tasks', icon: '☷', title: 'Tasks' },
    { tab: 'workspace', icon: '▱', title: 'Workspace' },
    { tab: 'studio', icon: '⌘', title: 'Code Studio' },
    { tab: 'plans', icon: '≡', title: 'Plans' },
    { tab: 'settings', icon: '⚙', title: 'Settings' }
  ];
  const navigate = (tab: Tab) => {
    setActiveTab(tab);
    setSearchOpen(false);
    setSearchText('');
    if (window.innerWidth < 768) {
      setLeftSidebarOpen(false);
    }
  };
  const sendPrompt = (value: string) => {
    const text = value.trim();
    if (!text || isStopped) return;
    setPrompt('');
    setCompanionOpen(false);
    const id = `conv-${Date.now()}`;
    setConversationId(id);
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem('ultron_active_conv_id', id);
    }
    setInitialPrompt(text);
    navigate('chat');
  };
  const composer = (placeholder: string) => (
    <form
      className="companion-composer"
      onSubmit={(event) => {
        event.preventDefault();
        sendPrompt(prompt);
      }}
    >
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        disabled={isStopped}
      />
      <button
        type="submit"
        className="companion-send"
        aria-label="Send prompt"
        disabled={!prompt.trim() || isStopped}
      >
        ↑
      </button>
    </form>
  );
  const mascot = (small = false) => (
    <div
      className={`robot-scene ${small ? 'medium' : ''} ${isStopped ? 'sleep' : 'happy'}`}
      role="img"
      aria-label={isStopped ? 'Ultron resting' : 'Ultron ready'}
    >
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="spark sp1">✦</div>
      <div className="spark sp2">✧</div>
      <div className="robot-shadow" />
      <div className="robot">
        <div className="antenna">
          <i />
        </div>
        <div className="ear left" />
        <div className="ear right" />
        <div className="robot-head">
          <div className="shine" />
          <div className="face">
            <div className="eyes">
              <i />
              <i />
            </div>
            <div className="cheek c1" />
            <div className="cheek c2" />
            <div className="mouth" />
          </div>
        </div>
        <div className="robot-body">
          <span>✦</span>
          <div className="arm a1" />
          <div className="arm a2" />
        </div>
      </div>
    </div>
  );
  const greeting =
    new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening';
  return (
    <div className={`companion-app ${desktop ? 'companion-desktop' : ''}`}>
      {desktop && (
        <div className="companion-window">
          <span>● ● ●</span> ULTRON{' '}
          <button onClick={() => setDesktop(false)} aria-label="Exit desktop layout">
            ×
          </button>
        </div>
      )}
      <div className="companion-layout">
        {leftSidebarOpen && (
          <aside className="companion-sidebar">
            {activeTab === 'handles' ? (
              <>
                <div className="companion-brand">
                  <span className="companion-logo">@</span>
                  <div>
                    <b>
                      handles<span>.</span>
                    </b>
                    <small>1-CLICK LAUNCHER</small>
                  </div>
                  <button
                    className="companion-icon"
                    aria-label="Back to Ultron menu"
                    title="Back to Ultron menu"
                    onClick={() => navigate('overview')}
                  >
                    ←
                  </button>
                </div>
                <div className="companion-nav-label">APPS &amp; WEBSITES</div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    flex: 1,
                    overflowY: 'auto',
                    paddingRight: '2px'
                  }}
                >
                  {sidebarHandles.map((item) => {
                    const logoUrl = getAppLogoUrl(item);
                    return (
                      <button
                        key={item.platform}
                        type="button"
                        className="companion-nav"
                        title={`Open ${item.label}`}
                        onClick={() => {
                          const win = window.open(item.url, '_blank', 'noopener,noreferrer');
                          if (!win) {
                            const a = document.createElement('a');
                            a.href = item.url;
                            a.target = '_blank';
                            a.rel = 'noopener noreferrer';
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                          }
                        }}
                      >
                        {logoUrl ? (
                          <img
                            src={logoUrl}
                            alt=""
                            style={{ width: '18px', height: '18px', borderRadius: '4px', objectFit: 'contain' }}
                          />
                        ) : (
                          <span className="companion-nav-icon">🌐</span>
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <>
                <div className="companion-brand">
                  <span className="companion-logo">✦</span>
                  <div>
                    <b>
                      ultron<span>.</span>
                    </b>
                    <small>PERSONAL INTELLIGENCE</small>
                  </div>
                  <button
                    className="companion-icon"
                    aria-label="Close left sidebar"
                    onClick={() => setLeftSidebarOpen(false)}
                  >
                    ‹
                  </button>
                </div>
                <button className="companion-new" onClick={handleNewConversation}>
                  ＋ <span>New chat</span>
                </button>
                <div className="companion-nav-label">WORKSPACE</div>
                {navigation.slice(0, 6).map(({ tab, icon, title }) => (
                  <button
                    type="button"
                    key={tab}
                    className={`companion-nav ${activeTab === tab ? 'active' : ''}`}
                    onClick={() => navigate(tab)}
                  >
                    <span className="companion-nav-icon">{icon}</span>
                    {title}
                  </button>
                ))}
                <div className="companion-nav-label">CONTROL CENTER</div>
                {navigation.slice(6).map(({ tab, icon, title }) => (
                  <button
                    type="button"
                    key={tab}
                    className={`companion-nav ${activeTab === tab ? 'active' : ''}`}
                    onClick={() => navigate(tab)}
                  >
                    <span className="companion-nav-icon">{icon}</span>
                    {title}
                    {tab === 'approvals' && pendingCount !== null && pendingCount > 0 && (
                      <span className="companion-count">{pendingCount}</span>
                    )}
                  </button>
                ))}
                {conversations.length > 0 && (
                  <div className="companion-history">
                    <div className="companion-nav-label">RECENT CONVERSATIONS</div>
                    {conversations.map((conv) => (
                      <div key={conv.id} className="companion-history-row">
                        <button onClick={() => handleSelectConversation(conv.id)} title={conv.title}>
                          {conv.title}
                        </button>
                        <button
                          aria-label={'Delete conversation ' + conv.title}
                          onClick={(e) => void handleDeleteConversation(conv.id, e)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            <div className="companion-profile">
              <span className="companion-avatar">{name.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{name}</strong>
                <small>Local workspace</small>
              </div>
              <button
                className="companion-icon"
                onClick={() => navigate('settings')}
                aria-label="Profile settings"
              >
                ⋯
              </button>
            </div>
          </aside>
        )}
        <div className="companion-main">
          <header className="companion-topbar">
            <div className="companion-top-actions" style={{ marginLeft: 'auto' }}>
              <button
                className="companion-icon"
                title="Toggle theme"
                aria-label="Toggle theme"
                onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              >
                {theme === 'light' ? '☾' : '☀'}
              </button>
              <button
                className="companion-icon"
                aria-label="Review approvals"
                onClick={() => navigate('approvals')}
              >
                ♧{pendingCount ? <i /> : null}
              </button>
            </div>
          </header>
          <div className="companion-main-body">
            <main className="companion-content">
              {activeTab === 'overview' && (
                <div className="companion-overview">
                  <div className="companion-welcome">
                    <small>
                      {new Date().toLocaleDateString(undefined, {
                        weekday: 'long',
                        month: 'long',
                        day: 'numeric'
                      })}
                    </small>
                    <h1>
                      Good {greeting}, {name} <span>✳</span>
                    </h1>
                    <p>Let’s make today a little more effortless.</p>
                  </div>
                  <section className="companion-hero">
                    <div className="companion-hero-text">
                      <div className="companion-kicker">✦ YOUR AI COMPANION</div>
                      <h2>
                        A little help.
                        <br />A lot more you.
                      </h2>
                      <p>Plan, create and get things done, at your pace.</p>
                      <span className="companion-ready">
                        <i className={isStopped ? 'paused' : ''} />
                        {isStopped
                          ? emergencyStatus === null
                            ? 'Backend offline — connect Laptop Bridge in Settings'
                            : 'Ultron is OFF (Sleep Mode)'
                          : 'Ultron is ON & Ready'}
                        {isStopped && emergencyStatus === null ? (
                          <button
                            type="button"
                            className="companion-secondary"
                            style={{ marginLeft: '8px', padding: '3px 9px', fontSize: '11.5px' }}
                            onClick={() => navigate('settings')}
                          >
                            Connect Bridge
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={isStopped ? 'companion-primary' : 'companion-secondary'}
                            style={{ marginLeft: '8px', padding: '3px 10px', fontSize: '11.5px' }}
                            onClick={() => void handlePowerToggle(isStopped)}
                          >
                            {isStopped ? 'Turn Ultron ON' : 'Turn Ultron OFF (Sleep)'}
                          </button>
                        )}
                      </span>
                    </div>
                    {mascot()}
                    {composer('Ask Ultron anything…')}
                    <div className="companion-chips">
                      {[
                        {
                          label: 'Plan my day',
                          text: 'Help me plan my day using my calendar and tasks. Read only.'
                        },
                        {
                          label: 'Review email',
                          text: 'Summarize my recent emails. Read only; do not send anything.'
                        },
                        {
                          label: 'Plan a focus session',
                          text: 'Help me plan a focus session. Do not execute tools that modify my computer.'
                        }
                      ].map((x) => (
                        <button
                          key={x.label}
                          disabled={isStopped}
                          onClick={() => sendPrompt(x.text)}
                        >
                          {x.label}
                        </button>
                      ))}
                    </div>
                  </section>
                  <h2 className="companion-section-title">Quick actions</h2>
                  <div className="companion-quick-grid">
                    {[
                      {
                        tab: 'integrations',
                        i: '◇',
                        n: 'Automation',
                        d: 'Run a routine',
                        c: 'lavender'
                      },
                      { tab: 'memory', i: '✧', n: 'Memory', d: 'Your saved context', c: 'pink' },
                      { tab: 'calendar', i: '▣', n: 'Calendar', d: 'Plan your time', c: 'mint' },
                      { tab: 'email', i: '✉', n: 'Email', d: 'Review your inbox', c: 'blue' }
                    ].map((x) => (
                      <button
                        key={x.tab}
                        className="companion-quick"
                        onClick={() => navigate(x.tab as Tab)}
                      >
                        <span className={'companion-quick-icon ' + x.c}>{x.i}</span>
                        <strong>{x.n}</strong>
                        <small>{x.d}</small>
                      </button>
                    ))}
                  </div>
                  <section className="companion-card">
                    <h2>Needs your attention</h2>
                    <p>
                      {pendingCount === null
                        ? 'Approval queue unavailable or loading.'
                        : `${pendingCount} pending approval${pendingCount === 1 ? '' : 's'}`}
                    </p>
                    <button className="companion-secondary" onClick={() => navigate('approvals')}>
                      Review approvals
                    </button>
                  </section>
                </div>
              )}
              {activeTab === 'chat' && (
                <ChatPanel
                  key={conversationId}
                  conversationId={conversationId}
                  onConversationUpdated={fetchConversations}
                  onSwitchToApprovals={() => navigate('approvals')}
                  isEmergencyStopped={isStopped}
                  initialPrompt={initialPrompt}
                  onClearInitialPrompt={() => setInitialPrompt('')}
                  onOpenStudio={(filePath, content) => {
                    setStudioFile({ path: filePath, content });
                    navigate('studio');
                  }}
                />
              )}
              {activeTab === 'studio' && (
                <div className="panel-tab-wrapper">
                  <CodeStudioPanel
                    initialPath={studioFile?.path}
                    initialContent={studioFile?.content}
                    onSendToChat={handleSendFileToChat}
                  />
                </div>
              )}
              {activeTab === 'plans' && (
                <div className="panel-tab-wrapper">
                  <PlanPanel apiBaseUrl="/api" apiToken="" />
                </div>
              )}
              {activeTab === 'approvals' && (
                <div className="panel-tab-wrapper">
                  <ApprovalPanel isEmergencyStopped={isStopped} />
                </div>
              )}
              {activeTab === 'tasks' && (
                <div className="panel-tab-wrapper">
                  <TaskPanel onExecuteTask={handleExecuteTask} />
                </div>
              )}
              {activeTab === 'workspace' && (
                <div className="panel-tab-wrapper">
                  <WorkspacePanel onSendToChat={handleSendFileToChat} />
                </div>
              )}
              {activeTab === 'memory' && (
                <div className="panel-tab-wrapper">
                  <MemoryPanel />
                </div>
              )}
              {activeTab === 'audit' && (
                <div className="panel-tab-wrapper">
                  <AuditPanel />
                </div>
              )}
              {activeTab === 'integrations' && (
                <div className="panel-tab-wrapper">
                  <IntegrationsPanel apiBaseUrl="/api" onOpenPlan={() => navigate('plans')} />
                </div>
              )}
              {(activeTab === 'calendar' || activeTab === 'email') && (
                <div className="companion-overview">
                  <div className="companion-welcome">
                    <h1>{activeTab === 'calendar' ? 'Calendar' : 'Email'}</h1>
                    <p>Use ULTRON’s existing Google Workspace integration and policy gateway.</p>
                  </div>
                  <section className="companion-card">
                    <h2>{activeTab === 'calendar' ? 'Your schedule' : 'Your inbox'}</h2>
                    <p>
                      Connect Google Workspace in Automation. These requests go through the live
                      assistant; changes and sends require the server’s applicable policy and
                      approvals.
                    </p>
                    <div className="companion-chips">
                      <button
                        disabled={isStopped}
                        onClick={() =>
                          sendPrompt(
                            activeTab === 'calendar'
                              ? 'Show my upcoming calendar events. Read only.'
                              : 'Summarize my recent emails. Read only.'
                          )
                        }
                      >
                        {activeTab === 'calendar' ? 'View upcoming events' : 'Review recent email'}
                      </button>
                      <button
                        disabled={isStopped}
                        onClick={() =>
                          sendPrompt(
                            activeTab === 'calendar'
                              ? 'Help me plan a calendar event. Ask for details and preview the proposed action before creating anything.'
                              : 'Help me draft an email. Ask for recipient and content. Do not send yet.'
                          )
                        }
                      >
                        {activeTab === 'calendar' ? 'Plan new event' : 'Compose draft'}
                      </button>
                    </div>
                    <button
                      className="companion-secondary"
                      onClick={() => navigate('integrations')}
                    >
                      Manage Google connection
                    </button>
                  </section>
                  {composer(
                    activeTab === 'calendar' ? 'Ask about your calendar…' : 'Ask about your email…'
                  )}
                </div>
              )}
              {activeTab === 'handles' && (
                <HandlesPanel
                  onAskUltron={(cmd) => {
                    sendPrompt(cmd);
                  }}
                />
              )}
              {activeTab === 'settings' && (
                <div className="companion-overview">
                  <div className="companion-welcome">
                    <h1>Settings</h1>
                    <p>Make Ultron feel like yours.</p>
                  </div>
                  <section className="companion-card">
                    <h2>Personalization</h2>
                    <label className="companion-label">
                      Display name
                      <input value={name} onChange={(e) => setName(e.target.value || 'Friend')} />
                    </label>
                    <div className="companion-settings-row">
                      Appearance
                      <button
                        className="companion-secondary"
                        onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                      >
                        {theme === 'light' ? 'Light · switch to dark' : 'Dark · switch to light'}
                      </button>
                    </div>
                    <div className="companion-settings-row">
                      Floating companion
                      <button
                        className="companion-secondary"
                        onClick={() => setShowCompanion((v) => !v)}
                      >
                        {showCompanion ? 'On' : 'Off'}
                      </button>
                    </div>
                    <div className="companion-settings-row">
                      Desktop layout
                      <button className="companion-secondary" onClick={() => setDesktop((v) => !v)}>
                        {desktop ? 'On' : 'Off'}
                      </button>
                    </div>
                  </section>
                  <section className="companion-card">
                    <h2>Social &amp; Account Handles</h2>
                    <p>
                      Connect and manage your Instagram, YouTube, Facebook, X (Twitter), Telegram
                      and other accounts so you and Ultron can access them directly.
                    </p>
                    <button
                      className="companion-secondary"
                      onClick={() => navigate('handles')}
                    >
                      Manage Handles (@)
                    </button>
                  </section>
                  <section className="companion-card">
                    <h2>Laptop Bridge (Vercel &harr; Local ULTRON)</h2>
                    <p>
                      Connect this hosted Vercel UI to your local laptop backend tunnel so Chat,
                      Calendar, Email, Tasks, and Approvals work remotely.
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '0.85rem' }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.82rem' }}>
                        <span>Laptop Backend URL (leave empty for local same-origin)</span>
                        <input
                          type="url"
                          className="companion-input"
                          placeholder="https://xxxx.trycloudflare.com"
                          value={bridgeUrl}
                          onChange={(e) => setBridgeUrl(e.target.value)}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.82rem' }}>
                        <span>API Bearer Token</span>
                        <input
                          type="password"
                          className="companion-input"
                          placeholder="Paste data/api-token"
                          autoComplete="off"
                          value={bridgeToken}
                          onChange={(e) => setBridgeToken(e.target.value)}
                        />
                      </label>
                    </div>
                    {bridgeStatus && (
                      <p style={{ fontSize: '0.82rem', marginBottom: '0.75rem', opacity: 0.9 }}>
                        {bridgeStatus}
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => void handleTestBridge()}
                      >
                        Test Link
                      </button>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={handleResetBridge}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        className="companion-primary"
                        onClick={handleSaveBridge}
                      >
                        Save &amp; Connect
                      </button>
                    </div>
                  </section>
                  <section className="companion-card">
                    <h2>Local integrations</h2>
                    <p>
                      Model selection remains in Chat; Google Workspace, routines and schedules are
                      managed by the existing integrations panel.
                    </p>
                    <button
                      className="companion-secondary"
                      onClick={() => navigate('integrations')}
                    >
                      Manage integrations
                    </button>
                  </section>
                  <section className="companion-card">
                    <h2>Subsystems &amp; Controls</h2>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '12px' }}>
                      <StatusPanel />
                      <EmergencyStopControl onStatusChange={setEmergencyStatus} />
                    </div>
                    <p>
                      Today&apos;s rhythm:{' '}
                      <strong>
                        {new Date().getDate()}{' '}
                        {new Date().toLocaleDateString(undefined, { month: 'long', weekday: 'long' })}
                      </strong>{' '}
                      · Approval queue:{' '}
                      <strong>
                        {pendingCount === null ? 'Unavailable' : `${pendingCount} pending`}
                      </strong>
                    </p>
                    <p>
                      All execution uses ULTRON&apos;s local policy gateway. Review high-risk
                      actions and manage browser alerts here.
                    </p>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => navigate('calendar')}
                      >
                        Open calendar
                      </button>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => navigate('approvals')}
                      >
                        Review approvals
                      </button>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => navigate('audit')}
                      >
                        Security &amp; audit
                      </button>
                      {typeof Notification !== 'undefined' && (
                        <button
                          type="button"
                          className="companion-secondary"
                          onClick={() => void handleToggleNotifications()}
                        >
                          {notificationPermission === 'granted' ? 'Alerts On' : 'Enable Alerts'}
                        </button>
                      )}
                    </div>
                  </section>
                </div>
              )}
            </main>
          </div>
        </div>
      </div>
      {showCompanion && (
        <div className="companion-float">
          {companionOpen && (
            <div className="companion-popup">
              <div className="companion-right-head">
                <strong>Hey, {name} ✨</strong>
                <button
                  className="companion-icon"
                  aria-label="Close companion"
                  onClick={() => setCompanionOpen(false)}
                >
                  ×
                </button>
              </div>
              {mascot(true)}
              <p>{isStopped ? 'Waiting for the local service.' : 'I’m here when you need me.'}</p>
              {composer('Ask Ultron…')}
            </div>
          )}
          <button
            className="companion-float-button"
            aria-label="Toggle floating companion"
            onClick={() => setCompanionOpen((v) => !v)}
          >
            <div className="tiny-face">
              <i />
              <i />
              <b />
            </div>
          </button>
        </div>
      )}
      {searchOpen && (
        <div className="companion-overlay" onClick={() => setSearchOpen(false)}>
          <div
            className="companion-search-dialog"
            role="dialog"
            aria-label="Search pages"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              placeholder="Search pages…"
              aria-label="Search pages"
              autoFocus
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
            {navigation
              .filter((n) => n.title.toLowerCase().includes(searchText.toLowerCase()))
              .map((n) => (
                <button key={n.tab} className="companion-nav" onClick={() => navigate(n.tab)}>
                  {n.icon} {n.title}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
