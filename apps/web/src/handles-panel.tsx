import { useEffect, useState } from 'react';

export interface SocialHandle {
  platform: string;
  label: string;
  handle: string;
  url: string;
  enabled: boolean;
  updatedAt: string;
}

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
  const [savingPlatform, setSavingPlatform] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [newPlatform, setNewPlatform] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [newUrl, setNewUrl] = useState('');

  const loadHandles = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/handles');
      if (res.ok) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles)) {
          setHandles(data.handles);
        }
      }
    } catch {
      setStatusMsg('Could not load handles from local Ultron API.');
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
    setSavingPlatform(item.platform);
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
        setStatusMsg(`${item.label} saved for Ultron access.`);
      } else {
        setStatusMsg(`Failed to save ${item.label}.`);
      }
    } catch {
      setStatusMsg(`Network error saving ${item.label}.`);
    } finally {
      setSavingPlatform(null);
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = newPlatform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!p) return;
    setSavingPlatform(p);
    try {
      const res = await fetch('/api/v1/handles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: p,
          label: newPlatform.trim(),
          handle: newHandle.trim(),
          url: newUrl.trim(),
          enabled: true
        })
      });
      if (res.ok) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles)) setHandles(data.handles);
        setNewPlatform('');
        setNewHandle('');
        setNewUrl('');
        setStatusMsg(`Added ${newPlatform.trim()} to Handles.`);
      }
    } finally {
      setSavingPlatform(null);
    }
  };

  return (
    <div className="companion-overview">
      <div className="companion-welcome">
        <h1>Handles</h1>
        <p>
          Manage your Instagram, YouTube, Facebook, X (Twitter), Telegram &amp; other accounts.
          Ultron can directly open and automate any enabled handle on your command.
        </p>
        {statusMsg && <small>{statusMsg}</small>}
      </div>

      {loading ? (
        <section className="companion-card">
          <p>Loading your account handles…</p>
        </section>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
            gap: '14px'
          }}
        >
          {handles.map((item) => (
            <section key={item.platform} className="companion-card" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>{PLATFORM_ICONS[item.platform] ?? '🌐'}</span>
                  <span>{item.label}</span>
                </h2>
                <button
                  type="button"
                  className="companion-secondary"
                  onClick={() => {
                    const next = !item.enabled;
                    updateLocal(item.platform, { enabled: next });
                    void handleSave({ ...item, enabled: next });
                  }}
                >
                  {item.enabled ? 'Ultron: Allowed' : 'Ultron: Off'}
                </button>
              </div>

              <label className="companion-label">
                Username / Handle
                <input
                  placeholder={`@your_${item.platform}`}
                  value={item.handle}
                  onChange={(e) => updateLocal(item.platform, { handle: e.target.value })}
                />
              </label>

              <label className="companion-label">
                Profile / App URL
                <input
                  placeholder={`https://${item.platform}.com/...`}
                  value={item.url}
                  onChange={(e) => updateLocal(item.platform, { url: e.target.value })}
                />
              </label>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' }}>
                <button
                  type="button"
                  className="companion-secondary"
                  disabled={savingPlatform === item.platform}
                  onClick={() => void handleSave(item)}
                >
                  {savingPlatform === item.platform ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="companion-secondary"
                  onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}
                >
                  Open
                </button>
                <button
                  type="button"
                  className="companion-secondary"
                  onClick={() => onAskUltron(`open my ${item.platform}`)}
                >
                  Ask Ultron
                </button>
              </div>
            </section>
          ))}
        </div>
      )}

      <section className="companion-card" style={{ marginTop: '14px' }}>
        <h2>Add Custom Handle</h2>
        <form
          onSubmit={(e) => void handleAddCustom(e)}
          style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}
        >
          <label className="companion-label" style={{ flex: '1 1 150px' }}>
            Platform
            <input
              placeholder="e.g. threads, reddit"
              value={newPlatform}
              onChange={(e) => setNewPlatform(e.target.value)}
            />
          </label>
          <label className="companion-label" style={{ flex: '1 1 150px' }}>
            Handle
            <input
              placeholder="@username"
              value={newHandle}
              onChange={(e) => setNewHandle(e.target.value)}
            />
          </label>
          <label className="companion-label" style={{ flex: '2 1 220px' }}>
            URL (optional)
            <input
              placeholder="https://..."
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
            />
          </label>
          <button type="submit" className="companion-secondary">
            + Add Handle
          </button>
        </form>
      </section>
    </div>
  );
}
