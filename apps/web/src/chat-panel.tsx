import { useEffect, useRef, useState } from 'react';
import type {
  ActiveModelOption,
  ChatMessage,
  LLMProvidersStatusResponse,
  OrchestrateRequest,
  OrchestrateResponse
} from '@ultron/contracts';
import { MarkdownView } from './markdown-view.js';

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  timestamp: string;
  text: string;
  response?: OrchestrateResponse;
}

interface Props {
  onSwitchToApprovals?: () => void;
  isEmergencyStopped?: boolean;
  initialPrompt?: string;
  onClearInitialPrompt?: () => void;
}

export function ChatPanel({
  onSwitchToApprovals,
  isEmergencyStopped,
  initialPrompt,
  onClearInitialPrompt
}: Props) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      timestamp: new Date().toLocaleTimeString(),
      text: 'Hello. I am ULTRON, your local-first personal assistant. How can I assist you with planning, calculation, or workspace analysis today?'
    }
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, 'up' | 'down'>>({});
  const [availableModels, setAvailableModels] = useState<ActiveModelOption[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>('');

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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

  const handleSubmit = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || loading) return;

    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: 'user',
      timestamp: new Date().toLocaleTimeString(),
      text: trimmed
    };

    setMessages((prev) => [...prev, userMsg]);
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
        content: m.text
      }));

    const body: OrchestrateRequest = {
      input: trimmed,
      history,
      ...(selectedModel ? { model: selectedModel } : {})
    };

    try {
      const res = await fetch('/api/v1/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const data = (await res.json()) as OrchestrateResponse | { error?: { message: string } };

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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to communicate with assistant');
    } finally {
      setLoading(false);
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

                        {msg.response.toolInvocation && (
                          <div className="tool-card-details">
                            <div className="tool-field-label">Tool Arguments:</div>
                            <pre className="tool-json-preview">
                              {JSON.stringify(msg.response.toolInvocation.arguments, null, 2)}
                            </pre>
                          </div>
                        )}

                        {msg.response.toolResult && (
                          <div className="tool-result-section">
                            <div className="tool-field-label">Execution Result:</div>
                            <pre className="tool-json-preview">
                              {JSON.stringify(
                                msg.response.toolResult.data ??
                                  msg.response.toolResult.errorMessage,
                                null,
                                2
                              )}
                            </pre>
                          </div>
                        )}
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

          <div ref={messagesEndRef} />
        </div>
      </div>

      {error && <div className="ultron-alert-banner">{error}</div>}

      {/* Modern Floating Bottom Input Bar */}
      <div className="ultron-floating-input-wrapper">
        <div className="ultron-floating-input-box">
          <textarea
            ref={textareaRef}
            rows={1}
            className="ultron-textarea"
            placeholder={
              isEmergencyStopped
                ? 'Emergency stop active - tool actions are blocked...'
                : 'Ask anything... (Ask ULTRON to calculate, analyze workspace, manage tasks...)'
            }
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
            }}
            onKeyDown={handleKeyDown}
            disabled={loading}
          />

          <div className="ultron-input-toolbar">
            <div className="toolbar-left">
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
                disabled={loading || !input.trim()}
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
