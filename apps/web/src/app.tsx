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

type Tab =
  'chat' | 'plans' | 'approvals' | 'tasks' | 'workspace' | 'memory' | 'audit' | 'integrations';

const TAB_LABELS: Record<Tab, string> = {
  chat: 'Chat & Planning',
  plans: 'Multi-Step Plans',
  approvals: 'Approvals Queue',
  tasks: 'Task Management',
  workspace: 'Workspace Files',
  memory: 'Memory Subsystem',
  audit: 'Audit Integrity',
  integrations: 'Integrations & Routines'
};

export function App() {
  const [activeTab, setActiveTab] = useState<Tab>('chat');
  const [emergencyStatus, setEmergencyStatus] = useState<EmergencyStopStatus | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [initialPrompt, setInitialPrompt] = useState<string>('');
  const [conversationKey, setConversationKey] = useState(0);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [notificationPermission, setNotificationPermission] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'default'
  );
  const prevPendingRef = useRef(0);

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
    try {
      localStorage.removeItem('ultron_chat_messages_v1');
    } catch {
      // ignore
    }
    void fetch('/api/v1/chat/messages', { method: 'DELETE' }).catch(() => undefined);
    setConversationKey((prev) => prev + 1);
    setInitialPrompt('');
    setActiveTab('chat');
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
              title="Toggle Left Sidebar"
            >
              ◫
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

          {/* Inspector Drawer Toggle */}
          <button
            type="button"
            className={`nav-toggle-btn ${rightSidebarOpen ? 'active' : ''}`}
            onClick={() => setRightSidebarOpen((prev) => !prev)}
            title="Toggle Context & Overview Inspector"
          >
            <span>⧉</span>
            <span className="toggle-btn-label">Overview</span>
          </button>
        </div>
      </header>

      {/* 2. Main Three-Column Workspace Layout */}
      <div className="ultron-workspace-body">
        {/* Left Sidebar */}
        {leftSidebarOpen && (
          <aside className="ultron-left-sidebar">
            {/* New Conversation Button */}
            <div className="sidebar-action-header">
              <button
                type="button"
                className="ultron-new-conv-btn"
                onClick={handleNewConversation}
                title="Start a fresh chat and planning session"
              >
                <span className="btn-plus">+</span>
                <span>New Conversation</span>
              </button>
            </div>

            {/* Subsystems Navigation */}
            <div className="sidebar-section-label">Subsystems</div>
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

            <div className="sidebar-section-divider" />

            {/* Active Workspace Sandbox Card */}
            <div className="sidebar-workspace-card">
              <div className="workspace-card-header">
                <span className="card-label">Active Workspace</span>
              </div>
              <div
                className={`workspace-folder-item ${activeTab === 'workspace' ? 'active' : ''}`}
                onClick={() => setActiveTab('workspace')}
                title="Open confined workspace files"
              >
                <span className="folder-icon">📁</span>
                <div className="folder-texts">
                  <span className="folder-name">Ultron Workspace</span>
                  <span className="folder-sub">Local Confined Sandbox</span>
                </div>
              </div>
            </div>

            {/* Sidebar Footer */}
            <div className="sidebar-footer">
              <button
                type="button"
                className="sidebar-footer-btn"
                onClick={() => setActiveTab('audit')}
                title="View cryptographic verification and audit log"
              >
                <span className="item-icon">⚙️</span>
                <span>Audit & Security Settings</span>
              </button>
            </div>
          </aside>
        )}

        {/* Center Canvas */}
        <main className="ultron-center-canvas">
          {activeTab === 'chat' && (
            <ChatPanel
              key={conversationKey}
              onSwitchToApprovals={() => setActiveTab('approvals')}
              isEmergencyStopped={isStopped}
              initialPrompt={initialPrompt}
              onClearInitialPrompt={() => setInitialPrompt('')}
            />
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

        {/* Right Inspector ("Overview / Context") Panel */}
        {rightSidebarOpen && (
          <aside className="ultron-right-inspector">
            <div className="inspector-header">
              <span className="inspector-title">System Context</span>
              <button
                type="button"
                className="nav-icon-btn"
                onClick={() => setRightSidebarOpen(false)}
                title="Close Inspector"
              >
                ✕
              </button>
            </div>

            <div className="inspector-items-list">
              {/* Approvals Review Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'approvals' ? 'active' : ''}`}
                onClick={() => setActiveTab('approvals')}
                title="Open Approvals Queue"
              >
                <span className="item-icon">⚖️</span>
                <div className="item-texts">
                  <span className="item-name">Approvals Queue</span>
                  <span className="item-sub">
                    {pendingCount === 0
                      ? '0 pending approvals'
                      : `${pendingCount} awaiting authorization`}
                  </span>
                </div>
                {pendingCount > 0 && <span className="sidebar-badge">{pendingCount}</span>}
              </button>

              {/* Workspace Files Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'workspace' ? 'active' : ''}`}
                onClick={() => setActiveTab('workspace')}
                title="Open Workspace Files"
              >
                <span className="item-icon">📁</span>
                <div className="item-texts">
                  <span className="item-name">Workspace Files</span>
                  <span className="item-sub">Local confined sandbox directory</span>
                </div>
              </button>

              {/* Tasks Board Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'tasks' ? 'active' : ''}`}
                onClick={() => setActiveTab('tasks')}
                title="Open Task Management"
              >
                <span className="item-icon">📋</span>
                <div className="item-texts">
                  <span className="item-name">Task Management</span>
                  <span className="item-sub">Automated & user-created tasks</span>
                </div>
              </button>

              {/* Memory Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'memory' ? 'active' : ''}`}
                onClick={() => setActiveTab('memory')}
                title="Open Memory Subsystem"
              >
                <span className="item-icon">🧠</span>
                <div className="item-texts">
                  <span className="item-name">Deterministic Memory</span>
                  <span className="item-sub">Key-value facts & contextual recall</span>
                </div>
              </button>

              {/* Audit Integrity Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'audit' ? 'active' : ''}`}
                onClick={() => setActiveTab('audit')}
                title="Open Audit Integrity"
              >
                <span className="item-icon">🛡️</span>
                <div className="item-texts">
                  <span className="item-name">Audit Integrity</span>
                  <span className="item-sub">Cryptographic SHA-256 seal</span>
                </div>
              </button>

              {/* Integrations Hub Card */}
              <button
                type="button"
                className={`inspector-item-btn ${activeTab === 'integrations' ? 'active' : ''}`}
                onClick={() => setActiveTab('integrations')}
                title="Open Integrations & Routines Hub"
              >
                <span className="item-icon">🔌</span>
                <div className="item-texts">
                  <span className="item-name">Integrations Hub</span>
                  <span className="item-sub">Google Workspace, Docker & Routines</span>
                </div>
              </button>
            </div>

            <div className="inspector-footer">
              <div className="pipeline-status">
                <span className="status-label">Execution Guard</span>
                <span className="status-badge">Sandboxed & Active</span>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
