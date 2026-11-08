import React, { useEffect, useState } from 'react';
import type { WorkspaceFileEntry, WorkspaceFileList } from '@ultron/contracts';
import { MarkdownView } from './markdown-view.js';

interface WorkspacePanelProps {
  onSendToChat?: (prompt: string) => void;
}

function getFileIcon(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'md':
      return '📝';
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'py':
    case 'sh':
      return '💻';
    case 'json':
    case 'yaml':
    case 'yml':
    case 'toml':
    case 'env':
      return '⚙️';
    case 'sql':
      return '🗄️';
    default:
      return '📄';
  }
}

export function WorkspacePanel({ onSendToChat }: WorkspacePanelProps) {
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Search filter
  const [search, setSearch] = useState('');

  // Selected file for viewer / editor
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingContent, setLoadingContent] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');

  // New file modal / form
  const [isCreating, setIsCreating] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [newFileContent, setNewFileContent] = useState('');

  const fetchFiles = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch('/api/v1/workspace/files');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as WorkspaceFileList;
      setFiles(data.files);
      setWorkspaceRoot(data.root);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace files');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchFiles();
  }, []);

  const handleSelectFile = async (filePath: string) => {
    try {
      setSelectedPath(filePath);
      setLoadingContent(true);
      setError(null);
      setSuccessMsg(null);
      // Default to preview mode for markdown files, edit for others
      setEditorMode(filePath.toLowerCase().endsWith('.md') ? 'preview' : 'edit');

      const res = await fetch(
        `/api/v1/workspace/files/content?path=${encodeURIComponent(filePath)}`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { content: string };
      setFileContent(data.content);
      setIsDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file content');
    } finally {
      setLoadingContent(false);
    }
  };

  const handleSaveFile = async () => {
    if (!selectedPath) return;
    try {
      setLoadingContent(true);
      setError(null);
      const res = await fetch('/api/v1/workspace/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedPath, content: fileContent })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSuccessMsg(`Saved '${selectedPath}' successfully.`);
      setIsDirty(false);
      void fetchFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file');
    } finally {
      setLoadingContent(false);
    }
  };

  const handleDeleteFile = async (filePath: string) => {
    if (!window.confirm(`Permanently delete '${filePath}' from workspace sandbox?`)) return;
    try {
      setLoading(true);
      const res = await fetch(`/api/v1/workspace/files?path=${encodeURIComponent(filePath)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSuccessMsg(`Deleted '${filePath}'.`);
      if (selectedPath === filePath) {
        setSelectedPath(null);
        setFileContent('');
      }
      void fetchFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete file');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFilePath.trim()) return;
    try {
      setLoading(true);
      setError(null);
      const res = await fetch('/api/v1/workspace/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: newFilePath.trim(), content: newFileContent })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSuccessMsg(`Created '${newFilePath.trim()}'.`);
      setIsCreating(false);
      const createdPath = newFilePath.trim();
      setNewFilePath('');
      setNewFileContent('');
      await fetchFiles();
      void handleSelectFile(createdPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create file');
    } finally {
      setLoading(false);
    }
  };

  // Keyboard shortcut Ctrl+S or Cmd+S to save
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      void handleSaveFile();
    }
  };

  const filteredFiles = files.filter(
    (f) =>
      (f.name || f.path || '').toLowerCase().includes(search.toLowerCase()) ||
      (f.path || '').toLowerCase().includes(search.toLowerCase())
  );

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
  };

  const lineCount = fileContent ? fileContent.split('\n').length : 0;
  const isMarkdown = selectedPath?.toLowerCase().endsWith('.md') ?? false;

  return (
    <div className="panel workspace-files-panel">
      <div className="panel-header">
        <div className="workspace-header-title">
          <h2>📁 Confined Workspace Files</h2>
          <span className="workspace-header-sub">
            Path: <code>{workspaceRoot || 'ULTRON_WORKSPACE_DIR'}</code>
          </span>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className="action-btn"
            onClick={() => setIsCreating((prev) => !prev)}
            style={{ background: '#3b82f6', color: '#fff', border: 'none' }}
          >
            {isCreating ? '✕ Cancel' : '+ New File'}
          </button>
          <button
            type="button"
            className="action-btn"
            onClick={() => void fetchFiles()}
            disabled={loading}
          >
            🔄 Refresh
          </button>
        </div>
      </div>

      {error && <div className="alert-banner error-banner">{error}</div>}
      {successMsg && <div className="alert-banner success-banner">{successMsg}</div>}

      {isCreating && (
        <form
          onSubmit={handleCreateFile}
          className="creation-card"
          style={{ marginBottom: '16px' }}
        >
          <h3>Create New File in Workspace Sandbox</h3>
          <div className="form-group">
            <label htmlFor="new-file-path">
              Relative Path (e.g. <code>notes.md</code> or <code>src/index.js</code>):
            </label>
            <input
              id="new-file-path"
              type="text"
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              placeholder="filename.ext"
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="new-file-content">Initial Content:</label>
            <textarea
              id="new-file-content"
              value={newFileContent}
              onChange={(e) => setNewFileContent(e.target.value)}
              rows={4}
              placeholder="Write initial content here..."
            />
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="submit"
              className="action-btn"
              style={{ background: '#10b981', color: '#fff', border: 'none' }}
              disabled={loading}
            >
              ✓ Save New File
            </button>
            <button type="button" className="action-btn" onClick={() => setIsCreating(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div
        className="workspace-grid-layout"
        style={{
          display: 'grid',
          gridTemplateColumns: selectedPath ? '320px 1fr' : '1fr',
          gap: '16px',
          alignItems: 'start'
        }}
      >
        {/* Left column: File Explorer List */}
        <div className="workspace-file-browser">
          <div style={{ marginBottom: '12px' }}>
            <input
              type="text"
              placeholder="Filter workspace files..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="search-input"
              style={{ width: '100%', boxSizing: 'border-box' }}
            />
          </div>

          <div className="task-list" style={{ maxHeight: '640px', overflowY: 'auto' }}>
            {loading && files.length === 0 ? (
              <div className="empty-state">Loading workspace...</div>
            ) : filteredFiles.length === 0 ? (
              <div className="empty-state">
                {files.length === 0
                  ? 'Workspace directory is currently empty. Use "+ New File" or ask ULTRON in chat to write a file!'
                  : 'No files match your search query.'}
              </div>
            ) : (
              filteredFiles.map((file) => {
                const icon = file.type === 'directory' ? '📁' : getFileIcon(file.name);
                const isSelected = selectedPath === file.path;

                return (
                  <div
                    key={file.path}
                    className={`task-card ${isSelected ? 'active-task' : ''}`}
                    onClick={() => {
                      if (file.type === 'file') {
                        void handleSelectFile(file.path);
                      }
                    }}
                    style={{
                      cursor: file.type === 'file' ? 'pointer' : 'default',
                      borderLeft: isSelected ? '4px solid #58a6ff' : undefined,
                      padding: '10px 12px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                    >
                      <div
                        style={{
                          fontWeight: 600,
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px'
                        }}
                      >
                        <span>{icon}</span>
                        <span title={file.path}>{file.name}</span>
                      </div>
                      <span style={{ fontSize: '11px', color: '#8b949e' }}>
                        {file.type === 'file' ? formatBytes(file.sizeBytes) : 'dir'}
                      </span>
                    </div>

                    <div style={{ fontSize: '11px', color: '#6e7681', marginTop: '4px' }}>
                      <code>{file.path}</code>
                    </div>

                    {file.type === 'file' && (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'flex-end',
                          gap: '6px',
                          marginTop: '8px'
                        }}
                      >
                        <button
                          type="button"
                          className="status-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteFile(file.path);
                          }}
                          style={{ color: '#f87171', borderColor: '#f87171' }}
                          title="Delete file"
                        >
                          🗑
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right column: Enhanced Code / Markdown Editor & Viewer */}
        {selectedPath && (
          <div
            className="creation-card file-editor-card"
            style={{ display: 'flex', flexDirection: 'column' }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '12px',
                flexWrap: 'wrap',
                gap: '8px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '1.2rem' }}>{getFileIcon(selectedPath)}</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1rem', color: '#f0f6fc' }}>{selectedPath}</h3>
                  {isDirty && (
                    <span style={{ color: '#e3b341', fontSize: '11px', fontWeight: 600 }}>
                      ● Unsaved Changes (Press Ctrl+S to save)
                    </span>
                  )}
                </div>
              </div>

              {/* View / Edit Mode Switch for Markdown */}
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {isMarkdown && (
                  <div
                    className="editor-mode-toggle"
                    style={{
                      display: 'flex',
                      background: '#161b22',
                      borderRadius: '6px',
                      border: '1px solid #30363d',
                      overflow: 'hidden'
                    }}
                  >
                    <button
                      type="button"
                      style={{
                        padding: '4px 10px',
                        background: editorMode === 'preview' ? '#21262d' : 'transparent',
                        color: editorMode === 'preview' ? '#58a6ff' : '#8b949e',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: '0.78rem'
                      }}
                      onClick={() => setEditorMode('preview')}
                    >
                      👁️ Preview
                    </button>
                    <button
                      type="button"
                      style={{
                        padding: '4px 10px',
                        background: editorMode === 'edit' ? '#21262d' : 'transparent',
                        color: editorMode === 'edit' ? '#58a6ff' : '#8b949e',
                        border: 'none',
                        cursor: 'pointer',
                        fontSize: '0.78rem'
                      }}
                      onClick={() => setEditorMode('edit')}
                    >
                      ✏️ Edit
                    </button>
                  </div>
                )}

                {onSendToChat && (
                  <button
                    type="button"
                    className="action-btn"
                    onClick={() =>
                      onSendToChat(
                        `Review and analyze workspace file: ${selectedPath}\n\nFile Content:\n\`\`\`\n${fileContent.slice(0, 3000)}\n\`\`\``
                      )
                    }
                    style={{ background: '#6366f1', color: '#fff', border: 'none' }}
                    title="Send file content to chat for analysis or refactoring"
                  >
                    ⚡ Ask ULTRON
                  </button>
                )}
                <button
                  type="button"
                  className="action-btn"
                  onClick={() => void handleSaveFile()}
                  disabled={loadingContent || !isDirty}
                  style={{
                    background: isDirty ? '#10b981' : '#21262d',
                    color: isDirty ? '#fff' : '#8b949e',
                    border: 'none'
                  }}
                  title="Save changes (Ctrl+S)"
                >
                  💾 Save
                </button>
                <button type="button" className="action-btn" onClick={() => setSelectedPath(null)}>
                  ✕ Close
                </button>
              </div>
            </div>

            {loadingContent ? (
              <div className="empty-state">Loading content...</div>
            ) : editorMode === 'preview' && isMarkdown ? (
              <div
                className="markdown-preview-container"
                style={{
                  background: '#0d1117',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '16px',
                  minHeight: '400px',
                  maxHeight: '560px',
                  overflowY: 'auto'
                }}
              >
                <MarkdownView content={fileContent} />
              </div>
            ) : (
              <div
                className="editor-container"
                style={{
                  display: 'flex',
                  background: '#0d1117',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  overflow: 'hidden',
                  minHeight: '420px'
                }}
              >
                {/* Line numbers gutter */}
                <div
                  className="editor-line-gutter"
                  style={{
                    background: '#161b22',
                    padding: '12px 8px',
                    textAlign: 'right',
                    userSelect: 'none',
                    color: '#6e7681',
                    fontSize: '13px',
                    lineHeight: '1.5',
                    fontFamily: 'Consolas, Monaco, monospace',
                    borderRight: '1px solid #30363d',
                    minWidth: '36px'
                  }}
                >
                  {Array.from({ length: Math.max(lineCount, 1) }).map((_, idx) => (
                    <div key={`line-${idx + 1}`}>{idx + 1}</div>
                  ))}
                </div>

                <textarea
                  value={fileContent}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    setIsDirty(true);
                  }}
                  onKeyDown={handleEditorKeyDown}
                  spellCheck={false}
                  style={{
                    width: '100%',
                    flex: 1,
                    minHeight: '420px',
                    fontFamily: 'Consolas, Monaco, "Courier New", monospace',
                    fontSize: '13px',
                    lineHeight: '1.5',
                    padding: '12px',
                    background: '#0d1117',
                    color: '#e6edf3',
                    border: 'none',
                    outline: 'none',
                    boxSizing: 'border-box',
                    resize: 'vertical'
                  }}
                />
              </div>
            )}

            {/* Editor Status Bar */}
            <div
              className="editor-status-bar"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '6px 10px',
                background: '#161b22',
                border: '1px solid #30363d',
                borderTop: 'none',
                borderRadius: '0 0 6px 6px',
                fontSize: '0.75rem',
                color: '#8b949e'
              }}
            >
              <div>
                <span>{lineCount} lines</span> • <span>{fileContent.length} characters</span>
              </div>
              <div>
                <span>UTF-8</span> • <span>Confined Workspace Sandbox</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
