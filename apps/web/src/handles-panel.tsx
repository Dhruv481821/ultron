import { useEffect, useState } from 'react';

export interface SocialHandle {
  platform: string;
  label: string;
  handle: string;
  url: string;
  enabled: boolean;
  updatedAt: string;
}

const DEFAULT_FALLBACK_HANDLES: SocialHandle[] = [
  {
    platform: 'instagram',
    label: 'Instagram',
    handle: '',
    url: 'https://www.instagram.com',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'telegram',
    label: 'Telegram',
    handle: '',
    url: 'https://web.telegram.org',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'whatsapp',
    label: 'WhatsApp',
    handle: '',
    url: 'https://web.whatsapp.com',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'x',
    label: 'X (Twitter)',
    handle: '',
    url: 'https://x.com',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'youtube',
    label: 'YouTube',
    handle: '',
    url: 'https://www.youtube.com',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'facebook',
    label: 'Facebook',
    handle: '',
    url: 'https://www.facebook.com',
    enabled: true,
    updatedAt: ''
  }
];

interface HandlesPanelProps {
  onAskUltron: (prompt: string) => void;
}

const PLATFORM_ICONS: Record<string, string> = {
  instagram: '📸',
  telegram: '✈️',
  whatsapp: '💬',
  twitter: '𝕏',
  youtube: '▶️',
  facebook: '📘',
  linkedin: '💼',
  github: '🐙',
  discord: '🎮'
};

export function HandlesPanel({ onAskUltron }: HandlesPanelProps) {
  const [handles, setHandles] = useState<SocialHandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingPlatform, setEditingPlatform] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');

  const loadHandles = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/handles');
      const contentType =
        typeof res.headers?.get === 'function'
          ? (res.headers.get('content-type') ?? '')
          : 'application/json';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles) && data.handles.length > 0) {
          setHandles(data.handles);
          return;
        }
      }
      setHandles(DEFAULT_FALLBACK_HANDLES);
      setStatusMsg('Showing quick-launch platforms (connect Laptop Bridge in Settings to sync edits).');
    } catch {
      setHandles(DEFAULT_FALLBACK_HANDLES);
      setStatusMsg('Showing quick-launch platforms (connect Laptop Bridge in Settings to sync edits).');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHandles();
  }, []);

  const updateLocal = (platform: string, patch: Partial<SocialHandle>) => {
    setHandles((prev) =>
      prev.map((h) => (h.platform === platform ? { ...h, ...patch } : h))
    );
  };

  const handleSave = async (item: SocialHandle) => {
    setStatusMsg('');
    try {
      const res = await fetch('/api/v1/handles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: item.platform,
          label: item.label,
          handle: item.handle,
          url: item.url,
          enabled: item.enabled
        })
      });
      if (res.ok) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles)) setHandles(data.handles);
        setEditingPlatform(null);
        setStatusMsg(`${item.label} updated.`);
      }
    } catch {
      setStatusMsg(`Could not update ${item.label}.`);
    }
  };

  const handleQuickOpen = async (item: SocialHandle) => {
    setStatusMsg(`Opening ${item.label}…`);
    window.open(item.url, '_blank', 'noopener,noreferrer');
    try {
      await fetch(`/api/v1/handles/${encodeURIComponent(item.platform)}/open`, {
        method: 'POST'
      });
    } catch {
      // already opened in browser tab
    }
  };

  return (
    <div className="companion-overview">
      <div className="companion-welcome">
        <h1>Handles</h1>
        <p>Click any platform below to open and access it directly.</p>
        {statusMsg && <small>{statusMsg}</small>}
      </div>

      {loading ? (
        <section className="companion-card">
          <p>Loading your accounts…</p>
        </section>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '14px'
          }}
        >
          {handles.map((item) => {
            const isEditing = editingPlatform === item.platform;
            return (
              <section
                key={item.platform}
                className="companion-card"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                  cursor: isEditing ? 'default' : 'pointer'
                }}
                onClick={() => {
                  if (!isEditing) {
                    void handleQuickOpen(item);
                  }
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.05rem' }}>
                    <span>{PLATFORM_ICONS[item.platform] ?? '🌐'}</span>
                    <span>{item.label}</span>
                  </h2>
                  <button
                    type="button"
                    className="companion-icon"
                    title={`Edit ${item.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingPlatform(isEditing ? null : item.platform);
                    }}
                  >
                    ⚙
                  </button>
                </div>

                {!isEditing ? (
                  <div
                    style={{ display: 'flex', gap: '8px', alignItems: 'center' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="companion-primary"
                      style={{ flex: 1 }}
                      onClick={() => void handleQuickOpen(item)}
                    >
                      Open {item.label}
                    </button>
                    <button
                      type="button"
                      className="companion-secondary"
                      title={`Ask Ultron about ${item.label}`}
                      onClick={() => onAskUltron(`open my ${item.platform}`)}
                    >
                      Ultron
                    </button>
                  </div>
                ) : (
                  <div
                    style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label className="companion-label">
                      Custom URL (optional)
                      <input
                        placeholder={`https://${item.platform}.com/...`}
                        value={item.url}
                        onChange={(e) => updateLocal(item.platform, { url: e.target.value })}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => void handleSave(item)}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => {
                          const next = !item.enabled;
                          updateLocal(item.platform, { enabled: next });
                          void handleSave({ ...item, enabled: next });
                        }}
                      >
                        {item.enabled ? 'Ultron: On' : 'Ultron: Off'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
