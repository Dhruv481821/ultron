import { useEffect, useState } from 'react';

export interface SocialHandle {
  platform: string;
  label: string;
  handle: string;
  url: string;
  enabled: boolean;
  updatedAt: string;
}

const HANDLES_CACHE_KEY = 'ultron.handles.cache';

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

const PLATFORM_DOMAINS: Record<string, string> = {
  instagram: 'instagram.com',
  telegram: 'telegram.org',
  whatsapp: 'whatsapp.com',
  twitter: 'x.com',
  x: 'x.com',
  youtube: 'youtube.com',
  facebook: 'facebook.com',
  linkedin: 'linkedin.com',
  github: 'github.com',
  discord: 'discord.com'
};

function getAppLogoUrl(item: SocialHandle): string | null {
  const known = PLATFORM_DOMAINS[item.platform];
  if (known) {
    return `https://www.google.com/s2/favicons?domain=${known}&sz=64`;
  }
  try {
    const parsed = new URL(normalizeUrl(item.url));
    if (parsed.hostname) {
      return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(parsed.hostname)}&sz=64`;
    }
  } catch {
    // ignore invalid url
  }
  return null;
}

function PlatformLogo({ item }: { item: SocialHandle }) {
  const [failed, setFailed] = useState(false);
  const logoUrl = getAppLogoUrl(item);
  return (
    <span className="handle-logo-badge">
      {logoUrl && !failed ? (
        <img
          src={logoUrl}
          alt={item.label}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{PLATFORM_ICONS[item.platform] ?? '🌐'}</span>
      )}
    </span>
  );
}

const PLATFORM_ICONS: Record<string, string> = {
  instagram: '📸',
  telegram: '✈️',
  whatsapp: '💬',
  twitter: '𝕏',
  x: '𝕏',
  youtube: '▶️',
  facebook: '📘',
  linkedin: '💼',
  github: '🐙',
  discord: '🎮'
};

function readCachedHandles(): SocialHandle[] | null {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
      return null;
    }
    const raw = window.localStorage.getItem(HANDLES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SocialHandle[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedHandles(items: SocialHandle[]): void {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.setItem !== 'function') {
      return;
    }
    window.localStorage.setItem(HANDLES_CACHE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function slugifyPlatform(nameOrUrl: string): string {
  const base = nameOrUrl
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .split('/')[0]
    ?.replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `site-${Date.now()}`;
}

function deriveLabelFromUrl(url: string): string {
  try {
    const parsed = new URL(normalizeUrl(url));
    const host = parsed.hostname.replace(/^www\./, '').split('.')[0] ?? parsed.hostname;
    return host.charAt(0).toUpperCase() + host.slice(1);
  } catch {
    return url;
  }
}

export function HandlesPanel({ onAskUltron }: HandlesPanelProps) {
  const [handles, setHandles] = useState<SocialHandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingPlatform, setEditingPlatform] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');

  const [showAddForm, setShowAddForm] = useState(false);
  const [bulkMode, setBulkMode] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [bulkText, setBulkText] = useState('');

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
          writeCachedHandles(data.handles);
          return;
        }
      }
      const cached = readCachedHandles();
      if (cached) {
        setHandles(cached);
        setStatusMsg('Loaded saved websites from browser storage.');
      } else {
        setHandles(DEFAULT_FALLBACK_HANDLES);
        writeCachedHandles(DEFAULT_FALLBACK_HANDLES);
        setStatusMsg('Showing quick-launch platforms (add websites below or connect Laptop Bridge in Settings).');
      }
    } catch {
      const cached = readCachedHandles();
      if (cached) {
        setHandles(cached);
        setStatusMsg('Loaded saved websites from browser storage.');
      } else {
        setHandles(DEFAULT_FALLBACK_HANDLES);
        writeCachedHandles(DEFAULT_FALLBACK_HANDLES);
        setStatusMsg('Showing quick-launch platforms (add websites below or connect Laptop Bridge in Settings).');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHandles();
  }, []);

  const updateLocal = (platform: string, patch: Partial<SocialHandle>) => {
    setHandles((prev) => {
      const next = prev.map((h) => (h.platform === platform ? { ...h, ...patch } : h));
      writeCachedHandles(next);
      return next;
    });
  };

  const upsertEntry = async (entry: {
    platform: string;
    label: string;
    handle: string;
    url: string;
    enabled: boolean;
  }): Promise<boolean> => {
    const normalizedUrl = normalizeUrl(entry.url);
    const optimistic: SocialHandle = {
      ...entry,
      url: normalizedUrl,
      updatedAt: new Date().toISOString()
    };

    try {
      const res = await fetch('/api/v1/handles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(optimistic)
      });
      const contentType =
        typeof res.headers?.get === 'function'
          ? (res.headers.get('content-type') ?? '')
          : 'application/json';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles)) {
          setHandles(data.handles);
          writeCachedHandles(data.handles);
          return true;
        }
      }
    } catch {
      // fall through to local browser persistence
    }

    setHandles((prev) => {
      const idx = prev.findIndex((h) => h.platform === optimistic.platform);
      const next =
        idx >= 0
          ? prev.map((h, i) => (i === idx ? optimistic : h))
          : [...prev, optimistic];
      writeCachedHandles(next);
      return next;
    });
    return false;
  };

function buildClientProfileUrl(platform: string, handle: string, currentUrl: string): string {
  const clean = handle.trim().replace(/^@+/, '');
  const baseDefaults: Record<string, string> = {
    instagram: 'https://www.instagram.com',
    youtube: 'https://www.youtube.com',
    facebook: 'https://www.facebook.com',
    twitter: 'https://x.com',
    x: 'https://x.com',
    telegram: 'https://t.me',
    whatsapp: 'https://web.whatsapp.com',
    linkedin: 'https://www.linkedin.com',
    github: 'https://github.com'
  };
  const normalizedCurrent = normalizeUrl(currentUrl).replace(/\/+$/, '');
  const defaultBase = (baseDefaults[platform] ?? '').replace(/\/+$/, '');
  // If user edited @handle and URL is still blank or the base platform domain, derive their profile URL
  if (clean && (!normalizedCurrent || normalizedCurrent === defaultBase || normalizedCurrent === 'https://web.telegram.org')) {
    switch (platform) {
      case 'instagram':
        return `https://www.instagram.com/${encodeURIComponent(clean)}/`;
      case 'youtube':
        return `https://www.youtube.com/@${encodeURIComponent(clean)}`;
      case 'facebook':
        return `https://www.facebook.com/${encodeURIComponent(clean)}`;
      case 'twitter':
      case 'x':
        return `https://x.com/${encodeURIComponent(clean)}`;
      case 'telegram':
        return `https://t.me/${encodeURIComponent(clean)}`;
      case 'linkedin':
        return `https://www.linkedin.com/in/${encodeURIComponent(clean)}`;
      case 'github':
        return `https://github.com/${encodeURIComponent(clean)}`;
      default:
        break;
    }
  }
  return normalizeUrl(currentUrl) || defaultBase || 'https://www.google.com';
}

  const handleSave = async (item: SocialHandle) => {
    setStatusMsg('');
    const resolvedUrl = buildClientProfileUrl(item.platform, item.handle, item.url);
    const synced = await upsertEntry({
      platform: item.platform,
      label: item.label,
      handle: item.handle,
      url: resolvedUrl,
      enabled: item.enabled
    });
    setEditingPlatform(null);
    setStatusMsg(
      synced ? `${item.label} updated.` : `${item.label} saved in browser storage.`
    );
  };

  const handleAddSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = normalizeUrl(newUrl);
    if (!url) {
      setStatusMsg('Please enter a valid website URL.');
      return;
    }
    const label = newLabel.trim() || deriveLabelFromUrl(url);
    let platform = slugifyPlatform(label);
    if (handles.some((h) => h.platform === platform)) {
      platform = `${platform}-${Date.now().toString(36).slice(-4)}`;
    }
    const synced = await upsertEntry({
      platform,
      label,
      handle: newHandle.trim(),
      url,
      enabled: true
    });
    setNewLabel('');
    setNewUrl('');
    setNewHandle('');
    setShowAddForm(false);
    setStatusMsg(
      synced
        ? `Added ${label} and synced with Ultron.`
        : `Added ${label} (saved locally in browser).`
    );
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setStatusMsg('Paste at least one website URL or "Name | URL" line.');
      return;
    }

    const newItems: SocialHandle[] = [];
    const existingPlatforms = new Set(handles.map((h) => h.platform));
    const now = new Date().toISOString();
    for (const line of lines) {
      const parts = line.split(/[|,]/).map((p) => p.trim());
      let label = '';
      let rawUrl = '';
      if (parts.length >= 2 && parts[1]) {
        label = parts[0] ?? '';
        rawUrl = parts[1];
      } else {
        rawUrl = parts[0] ?? '';
        label = deriveLabelFromUrl(rawUrl);
      }
      const url = normalizeUrl(rawUrl);
      if (!url) continue;
      let platform = slugifyPlatform(label || url);
      while (existingPlatforms.has(platform)) {
        platform = `${platform}-${newItems.length + 1}`;
      }
      existingPlatforms.add(platform);
      newItems.push({
        platform,
        label: label || deriveLabelFromUrl(url),
        handle: '',
        url,
        enabled: true,
        updatedAt: now
      });
    }

    if (newItems.length === 0) {
      setStatusMsg('No valid website URLs found.');
      return;
    }

    setHandles((prev) => {
      const next = [...prev, ...newItems];
      writeCachedHandles(next);
      return next;
    });
    setBulkText('');
    setShowAddForm(false);
    setBulkMode(false);
    setStatusMsg(`Imported ${newItems.length} website${newItems.length === 1 ? '' : 's'}.`);

    // Best-effort sync to local API / Laptop Bridge in background
    void Promise.allSettled(
      newItems.map((item) =>
        fetch('/api/v1/handles', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item)
        })
      )
    );
  };

  const handleDelete = async (item: SocialHandle) => {
    try {
      await fetch(`/api/v1/handles/${encodeURIComponent(item.platform)}`, {
        method: 'DELETE'
      });
    } catch {
      // still remove locally
    }
    setHandles((prev) => {
      const next = prev.filter((h) => h.platform !== item.platform);
      writeCachedHandles(next);
      return next;
    });
    if (editingPlatform === item.platform) setEditingPlatform(null);
    setStatusMsg(`Removed ${item.label}.`);
  };

  const handleQuickOpen = async (item: SocialHandle) => {
    const targetUrl = normalizeUrl(item.url) || 'https://www.google.com';
    setStatusMsg(`Opening ${item.label} (${targetUrl})…`);
    const win = window.open(targetUrl, '_blank', 'noopener,noreferrer');
    if (!win && typeof document !== 'undefined') {
      const link = document.createElement('a');
      link.href = targetUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    try {
      await fetch(`/api/v1/handles/${encodeURIComponent(item.platform)}/open`, {
        method: 'POST'
      });
    } catch {
      // already opened in browser tab
    }
  };

  const filteredHandles = handles.filter((item) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q) ||
      item.handle.toLowerCase().includes(q) ||
      item.platform.toLowerCase().includes(q)
    );
  });

  return (
    <div className="companion-overview">
      <div className="companion-welcome" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1>Handles &amp; Websites ({handles.length})</h1>
          <p>Click any website or account below to open it in 1 click, or add your marketing sites.</p>
          {statusMsg && <small>{statusMsg}</small>}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            className="companion-input"
            placeholder="Search websites..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '200px' }}
          />
          <button
            type="button"
            className="companion-primary"
            onClick={() => setShowAddForm((prev) => !prev)}
          >
            {showAddForm ? 'Close' : '+ Add Website'}
          </button>
        </div>
      </div>

      {showAddForm && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {bulkMode ? 'Bulk Import Websites (20+ at once)' : 'Add Website or Marketing Handle'}
            </h2>
            <button
              type="button"
              className="companion-secondary"
              onClick={() => setBulkMode((prev) => !prev)}
            >
              {bulkMode ? 'Single Website' : 'Bulk Import (20+)'}
            </button>
          </div>

          {!bulkMode ? (
            <form
              onSubmit={(e) => void handleAddSingle(e)}
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', alignItems: 'end' }}
            >
              <label className="companion-label">
                Website Name
                <input
                  required
                  placeholder="e.g. Meta Ads Manager"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                />
              </label>
              <label className="companion-label">
                Website URL
                <input
                  required
                  placeholder="https://adsmanager.facebook.com"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                />
              </label>
              <label className="companion-label">
                Account / @Handle (optional)
                <input
                  placeholder="@brand or email"
                  value={newHandle}
                  onChange={(e) => setNewHandle(e.target.value)}
                />
              </label>
              <button type="submit" className="companion-primary">
                Save Website
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => void handleBulkImport(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <label className="companion-label">
                Paste one per line: <code>Name | https://url.com</code> or just <code>https://url.com</code>
                <textarea
                  rows={6}
                  placeholder={'Meta Ads | https://adsmanager.facebook.com\nGoogle Analytics | https://analytics.google.com\nHubSpot | https://app.hubspot.com\nhttps://www.semrush.com'}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  style={{ width: '100%', fontFamily: 'inherit', padding: '8px', borderRadius: '8px' }}
                />
              </label>
              <div>
                <button type="submit" className="companion-primary">
                  Import All Websites
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {loading ? (
        <section className="companion-card">
          <p>Loading your accounts…</p>
        </section>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
            gap: '14px'
          }}
        >
          {filteredHandles.map((item) => {
            const isEditing = editingPlatform === item.platform;
            return (
              <section
                key={item.platform}
                className="companion-card handle-card"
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px', fontSize: '1.02rem' }}>
                    <PlatformLogo item={item} />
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

                {item.handle && !isEditing && (
                  <small style={{ opacity: 0.75 }}>{item.handle}</small>
                )}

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
                      onClick={() => onAskUltron(`open my ${item.label}`)}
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
                      Website Name
                      <input
                        value={item.label}
                        onChange={(e) => updateLocal(item.platform, { label: e.target.value })}
                      />
                    </label>
                    <label className="companion-label">
                      URL
                      <input
                        placeholder={`https://${item.platform}.com/...`}
                        value={item.url}
                        onChange={(e) => updateLocal(item.platform, { url: e.target.value })}
                      />
                    </label>
                    <label className="companion-label">
                      @Handle (optional)
                      <input
                        placeholder="@account"
                        value={item.handle}
                        onChange={(e) => updateLocal(item.platform, { handle: e.target.value })}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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
                      <button
                        type="button"
                        className="companion-secondary"
                        onClick={() => void handleDelete(item)}
                      >
                        Delete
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
