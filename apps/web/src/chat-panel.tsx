import { useEffect, useRef, useState } from 'react';
import type {
  ActiveModelOption,
  ChatMessage,
  ImageAttachment,
  LLMProvidersStatusResponse,
  OrchestrateRequest,
  OrchestrateResponse
} from '@ultron/contracts';
import { MarkdownView } from './markdown-view.js';
import {
  CollapsibleDevJson,
  HumanToolArgumentsCard,
  HumanToolResultCard
} from './tool-renderers.js';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  timestamp: string;
  text: string;
  images?: ImageAttachment[];
  response?: OrchestrateResponse;
}

interface Props {
  conversationId?: string | undefined;
  onSwitchToApprovals?: (() => void) | undefined;
  isEmergencyStopped?: boolean | undefined;
  initialPrompt?: string | undefined;
  onClearInitialPrompt?: (() => void) | undefined;
  onConversationUpdated?: (() => void) | undefined;
  onOpenStudio?: ((filePath?: string | undefined, content?: string | undefined) => void) | undefined;
}

const DEFAULT_WELCOME_MESSAGE: Message = {
  id: 'welcome',
  sender: 'assistant',
  timestamp: new Date().toLocaleTimeString(),
  text: 'Hello. I am ULTRON, your local-first personal assistant. How can I assist you with planning, calculation, or workspace analysis today?'
};

export function ChatPanel({
  conversationId = 'default',
  onSwitchToApprovals,
  isEmergencyStopped,
  initialPrompt,
  onClearInitialPrompt,
  onConversationUpdated,
  onOpenStudio
}: Props) {
  const [messages, setMessages] = useState<Message[]>(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = localStorage.getItem(`ultron_chat_messages_v1_${conversationId}`);
        if (saved) {
          const parsed = JSON.parse(saved) as Message[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed;
          }
        }
      } catch {
        // ignore
      }
    }
    return [DEFAULT_WELCOME_MESSAGE];
  });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, 'up' | 'down'>>({});
  const [availableModels, setAvailableModels] = useState<ActiveModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Persist messages in localStorage on every state change
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem(`ultron_chat_messages_v1_${conversationId}`, JSON.stringify(messages));
      }
    } catch {
      // ignore quota exceeded
    }
  }, [messages, conversationId]);

  // Hydrate from localStorage or backend SQLite whenever conversationId changes
  useEffect(() => {
    let loadedFromLocal = false;
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = localStorage.getItem(`ultron_chat_messages_v1_${conversationId}`);
        if (saved) {
          const parsed = JSON.parse(saved) as Message[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMessages(parsed);
            loadedFromLocal = true;
          }
        }
      } catch {
        // ignore
      }
    }
    if (!loadedFromLocal) {
      setMessages([DEFAULT_WELCOME_MESSAGE]);
    }

    fetch(`/api/v1/chat/messages?conversationId=${encodeURIComponent(conversationId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { messages?: Message[] } | null) => {
        if (data?.messages && Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages(data.messages);
        }
      })
      .catch(() => undefined);
  }, [conversationId]);

  useEffect(() => {
    fetch('/api/v1/llm/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: LLMProvidersStatusResponse | null) => {
        if (data?.availableModels) {
          setAvailableModels(data.availableModels);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const pendingMsgs = messages.filter(
      (m) =>
        m.response &&
        m.response.outcome === 'approval_required' &&
        m.response.toolInvocation?.invocationId
    );
    if (pendingMsgs.length === 0) return;

    let mounted = true;
    const interval = setInterval(async () => {
      let changed = false;
      const updated = await Promise.all(
        messages.map(async (msg) => {
          if (
            msg.response &&
            msg.response.outcome === 'approval_required' &&
            msg.response.toolInvocation?.invocationId
          ) {
            try {
              const res = await fetch(
                `/api/v1/approvals/${msg.response.toolInvocation.invocationId}`
              );
              if (res.ok) {
                const record = (await res.json()) as { status: string };
                if (record.status === 'executed') {
                  changed = true;
                  return {
                    ...msg,
                    response: {
                      ...msg.response,
                      outcome: 'tool_executed' as const,
                      details: 'Owner approval was granted. Tool executed successfully.'
                    }
                  };
                } else if (record.status === 'rejected') {
                  changed = true;
                  return {
                    ...msg,
                    response: {
                      ...msg.response,
                      outcome: 'tool_blocked' as const,
                      details: 'Owner rejected this tool invocation.'
                    }
                  };
                }
              }
            } catch {
              // Ignore network blips
            }
          }
          return msg;
        })
      );

      if (mounted && changed) {
        setMessages(updated);
      }
    }, 2000);

    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [messages]);

  const scrollToBottom = () => {
    if (typeof messagesEndRef.current?.scrollIntoView === 'function') {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  useEffect(() => {
    if (initialPrompt && initialPrompt.trim()) {
      void handleSubmit(initialPrompt);
      onClearInitialPrompt?.();
    }
  }, [initialPrompt]);

  const handleFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    const validMimes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

    for (const file of list) {
      if (!file.type.startsWith('image/')) continue;
      if (!validMimes.includes(file.type)) {
        setError(`Unsupported image type: ${file.type}. Allowed: PNG, JPEG, WebP, GIF.`);
        continue;
      }
      if (file.size > 5 * 1024 * 1024) {
        setError(`Image "${file.name}" exceeds maximum allowed size (5MB).`);
        continue;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        if (!result) return;
        const commaIdx = result.indexOf(',');
        const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;

        setAttachedImages((prev) => {
          if (prev.length >= 5) return prev;
          return [
            ...prev,
            {
              mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
              data: base64Data,
              name: file.name
            }
          ];
        });
      };
      reader.readAsDataURL(file);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.type.indexOf('image') !== -1) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }

    if (imageFiles.length > 0) {
      handleFiles(imageFiles);
    }
  };

  const handleSubmit = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if ((!trimmed && attachedImages.length === 0) || loading) return;

    const currentImages = attachedImages.length > 0 ? [...attachedImages] : undefined;
    setAttachedImages([]);

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: 'user',
      timestamp: new Date().toLocaleTimeString(),
      text: trimmed || (currentImages ? '[Image attached]' : ''),
      ...(currentImages ? { images: currentImages } : {})
    };

    setMessages((prev) => [...prev, userMsg]);
    void fetch('/api/v1/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...userMsg, conversationId })
    })
      .then(() => onConversationUpdated?.())
      .catch(() => undefined);

    setInput('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    setLoading(true);
    setError(null);

    const history: ChatMessage[] = messages
      .filter((m) => m.id !== 'welcome')
      .slice(-10)
      .map((m) => ({
        role: m.sender === 'user' ? 'user' : 'assistant',
        content:
          m.images && m.images.length > 0 && !m.text.includes('[Image')
            ? `${m.text} [Image attached: ${m.images.map((i) => i.name || 'image').join(', ')}]`
            : m.text
      }));

    const body: OrchestrateRequest = {
      input: trimmed || 'Inspect the attached image.',
      history,
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(currentImages ? { images: currentImages } : {})
    };

    try {
      const res = await fetch('/api/v1/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      let data: OrchestrateResponse | { error?: { message?: string } };
      try {
        data = (await res.json()) as OrchestrateResponse | { error?: { message?: string } };
      } catch {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}: ${res.statusText}`);
      }

      if (!res.ok) {
        const errorMsg = 'error' in data ? data.error?.message : `HTTP ${res.status}`;
        throw new Error(errorMsg ?? 'Orchestration request failed');
      }

      const assistantResponse = data as OrchestrateResponse;
      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        sender: 'assistant',
        timestamp: new Date().toLocaleTimeString(),
        text: assistantResponse.reply,
        response: assistantResponse
      };

      setMessages((prev) => [...prev, assistantMsg]);
      void fetch('/api/v1/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...assistantMsg, conversationId })
      })
        .then(() => onConversationUpdated?.())
        .catch(() => undefined);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (rawMsg === 'Failed to fetch' || rawMsg.includes('NetworkError') || rawMsg.includes('failed to fetch')) {
        setError('Connection interrupted or local model is loading. Click Retry to re-send.');
      } else {
        setError(rawMsg || 'Failed to communicate with assistant');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    const lastUserMsg = [...messages].reverse().find((m) => m.sender === 'user');
    if (lastUserMsg) {
      if (lastUserMsg.images && lastUserMsg.images.length > 0) {
        setAttachedImages(lastUserMsg.images);
      }
      void handleSubmit(lastUserMsg.text);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit(input);
    }
  };

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleToggleFeedback = (id: string, type: 'up' | 'down') => {
    setFeedback((prev) => ({
      ...prev,
      [id]: prev[id] === type ? undefined! : type
    }));
  };

  return (
    <div className="ultron-chat-view">
      <div className="ultron-chat-canvas">
        <div className="ultron-messages-stream">
          {messages.map((msg) => (
            <div key={msg.id} className={`ultron-message-row ${msg.sender}-row`}>
              {msg.sender === 'user' ? (
                <div className="ultron-user-bubble">
                  {msg.images && msg.images.length > 0 && (
                    <div className="user-message-images">
                      {msg.images.map((img, idx) => (
                        <img
                          key={idx}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt={img.name ?? 'Attached image'}
                          className="user-bubble-image"
                          onClick={() =>
                            window.open(`data:${img.mimeType};base64,${img.data}`, '_blank')
                          }
                          title="Click to view full size"
                        />
                      ))}
                    </div>
                  )}
                  <div className="message-content">{msg.text}</div>
                </div>
              ) : (
                <div className="ultron-assistant-turn">
                  <div className="ultron-message-header">
                    <span className="assistant-avatar">🛡️</span>
                    <span className="assistant-name">ULTRON</span>
                    {msg.response?.model && (
                      <span className="assistant-model-tag">{msg.response.model}</span>
                    )}
                  </div>

                  <div className="ultron-message-body">
                    <MarkdownView content={msg.text} className="message-content" />

                    {/* Tool Execution or Approval Request Card */}
                    {msg.response && msg.response.outcome !== 'text' && (
                      <div className={`ultron-tool-card outcome-${msg.response.outcome}`}>
                        <div className="tool-card-summary">
                          <span className="tool-icon">⚡</span>
                          <strong className="tool-name">
                            {msg.response.toolInvocation?.toolId ?? msg.response.outcome}
                          </strong>
                          <span className="tool-status-pill">{msg.response.outcome}</span>
                          {msg.response.outcome === 'approval_required' && onSwitchToApprovals && (
                            <button
                              type="button"
                              className="tool-action-btn"
                              onClick={onSwitchToApprovals}
                              title="Go to Approvals Queue"
                            >
                              Review In Approvals Queue →
                            </button>
                          )}
                        </div>

                        {/* Executive Human-Readable UI Card for Pending Approvals */}
                        {msg.response.outcome === 'approval_required' &&
                          msg.response.toolInvocation && (
                            <HumanToolArgumentsCard
                              toolId={msg.response.toolInvocation.toolId}
                              args={msg.response.toolInvocation.arguments ?? {}}
                              onOpenStudio={onOpenStudio}
                            />
                          )}

                        {/* Executive Human-Readable UI Card for Executed Actions */}
                        {msg.response.outcome === 'tool_executed' &&
                          msg.response.toolInvocation && (
                            <HumanToolResultCard
                              toolId={msg.response.toolInvocation.toolId}
                              data={msg.response.toolResult?.data}
                              errorMessage={msg.response.toolResult?.errorMessage}
                              isSuccess={msg.response.toolResult?.success ?? true}
                              args={msg.response.toolInvocation.arguments}
                              onOpenStudio={onOpenStudio}
                            />
                          )}

                        {/* Collapsed Developer JSON Details */}
                        <CollapsibleDevJson
                          label="Developer Details (Raw JSON)"
                          data={{
                            arguments: msg.response.toolInvocation?.arguments,
                            ...(msg.response.toolResult
                              ? {
                                  result:
                                    msg.response.toolResult.data ??
                                    msg.response.toolResult.errorMessage
                                }
                              : {})
                          }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="ultron-message-footer">
                    <span className="msg-time">{msg.timestamp}</span>
                    <button
                      type="button"
                      className="footer-icon-btn"
                      onClick={() => handleCopy(msg.id, msg.text)}
                      title="Copy response to clipboard"
                    >
                      {copiedId === msg.id ? '✓ Copied' : '⧉ Copy'}
                    </button>
                    <button
                      type="button"
                      className={`footer-icon-btn ${feedback[msg.id] === 'up' ? 'active-feedback' : ''}`}
                      onClick={() => handleToggleFeedback(msg.id, 'up')}
                      title="Mark helpful"
                    >
                      👍
                    </button>
                    <button
                      type="button"
                      className={`footer-icon-btn ${feedback[msg.id] === 'down' ? 'active-feedback' : ''}`}
                      onClick={() => handleToggleFeedback(msg.id, 'down')}
                      title="Mark unhelpful"
                    >
                      👎
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="ultron-message-row assistant-row">
              <div className="ultron-assistant-turn">
                <div className="ultron-message-header">
                  <span className="assistant-avatar">🛡️</span>
                  <span className="assistant-name">ULTRON</span>
                </div>
                <div className="ultron-thinking-indicator">
                  <span className="thinking-sparkle">✦</span> Thinking and evaluating policy…
                </div>
              </div>
            </div>
          )}

          {/* Spacer so last message and tool card are never obscured by floating input */}
          <div className="chat-bottom-spacer" style={{ height: '110px', flexShrink: 0 }} />
          <div ref={messagesEndRef} />
        </div>
      </div>

      {error && (
        <div className="ultron-alert-banner">
          <span>{error}</span>
          <button
            type="button"
            className="alert-retry-btn"
            onClick={handleRetry}
            title="Retry sending message"
          >
            🔄 Retry
          </button>
        </div>
      )}

      {/* Modern Floating Bottom Input Bar */}
      <div className="ultron-floating-input-wrapper">
        <div className="ultron-floating-input-box">
          {/* Image Preview Strip */}
          {attachedImages.length > 0 && (
            <div className="attached-images-preview-bar">
              {attachedImages.map((img, idx) => (
                <div key={idx} className="image-preview-thumbnail">
                  <img
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt={img.name ?? `attachment-${idx}`}
                  />
                  <button
                    type="button"
                    className="remove-img-btn"
                    onClick={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
                    title="Remove attachment"
                  >
                    ×
                  </button>
                  {img.name && <span className="preview-filename">{img.name}</span>}
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            className="ultron-textarea"
            placeholder={
              isEmergencyStopped
                ? 'Emergency stop active - tool actions are blocked...'
                : 'Ask anything... (Paste screenshots with Ctrl+V, attach images, or ask ULTRON to calculate/plan...)'
            }
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={loading}
          />

          <div className="ultron-input-toolbar">
            <div className="toolbar-left">
              <input
                type="file"
                ref={fileInputRef}
                accept="image/png,image/jpeg,image/webp,image/gif"
                style={{ display: 'none' }}
                multiple
                onChange={(e) => {
                  if (e.target.files) void handleFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="toolbar-btn attach-image-btn"
                title="Attach image or screenshot (PNG, JPEG, WebP, GIF)"
                onClick={() => fileInputRef.current?.click()}
              >
                <span className="btn-icon">📎</span>
                <span>Attach</span>
              </button>
              <button
                type="button"
                className="toolbar-btn add-context-btn"
                title="Add @workspace context to message"
                onClick={() => {
                  setInput((prev) => (prev ? `${prev} ` : '') + '@workspace ');
                  textareaRef.current?.focus();
                }}
              >
                <span className="btn-icon">+</span>
                <span>@workspace</span>
              </button>
              {availableModels.length > 0 ? (
                <div className="model-select-wrapper" title="Choose AI Provider / Model">
                  <select
                    className="model-select-dropdown"
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                  >
                    <option value="">Auto-Route (Default)</option>
                    {availableModels.map((m) => (
                      <option key={`${m.provider}-${m.model}`} value={m.model}>
                        {m.label} {m.default ? '★' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="model-pill" title="Default Model">
                  <span className="model-indicator-dot" />
                  <span>Auto-Route</span>
                </div>
              )}
            </div>

            <div className="toolbar-right">
              <div className="status-indicator-pill" title="Deterministic local Fastify pipeline">
                <span>⚡ Local API</span>
              </div>
              <button
                type="button"
                className="ultron-send-btn"
                onClick={() => void handleSubmit(input)}
                disabled={loading || (!input.trim() && attachedImages.length === 0)}
                title="Send message"
              >
                <span>Send →</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
