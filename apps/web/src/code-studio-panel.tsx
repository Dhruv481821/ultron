import React, { useEffect, useRef, useState } from 'react';
import type { WorkspaceFileEntry, WorkspaceFileList } from '@ultron/contracts';
import { beautifyCode, getFileIcon } from './tool-renderers.js';

interface TerminalLog {
  id: string;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timestamp: string;
}

interface CodeStudioPanelProps {
  initialPath?: string | undefined;
  initialContent?: string | undefined;
  onSendToChat?: ((prompt: string) => void) | undefined;
}

type ViewportSize = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<ViewportSize, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '375px'
};

export function CodeStudioPanel({
  initialPath,
  initialContent,
  onSendToChat
}: CodeStudioPanelProps) {
  // Terminal drawer open state (toggled via Ctrl + ` or toggle button)
  const [isTerminalOpen, setIsTerminalOpen] = useState<boolean>(false);
  const terminalInputRef = useRef<HTMLInputElement>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);

  // File management
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<string>(initialPath || 'index.html');
  const [codeContent, setCodeContent] = useState<string>(initialContent || '');
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  // Terminal state
  const [terminalInput, setTerminalInput] = useState<string>('');
  const [terminalLogs, setTerminalLogs] = useState<TerminalLog[]>([
    {
      id: 'welcome',
      command: 'system.ready',
      exitCode: 0,
      stdout:
        'ULTRON Workspace Terminal v1.0 [Confined Sandbox]\nReady for commands. Type any shell or workspace command (e.g. dir, cat index.html, node -v).',
      stderr: '',
      durationMs: 0,
      timestamp: new Date().toLocaleTimeString()
    }
  ]);
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [isRunningCommand, setIsRunningCommand] = useState<boolean>(false);
  const terminalEndRef = useRef<HTMLDivElement>(null);

  // Preview state
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [previewKey, setPreviewKey] = useState<number>(0);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Fetch workspace files list
  const fetchFiles = async () => {
    try {
      const res = await fetch('/api/v1/workspace/files');
      if (res.ok) {
        const data = (await res.json()) as WorkspaceFileList;
        setFiles(data.files || []);
        if (data.root) setWorkspaceRoot(data.root);

        // If no file currently selected or selected file doesn't exist, select first html or file
        if (!selectedFile && data.files?.length > 0) {
          const htmlFile = data.files.find((f) => f.name.endsWith('.html'));
          const target = htmlFile ? htmlFile.path : data.files[0]?.path;
          if (target) {
            void loadFileContent(target);
          }
        }
      }
    } catch {
      // ignore
    }
  };

  // Load content of a specific workspace file
  const loadFileContent = async (filePath: string) => {
    try {
      setSelectedFile(filePath);
      const res = await fetch(`/api/v1/workspace/files/content?path=${encodeURIComponent(filePath)}`);
      if (res.ok) {
        const data = (await res.json()) as { content: string };
        setCodeContent(data.content || '');
        setIsDirty(false);
        setSaveStatus(null);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void fetchFiles();
    if (initialPath) {
      if (initialContent) {
        setSelectedFile(initialPath);
        setCodeContent(initialContent);
      } else {
        void loadFileContent(initialPath);
      }
    } else {
      // If index.html exists, load it
      void loadFileContent('index.html');
    }
  }, []);

  // Global Ctrl + ` / Cmd + ` shortcut to toggle Terminal drawer
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        setIsTerminalOpen((prev) => {
          const next = !prev;
          if (next) {
            setTimeout(() => terminalInputRef.current?.focus(), 50);
          } else {
            setTimeout(() => editorTextareaRef.current?.focus(), 50);
          }
          return next;
        });
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Scroll terminal to bottom on new output
  useEffect(() => {
    if (typeof terminalEndRef.current?.scrollIntoView === 'function') {
      terminalEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [terminalLogs]);

  // Save code back to workspace
  const handleSaveCode = async () => {
    if (!selectedFile) return;
    try {
      setSaveStatus('Saving...');
      const res = await fetch('/api/v1/workspace/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedFile, content: codeContent })
      });
      if (res.ok) {
        setIsDirty(false);
        setSaveStatus('✓ Saved');
        setPreviewKey((k) => k + 1);
        void fetchFiles();
        setTimeout(() => setSaveStatus(null), 2500);
      } else {
        setSaveStatus('❌ Failed to save');
      }
    } catch (err) {
      setSaveStatus(`❌ Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Format / beautify code
  const handleFormatCode = () => {
    const formatted = beautifyCode(codeContent, selectedFile);
    setCodeContent(formatted);
    setIsDirty(true);
  };

  // Execute terminal command
  const handleRunCommand = async (cmdToRun?: string) => {
    const command = (cmdToRun ?? terminalInput).trim();
    if (!command) return;

    if (command.toLowerCase() === 'clear' || command.toLowerCase() === 'cls') {
      setTerminalLogs([]);
      setTerminalInput('');
      return;
    }

    setCommandHistory((prev) => [command, ...prev.filter((c) => c !== command)]);
    setHistoryIndex(-1);
    setTerminalInput('');
    setIsRunningCommand(true);

    try {
      const res = await fetch('/api/v1/workspace/terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command })
      });

      if (res.ok) {
        const data = (await res.json()) as {
          exitCode: number;
          stdout: string;
          stderr: string;
          durationMs: number;
        };
        setTerminalLogs((prev) => [
          ...prev,
          {
            id: `log-${Date.now()}`,
            command,
            exitCode: data.exitCode,
            stdout: data.stdout || '',
            stderr: data.stderr || '',
            durationMs: data.durationMs || 0,
            timestamp: new Date().toLocaleTimeString()
          }
        ]);
        // Refresh files in case command created or altered files
        void fetchFiles();
      } else {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setTerminalLogs((prev) => [
          ...prev,
          {
            id: `log-${Date.now()}`,
            command,
            exitCode: -1,
            stdout: '',
            stderr: errJson.error?.message || `HTTP ${res.status}`,
            durationMs: 0,
            timestamp: new Date().toLocaleTimeString()
          }
        ]);
      }
    } catch (err) {
      setTerminalLogs((prev) => [
        ...prev,
        {
          id: `log-${Date.now()}`,
          command,
          exitCode: -1,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
          durationMs: 0,
          timestamp: new Date().toLocaleTimeString()
        }
      ]);
    } finally {
      setIsRunningCommand(false);
    }
  };

  // Handle terminal arrow history and shortcut closing
  const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.code === 'Backquote')) {
      e.preventDefault();
      setIsTerminalOpen(false);
      setTimeout(() => editorTextareaRef.current?.focus(), 50);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleRunCommand();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commandHistory.length === 0) return;
      const nextIdx = Math.min(historyIndex + 1, commandHistory.length - 1);
      setHistoryIndex(nextIdx);
      const histCmd = commandHistory[nextIdx];
      if (histCmd) setTerminalInput(histCmd);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setTerminalInput('');
      } else {
        const nextIdx = historyIndex - 1;
        setHistoryIndex(nextIdx);
        const histCmd = commandHistory[nextIdx];
        if (histCmd) setTerminalInput(histCmd);
      }
    }
  };

  // Keyboard shortcut Ctrl+S (save) and Ctrl+` (toggle terminal)
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '`' || e.code === 'Backquote')) {
      e.preventDefault();
      setIsTerminalOpen(true);
      setTimeout(() => terminalInputRef.current?.focus(), 50);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      void handleSaveCode();
    }
  };

  // Open preview in new browser tab
  const handleOpenInNewTab = () => {
    try {
      const blob = new Blob([codeContent], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch {
      // ignore
    }
  };

  const lineCount = codeContent ? codeContent.split('\n').length : 0;
  const isHtml =
    selectedFile.toLowerCase().endsWith('.html') ||
    selectedFile.toLowerCase().endsWith('.htm') ||
    codeContent.includes('<html') ||
    codeContent.includes('<!DOCTYPE');

  return (
    <div className="code-studio-panel">
      {/* Studio Header Bar */}
      <div className="studio-topbar">
        <div className="studio-title-group">
          <span className="studio-icon">⚡</span>
          <div>
            <h2 className="studio-title">Code Studio & Live Preview</h2>
            <span className="studio-subtitle">
              Confined Workspace Sandbox: <code>{workspaceRoot || './workspace'}</code>
            </span>
          </div>
        </div>

        <div className="studio-top-actions">
          {/* Integrated Terminal Toggle with Shortcut Badge */}
          <button
            type="button"
            className={`studio-btn terminal-toggle-btn ${isTerminalOpen ? 'active' : ''}`}
            onClick={() => {
              setIsTerminalOpen((prev) => {
                const next = !prev;
                if (next) {
                  setTimeout(() => terminalInputRef.current?.focus(), 50);
                } else {
                  setTimeout(() => editorTextareaRef.current?.focus(), 50);
                }
                return next;
              });
            }}
            title="Toggle Integrated Terminal Drawer (Ctrl + `)"
          >
            <span className="terminal-btn-icon">&gt;_</span>
            <span>Terminal</span>
            <kbd className="terminal-shortcut-kbd">Ctrl + `</kbd>
          </button>

          <button
            type="button"
            className="studio-btn"
            onClick={() => void fetchFiles()}
            title="Refresh workspace files"
          >
            🔄 Refresh Files
          </button>
          {onSendToChat && (
            <button
              type="button"
              className="studio-btn primary"
              onClick={() =>
                onSendToChat(
                  `Here is my current ${selectedFile}:\n\`\`\`html\n${codeContent.slice(0, 1500)}\n\`\`\`\nCan you review or update this?`
                )
              }
            >
              💬 Ask Ultron in Chat
            </button>
          )}
        </div>
      </div>

      {/* Main Two-Screen Split Layout: Screen 1 (Code Editor) & Screen 2 (Code Result) */}
      <div className="studio-split-container">
        {/* SCREEN 1 (Left Screen): Where you write the code */}
        <div className="studio-left-pane studio-editor-view">
          <div className="editor-action-bar">
            <div className="editor-meta">
              <span className="screen-badge">Screen 1</span>
              <span className="editor-file-label">Code Editor:</span>

              {/* Quick File Switcher Dropdown */}
              <div className="file-switcher">
                <span className="switcher-icon">{getFileIcon(selectedFile)}</span>
                <select
                  value={selectedFile}
                  onChange={(e) => void loadFileContent(e.target.value)}
                  className="file-select-dropdown"
                  title="Select workspace file to write or edit"
                >
                  {files.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.name}
                    </option>
                  ))}
                  {!files.some((f) => f.path === selectedFile) && (
                    <option value={selectedFile}>{selectedFile}</option>
                  )}
                </select>
              </div>

              <span className="editor-line-badge">{lineCount} lines</span>
              {isDirty && <span className="tab-dirty-indicator" title="Unsaved changes">●</span>}
              {saveStatus && <span className="save-status-msg">{saveStatus}</span>}
            </div>

            <div className="editor-actions">
              <button
                type="button"
                className="editor-btn"
                onClick={handleFormatCode}
                title="Beautify & indent code cleanly"
              >
                ✨ Format Code
              </button>
              <button
                type="button"
                className="editor-btn save-btn"
                onClick={() => void handleSaveCode()}
                title="Save changes (Ctrl+S)"
              >
                💾 Save (Ctrl+S)
              </button>
            </div>
          </div>

          {/* Code TextArea */}
          <div className="editor-canvas">
            <textarea
              ref={editorTextareaRef}
              value={codeContent}
              onChange={(e) => {
                setCodeContent(e.target.value);
                setIsDirty(true);
              }}
              onKeyDown={handleEditorKeyDown}
              className="editor-textarea"
              placeholder="Write your HTML/CSS/JS code here..."
              spellCheck={false}
            />
          </div>
        </div>

        {/* SCREEN 2 (Right Screen): Where you check the code result live */}
        <div className="studio-right-pane studio-preview-screen">
          {/* Browser Chrome Header */}
          <div className="browser-chrome-bar">
            {/* Window control dots */}
            <div className="browser-dots">
              <span className="browser-dot dot-red" />
              <span className="browser-dot dot-yellow" />
              <span className="browser-dot dot-green" />
            </div>

            {/* Screen 2 Indicator & Mock URL Address Bar */}
            <span className="screen-badge">Screen 2 • Result</span>
            <div className="browser-address-bar">
              <span className="address-lock">🔒</span>
              <span className="address-url">
                sandbox://workspace/{selectedFile || 'index.html'}
              </span>
            </div>

            {/* Viewport Presets */}
            <div className="viewport-toggle-group">
              <button
                type="button"
                className={`viewport-btn ${viewport === 'desktop' ? 'active' : ''}`}
                onClick={() => setViewport('desktop')}
                title="Desktop View (100%)"
              >
                🖥️ Desktop
              </button>
              <button
                type="button"
                className={`viewport-btn ${viewport === 'tablet' ? 'active' : ''}`}
                onClick={() => setViewport('tablet')}
                title="Tablet View (768px)"
              >
                📟 Tablet
              </button>
              <button
                type="button"
                className={`viewport-btn ${viewport === 'mobile' ? 'active' : ''}`}
                onClick={() => setViewport('mobile')}
                title="Mobile View (375px)"
              >
                📱 Mobile
              </button>
            </div>

            {/* Action Buttons */}
            <div className="browser-actions">
              <button
                type="button"
                className="browser-btn"
                onClick={() => setPreviewKey((k) => k + 1)}
                title="Reload preview"
              >
                🔄 Refresh
              </button>
              <button
                type="button"
                className="browser-btn"
                onClick={handleOpenInNewTab}
                title="Open in new window"
              >
                ↗ Popout
              </button>
            </div>
          </div>

          {/* Sandboxed Live Iframe Container */}
          <div className="sandbox-viewport-wrapper">
            <div
              className="sandbox-viewport-container"
              style={{ width: VIEWPORT_WIDTHS[viewport] }}
            >
              {isHtml ? (
                <iframe
                  key={previewKey}
                  srcDoc={codeContent}
                  sandbox="allow-scripts allow-modals"
                  title="ULTRON Live Code Preview"
                  className="sandbox-live-iframe"
                  onError={() => setPreviewError('Failed to render sandboxed document')}
                />
              ) : (
                <div className="non-html-placeholder">
                  <span className="placeholder-icon">📄</span>
                  <h3>Preview not available for this file type</h3>
                  <p>
                    Select an <code>.html</code> file (e.g. <code>index.html</code>) or add HTML/CSS
                    to see interactive live rendering.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Preview Status Bar */}
          <div className="preview-footer-bar">
            <span className="preview-status-pill">
              <span className="status-indicator-green">●</span> Live Interactive Engine
            </span>
            <span className="preview-meta">
              Mode: {viewport} • Size: {VIEWPORT_WIDTHS[viewport]} • Updates real-time
            </span>
          </div>
        </div>
      </div>

      {/* INTEGRATED BOTTOM TERMINAL DRAWER (Toggled by Ctrl + Backtick) */}
      {isTerminalOpen && (
        <div className="studio-bottom-terminal-drawer" role="region" aria-label="Integrated Terminal">
          <div className="terminal-drawer-header">
            <div className="terminal-drawer-title-group">
              <span className="terminal-drawer-icon">&gt;_</span>
              <span className="terminal-drawer-title">TERMINAL</span>
              <span className="terminal-shortcut-pill">Ctrl + `</span>
              <span className="terminal-status-dot">●</span>
              <span className="terminal-subtitle">workspace shell • local confined runner</span>
            </div>

            <div className="terminal-drawer-actions">
              <div className="terminal-quick-pills">
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleRunCommand('dir')}
                >
                  dir / ls
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleRunCommand(`type ${selectedFile}`)}
                >
                  cat {selectedFile}
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleRunCommand('node -v')}
                >
                  node -v
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => void handleRunCommand('clear')}
                >
                  clear
                </button>
              </div>

              <button
                type="button"
                className="terminal-drawer-close-btn"
                onClick={() => {
                  setIsTerminalOpen(false);
                  setTimeout(() => editorTextareaRef.current?.focus(), 50);
                }}
                title="Close Terminal (Ctrl + `)"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Output History Screen */}
          <div className="terminal-screen" role="log" aria-live="polite">
            {terminalLogs.map((log) => (
              <div key={log.id} className="terminal-log-entry">
                <div className="terminal-cmd-line">
                  <span className="terminal-prompt-user">ultron@workspace</span>
                  <span className="terminal-prompt-sep">:</span>
                  <span className="terminal-prompt-path">~</span>
                  <span className="terminal-prompt-dollar">$</span>
                  <span className="terminal-cmd-text">{log.command}</span>
                  <span className="terminal-cmd-meta">
                    {log.exitCode === 0 ? (
                      <span className="exit-badge exit-success">0 ({log.durationMs}ms)</span>
                    ) : (
                      <span className="exit-badge exit-fail">code {log.exitCode}</span>
                    )}
                    <span className="terminal-time">{log.timestamp}</span>
                  </span>
                </div>

                {log.stdout && <pre className="terminal-stdout">{log.stdout}</pre>}
                {log.stderr && <pre className="terminal-stderr">{log.stderr}</pre>}
              </div>
            ))}
            {isRunningCommand && (
              <div className="terminal-running-spinner">
                <span className="spinner-icon">⚡</span> Running command in sandbox...
              </div>
            )}
            <div ref={terminalEndRef} />
          </div>

          {/* Terminal Input Bar */}
          <div className="terminal-input-bar">
            <span className="input-prompt">&gt;</span>
            <input
              ref={terminalInputRef}
              type="text"
              value={terminalInput}
              onChange={(e) => setTerminalInput(e.target.value)}
              onKeyDown={handleTerminalKeyDown}
              placeholder="Type shell command (e.g. dir, cat index.html, node test.js)..."
              className="terminal-input-field"
              disabled={isRunningCommand}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={() => void handleRunCommand()}
              className="terminal-exec-btn"
              disabled={isRunningCommand || !terminalInput.trim()}
            >
              Run ⏎
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
