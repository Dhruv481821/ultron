import { useEffect, useRef, useState } from 'react';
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
import { getBridgeConfig, saveBridgeConfig } from './remote-bridge.js';

type Tab =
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
  const [activeTab, setActiveTab] = useState<Tab>('chat');
  const [emergencyStatus, setEmergencyStatus] = useState<EmergencyStopStatus | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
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
  const [rightSidebarOpen, setRightSidebarOpen] = useState(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      return false;
    }
    return true;
  });
  const [notificationPermission, setNotificationPermission] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState(() => getBridgeConfig().apiUrl);
  const [bridgeToken, setBridgeToken] = useState(() => getBridgeConfig().apiToken);
  const [bridgeTestStatus, setBridgeTestStatus] = useState<string>('');
  const prevPendingRef = useRef(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && bridgeOpen) {
        setBridgeOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bridgeOpen]);

  const handleTestBridgeConnection = async () => {
    setBridgeTestStatus('Testing...');
    const t0 = performance.now();
    try {
      saveBridgeConfig({ apiUrl: bridgeUrl, apiToken: bridgeToken });
      const res = await fetch('/api/v1/status');
      const ms = Math.round(performance.now() - t0);
      if (res.ok) {
        setBridgeTestStatus(`Connected (${ms}ms)`);
      } else {
        setBridgeTestStatus(`HTTP ${res.status}`);
      }
    } catch {
      setBridgeTestStatus('Unreachable — check tunnel & URL');
    }
  };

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
        }
      } catch {
        // ignore network errors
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

  const isStopped = emergencyStatus?.stopped ?? false;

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

  return (
    <div className="ultron-app-window">
      {/* 1. Main Application Header Bar */}
      <header className="ultron-topbar">
        <div className="topbar-left">
          {/* Brand Logo & Title */}
          <div
            className="ultron-brand-mark"
            onClick={() => setActiveTab('chat')}
            title="ULTRON - Local-First Personal AI Control System"
          >
            <span className="brand-logo-icon">🛡️</span>
            <div className="brand-texts">
              <span className="brand-title">ULTRON</span>
              <span className="brand-badge">CONTROL</span>
            </div>
          </div>

          <div className="topbar-divider" />

          {/* Navigation Controls */}
          <div className="topbar-nav-controls">
            <button
              type="button"
              className={`nav-icon-btn ${leftSidebarOpen ? 'active' : ''}`}
              onClick={() => setLeftSidebarOpen((prev) => !prev)}
              title={leftSidebarOpen ? 'Close left sidebar' : 'Open left sidebar'}
              aria-label="Toggle Left Sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>

            {/* Breadcrumb Navigation */}
            <div className="topbar-breadcrumb">
              <span className="breadcrumb-root">Workspace</span>
              <span className="breadcrumb-sep">/</span>
              <span className="breadcrumb-current">{TAB_LABELS[activeTab]}</span>
            </div>
          </div>
        </div>

        <div className="topbar-right">
          {/* Local API Status */}
          <div className="status-pill">
            <StatusPanel />
          </div>

          {/* Emergency Stop Switch */}
          <EmergencyStopControl onStatusChange={setEmergencyStatus} />

          {/* Desktop Notifications Toggle */}
          {typeof Notification !== 'undefined' && (
            <button
              type="button"
              className={`notify-bell-btn ${notificationPermission === 'granted' ? 'active' : ''}`}
              onClick={() => void handleToggleNotifications()}
              title={
                notificationPermission === 'granted'
                  ? 'Desktop notifications active for approvals'
                  : 'Enable desktop notifications for approvals'
              }
            >
              <span>{notificationPermission === 'granted' ? '🔔' : '🔕'}</span>
              <span>{notificationPermission === 'granted' ? 'Alerts On' : 'Enable Alerts'}</span>
            </button>
          )}

          {/* Subsystems Right Sidebar Toggle */}
          <button
            type="button"
            className={`nav-toggle-btn ${rightSidebarOpen ? 'active' : ''}`}
            onClick={() => setRightSidebarOpen((prev) => !prev)}
            title={rightSidebarOpen ? 'Close Subsystems sidebar' : 'Open Subsystems sidebar'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="15" y1="3" x2="15" y2="21" />
            </svg>
            <span className="toggle-btn-label">Subsystems</span>
          </button>
        </div>
      </header>

      {/* 2. Main Workspace Layout */}
      <div className="ultron-workspace-body">
        {/* Mobile/Tablet Backdrop Overlay when any sidebar is open */}
        {(leftSidebarOpen || rightSidebarOpen) && (
          <div
            className="sidebar-backdrop"
            onClick={() => {
              setLeftSidebarOpen(false);
              setRightSidebarOpen(false);
            }}
            aria-label="Close sidebars"
          />
        )}
        {/* Left Sidebar (Projects, New Conversation, Settings) */}
        {leftSidebarOpen && (
          <aside className="ultron-left-sidebar">
            {/* Sidebar Top Header with ChatGPT-Style Close Button */}
            <div className="sidebar-top-header">
              <div className="sidebar-top-brand">
                <span className="brand-logo-icon">🛡️</span>
                <span className="brand-title-text">ULTRON</span>
              </div>
              <button
                type="button"
                className="sidebar-close-toggle-btn"
                onClick={() => setLeftSidebarOpen(false)}
                title="Close sidebar"
                aria-label="Close left sidebar"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                  <line x1="9" y1="3" x2="9" y2="21" />
                </svg>
              </button>
            </div>

            {/* New chat Button (ChatGPT Style) */}
            <div className="sidebar-action-header">
              <button
                type="button"
                className="ultron-new-conv-btn"
                onClick={handleNewConversation}
                title="Start a new chat"
              >
                <span className="btn-plus">✎</span>
                <span>New chat</span>
              </button>
            </div>

            <div className="sidebar-section-divider" />

            {/* Projects Section */}
            <div className="sidebar-section-label">Projects</div>
            <div className="sidebar-projects-list">
              <div
                className={`project-list-item ${activeTab === 'workspace' ? 'active' : ''}`}
                onClick={() => setActiveTab('workspace')}
                title="Ultron Local Confined Sandbox (/workspace)"
              >
                <div className="project-item-top">
                  <span className="project-icon">📂</span>
                  <div className="project-texts">
                    <span className="project-title">Ultron Workspace</span>
                    <span className="project-tag">Local Confined Sandbox</span>
                  </div>
                  <span className="project-active-indicator" title="Sandbox Connected">●</span>
                </div>
              </div>

              <div
                className={`project-list-item ${activeTab === 'studio' ? 'active' : ''}`}
                onClick={() => setActiveTab('studio')}
                title="Open Code Studio, Terminal & Live Preview"
              >
                <div className="project-item-top">
                  <span className="project-icon">⚡</span>
                  <div className="project-texts">
                    <span className="project-title">Code Studio & Terminal</span>
                    <span className="project-tag">Live Preview Playground</span>
                  </div>
                  {activeTab === 'studio' && (
                    <span className="project-active-indicator" title="Active">●</span>
                  )}
                </div>
              </div>
            </div>

            <div className="sidebar-section-divider" />

            {/* Recents Section (ChatGPT Chat History) */}
            <div className="sidebar-section-label">Recents</div>
            <div className="sidebar-chat-history-list">
              {/* If current conversation is not yet in saved list, show it at top */}
              {!conversations.some((c) => c.id === conversationId) && (
                <div
                  className={`chat-history-item ${activeTab === 'chat' ? 'active' : ''}`}
                  onClick={() => setActiveTab('chat')}
                >
                  <span className="chat-item-icon">💬</span>
                  <span className="chat-item-title">Current conversation</span>
                </div>
              )}

              {conversations.map((conv) => {
                const isActive = conversationId === conv.id && activeTab === 'chat';
                return (
                  <div
                    key={conv.id}
                    className={`chat-history-item ${isActive ? 'active' : ''}`}
                    onClick={() => handleSelectConversation(conv.id)}
                    title={conv.title}
                  >
                    <span className="chat-item-icon">💬</span>
                    <span className="chat-item-title">{conv.title}</span>
                    <button
                      type="button"
                      className="chat-item-delete-btn"
                      onClick={(e) => void handleDeleteConversation(conv.id, e)}
                      title="Delete conversation"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}

              {conversations.length === 0 && !conversations.some((c) => c.id === conversationId) && (
                <div className="empty-history-text">No past conversations</div>
              )}
            </div>

            {/* Sidebar Footer with Settings & Remote Bridge */}
            <div className="sidebar-footer">
              <button
                type="button"
                className="sidebar-footer-btn"
                onClick={() => setBridgeOpen(true)}
                title="Connect Vercel frontend to your local laptop Ultron server"
              >
                <span className="item-icon">🌐</span>
                <span>{bridgeUrl ? 'Laptop Bridge: Linked' : 'Laptop Bridge (Vercel)'}</span>
              </button>
              <button
                type="button"
                className={`sidebar-footer-btn ${activeTab === 'audit' ? 'active' : ''}`}
                onClick={() => setActiveTab('audit')}
                title="View cryptographic verification, audit log, and security settings"
              >
                <span className="item-icon">⚙️</span>
                <span>Audit & Security Settings</span>
              </button>
            </div>
          </aside>
        )}

        {/* Center Canvas */}
        <main className="ultron-center-canvas">
          {/* Floating Toggle: Open Left Sidebar when collapsed */}
          {!leftSidebarOpen && (
            <button
              type="button"
              className="floating-sidebar-toggle left"
              onClick={() => setLeftSidebarOpen(true)}
              title="Open sidebar"
              aria-label="Open left sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )}

          {/* Floating Toggle: Open Subsystems Sidebar when collapsed */}
          {!rightSidebarOpen && (
            <button
              type="button"
              className="floating-sidebar-toggle right"
              onClick={() => setRightSidebarOpen(true)}
              title="Open Subsystems sidebar"
              aria-label="Open right sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="15" y1="3" x2="15" y2="21" />
              </svg>
            </button>
          )}

          {activeTab === 'chat' && (
            <ChatPanel
              key={conversationId}
              conversationId={conversationId}
              onConversationUpdated={fetchConversations}
              onSwitchToApprovals={() => setActiveTab('approvals')}
              isEmergencyStopped={isStopped}
              initialPrompt={initialPrompt}
              onClearInitialPrompt={() => setInitialPrompt('')}
              onOpenStudio={(filePath, content) => {
                setStudioFile({ path: filePath, content });
                setActiveTab('studio');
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
              <IntegrationsPanel apiBaseUrl="/api" onOpenPlan={() => setActiveTab('plans')} />
            </div>
          )}
        </main>

        {/* Right Sidebar: Subsystems Navigation */}
        {rightSidebarOpen && (
          <aside className="ultron-right-sidebar">
            <div className="subsystems-sidebar-header">
              <div className="subsystems-header-title-group">
                <span className="subsystems-header-label">SUBSYSTEMS</span>
                <span className="subsystems-count-badge">9 Modules</span>
              </div>
              <button
                type="button"
                className="sidebar-close-toggle-btn"
                onClick={() => setRightSidebarOpen(false)}
                title="Close Subsystems sidebar"
                aria-label="Close right sidebar"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                  <line x1="15" y1="3" x2="15" y2="21" />
                </svg>
              </button>
            </div>

            <nav className="ultron-sidebar-nav" aria-label="Main Subsystems">
              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'chat' ? 'active' : ''}`}
                onClick={() => setActiveTab('chat')}
              >
                <span className="item-icon">💬</span>
                <span className="item-label">Chat & Planning</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'studio' ? 'active' : ''}`}
                onClick={() => setActiveTab('studio')}
              >
                <span className="item-icon">⚡</span>
                <span className="item-label">Code Studio & Terminal</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'plans' ? 'active' : ''}`}
                onClick={() => setActiveTab('plans')}
              >
                <span className="item-icon">⚡</span>
                <span className="item-label">Multi-Step Plans</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'approvals' ? 'active' : ''}`}
                onClick={() => setActiveTab('approvals')}
              >
                <span className="item-icon">⚖️</span>
                <span className="item-label">Approvals Queue</span>
                {pendingCount > 0 && <span className="sidebar-badge">{pendingCount}</span>}
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'tasks' ? 'active' : ''}`}
                onClick={() => setActiveTab('tasks')}
              >
                <span className="item-icon">📋</span>
                <span className="item-label">Tasks Management</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'workspace' ? 'active' : ''}`}
                onClick={() => setActiveTab('workspace')}
              >
                <span className="item-icon">📁</span>
                <span className="item-label">Workspace Files</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'memory' ? 'active' : ''}`}
                onClick={() => setActiveTab('memory')}
              >
                <span className="item-icon">🧠</span>
                <span className="item-label">Memory Subsystem</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'audit' ? 'active' : ''}`}
                onClick={() => setActiveTab('audit')}
              >
                <span className="item-icon">🛡️</span>
                <span className="item-label">Audit Integrity</span>
              </button>

              <button
                type="button"
                className={`sidebar-nav-item ${activeTab === 'integrations' ? 'active' : ''}`}
                onClick={() => setActiveTab('integrations')}
              >
                <span className="item-icon">🔌</span>
                <span className="item-label">Integrations Hub</span>
              </button>
            </nav>

            <div className="subsystems-sidebar-footer">
              <div className="quick-macros-bar">
                <span className="quick-macros-label">Quick JARVIS Actions</span>
                <div className="quick-macros-grid">
                  <button
                    type="button"
                    className="quick-macro-chip"
                    onClick={() => {
                      setInitialPrompt('give me my morning briefing');
                      setActiveTab('chat');
                    }}
                  >
                    ☀️ Briefing
                  </button>
                  <button
                    type="button"
                    className="quick-macro-chip"
                    onClick={() => {
                      setInitialPrompt('what is on my screen');
                      setActiveTab('chat');
                    }}
                  >
                    👁️ Screen
                  </button>
                  <button
                    type="button"
                    className="quick-macro-chip"
                    onClick={() => {
                      setInitialPrompt('start coding mode');
                      setActiveTab('chat');
                    }}
                  >
                    💻 Coding
                  </button>
                  <button
                    type="button"
                    className="quick-macro-chip"
                    onClick={() => {
                      setInitialPrompt('read clipboard');
                      setActiveTab('chat');
                    }}
                  >
                    📋 Clipboard
                  </button>
                </div>
              </div>
              <div className="pipeline-status">
                <span className="status-label">
                  {bridgeUrl ? 'Bridge: Remote' : 'Execution Guard'}
                </span>
                <span className="status-badge">
                  {bridgeUrl ? 'Vercel → Laptop' : 'Sandboxed & Active'}
                </span>
              </div>
            </div>
          </aside>
        )}
      </div>

      {bridgeOpen && (
        <div className="ultron-modal-backdrop" onClick={() => setBridgeOpen(false)}>
          <div className="ultron-modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>🌐 Laptop Bridge (Vercel ↔ Local ULTRON)</h3>
            <p className="ultron-modal-desc">
              Connect this frontend (e.g. deployed on Vercel) to your laptop&apos;s local Ultron API via a secure HTTPS tunnel (Cloudflare Tunnel / Tailscale). Stored only in your browser.
            </p>
            <label className="ultron-modal-label">
              Laptop Backend URL
              <input
                type="url"
                className="ultron-modal-input"
                placeholder="https://ultron-laptop.trycloudflare.com"
                value={bridgeUrl}
                onChange={(e) => setBridgeUrl(e.target.value)}
              />
            </label>
            <label className="ultron-modal-label">
              Local API Token (from data/api-token)
              <input
                type="password"
                className="ultron-modal-input"
                placeholder="Paste bearer token..."
                value={bridgeToken}
                onChange={(e) => setBridgeToken(e.target.value)}
              />
            </label>
            <div className="ultron-modal-actions">
              {bridgeTestStatus && (
                <span className="ultron-modal-desc" style={{ marginRight: 'auto', alignSelf: 'center' }}>
                  {bridgeTestStatus}
                </span>
              )}
              <button
                type="button"
                className="ultron-modal-btn secondary"
                onClick={() => void handleTestBridgeConnection()}
              >
                Test Link
              </button>
              <button
                type="button"
                className="ultron-modal-btn secondary"
                onClick={() => {
                  setBridgeUrl('');
                  setBridgeToken('');
                  setBridgeTestStatus('');
                  saveBridgeConfig({ apiUrl: '', apiToken: '' });
                  setBridgeOpen(false);
                }}
              >
                Reset Localhost
              </button>
              <button
                type="button"
                className="ultron-modal-btn primary"
                onClick={() => {
                  saveBridgeConfig({ apiUrl: bridgeUrl, apiToken: bridgeToken });
                  setBridgeOpen(false);
                }}
              >
                Save & Connect
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
