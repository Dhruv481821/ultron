import { useEffect, useState } from 'react';
import { HandlesGrowthLab } from './handles-growth-lab.js';

export type HandleCategory = 'Social' | 'Ads' | 'SEO' | 'CRM' | 'Analytics' | 'General';

export interface SocialHandle {
  platform: string;
  label: string;
  handle: string;
  url: string;
  enabled: boolean;
  updatedAt: string;
  category?: HandleCategory;
  pinned?: boolean;
  clickCount?: number;
  lastOpenedAt?: string;
}

interface HealthInfo {
  platform: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  ssl: boolean;
}

interface SnapshotInfo {
  platform: string;
  title: string;
  changed?: boolean;
  diffSummary?: string;
  checkedAt: string;
}

export const HANDLES_CACHE_KEY = 'ultron.handles.cache';
export const HANDLES_UPDATED_EVENT = 'ultron:handles-updated';
const CATEGORIES: ReadonlyArray<'All' | HandleCategory> = [
  'All',
  'Social',
  'Ads',
  'SEO',
  'CRM',
  'Analytics',
  'General'
];

export const DEFAULT_FALLBACK_HANDLES: SocialHandle[] = [
  {
    platform: 'instagram',
    label: 'Instagram',
    handle: '',
    url: 'https://www.instagram.com',
    enabled: true,
    category: 'Social',
    updatedAt: ''
  },
  {
    platform: 'telegram',
    label: 'Telegram',
    handle: '',
    url: 'https://web.telegram.org',
    enabled: true,
    category: 'Social',
    updatedAt: ''
  },
  {
    platform: 'whatsapp',
    label: 'WhatsApp',
    handle: '',
    url: 'https://web.whatsapp.com',
    enabled: true,
    category: 'Social',
    updatedAt: ''
  },
  {
    platform: 'x',
    label: 'X (Twitter)',
    handle: '',
    url: 'https://x.com',
    enabled: true,
    category: 'Social',
    updatedAt: ''
  },
  {
    platform: 'youtube',
    label: 'YouTube',
    handle: '',
    url: 'https://www.youtube.com',
    enabled: true,
    category: 'Social',
    updatedAt: ''
  },
  {
    platform: 'facebook',
    label: 'Facebook',
    handle: '',
    url: 'https://www.facebook.com',
    enabled: true,
    category: 'Social',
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

export function getAppLogoUrl(item: SocialHandle): string | null {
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

function autoCategory(label: string, url: string): HandleCategory {
  const text = `${label} ${url}`.toLowerCase();
  if (/(adsmanager|ads\.google|tiktok|campaignmanager|meta\s*ads)/.test(text)) return 'Ads';
  if (/(semrush|ahrefs|moz|seo|search\.google)/.test(text)) return 'SEO';
  if (/(hubspot|salesforce|zoho|klaviyo|mailchimp|activecampaign|shopify|crm)/.test(text)) return 'CRM';
  if (/(analytics|hotjar|mixpanel|clarity|looker)/.test(text)) return 'Analytics';
  if (/(instagram|telegram|whatsapp|twitter|x\.com|youtube|facebook|linkedin|discord)/.test(text)) return 'Social';
  return 'General';
}

function PlatformLogo({ item }: { item: SocialHandle }) {
  const [failed, setFailed] = useState(false);
  const logoUrl = getAppLogoUrl(item);
  return (
    <span className="handle-logo-badge">
      {logoUrl && !failed ? (
        <img src={logoUrl} alt={item.label} loading="lazy" onError={() => setFailed(true)} />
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
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(HANDLES_CACHE_KEY, JSON.stringify(items));
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(HANDLES_UPDATED_EVENT, { detail: items }));
    }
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

type ActiveToolDrawer = 'none' | 'add' | 'dock' | 'utm' | 'dispatch' | 'snapshot' | 'lab';

export function HandlesPanel({ onAskUltron }: HandlesPanelProps) {
  const [handles, setHandles] = useState<SocialHandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'All' | HandleCategory>('All');
  const [drawer, setDrawer] = useState<ActiveToolDrawer>('none');

  // Add / Bulk Import
  const [bulkMode, setBulkMode] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [newCategory, setNewCategory] = useState<HandleCategory>('General');
  const [bulkText, setBulkText] = useState('');

  // Idea 1 & 2: Split-Screen Dock + AI Action Bar
  const [dockLeft, setDockLeft] = useState<string>('instagram');
  const [dockRight, setDockRight] = useState<string>('youtube');
  const [aiActionTarget, setAiActionTarget] = useState<string>('instagram');
  const [customAiPrompt, setCustomAiPrompt] = useState<string>('');

  // Idea 5: Live Health
  const [healthMap, setHealthMap] = useState<Record<string, HealthInfo>>({});
  const [checkingHealth, setCheckingHealth] = useState(false);

  // Idea 7: Snapshot Diff Watcher
  const [snapshots, setSnapshots] = useState<Record<string, SnapshotInfo>>({});
  const [snapPlatform, setSnapPlatform] = useState<string>('instagram');

  // Idea 8: UTM Builder
  const [utmBaseUrl, setUtmBaseUrl] = useState('');
  const [utmSource, setUtmSource] = useState('instagram');
  const [utmMedium, setUtmMedium] = useState('social');
  const [utmCampaign, setUtmCampaign] = useState('daily_growth');
  const [utmResult, setUtmResult] = useState('');

  // Idea 6: Cross-Platform Dispatcher
  const [dispatchBrief, setDispatchBrief] = useState('');
  const [dispatchResults, setDispatchResults] = useState<Array<{ platform: string; label: string; copy: string }>>([]);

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
      } else {
        setHandles(DEFAULT_FALLBACK_HANDLES);
        writeCachedHandles(DEFAULT_FALLBACK_HANDLES);
      }
    } catch {
      const cached = readCachedHandles();
      if (cached) {
        setHandles(cached);
      } else {
        setHandles(DEFAULT_FALLBACK_HANDLES);
        writeCachedHandles(DEFAULT_FALLBACK_HANDLES);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHandles();
  }, []);

  // Idea 4: Ctrl+1..9 quick launch keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        const target = handles[idx];
        if (target) {
          e.preventDefault();
          void handleQuickOpen(target);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handles]);

  const upsertEntry = async (entry: SocialHandle): Promise<boolean> => {
    const normalizedUrl = normalizeUrl(entry.url);
    const optimistic: SocialHandle = {
      ...entry,
      url: normalizedUrl,
      category: entry.category ?? autoCategory(entry.label, normalizedUrl),
      updatedAt: new Date().toISOString()
    };
    try {
      const res = await fetch('/api/v1/handles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(optimistic)
      });
      const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : 'application/json';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { handles?: SocialHandle[] };
        if (Array.isArray(data.handles)) {
          setHandles(data.handles);
          writeCachedHandles(data.handles);
          return true;
        }
      }
    } catch {
      // fall through
    }
    setHandles((prev) => {
      const idx = prev.findIndex((h) => h.platform === optimistic.platform);
      const next = idx >= 0 ? prev.map((h, i) => (i === idx ? optimistic : h)) : [...prev, optimistic];
      writeCachedHandles(next);
      return next;
    });
    return false;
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
    await upsertEntry({
      platform,
      label,
      handle: newHandle.trim(),
      url,
      enabled: true,
      category: newCategory === 'General' ? autoCategory(label, url) : newCategory,
      updatedAt: new Date().toISOString()
    });
    setNewLabel('');
    setNewUrl('');
    setNewHandle('');
    setDrawer('none');
    setStatusMsg(`Added ${label}.`);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = bulkText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      setStatusMsg('Paste at least one website URL or "Name | URL" line.');
      return;
    }
    const newItems: SocialHandle[] = [];
    const existingPlatforms = new Set(handles.map((h) => h.platform));
    const now = new Date().toISOString();
    for (const line of lines) {
      const parts = line.split(/[|,]/).map((p) => p.trim());
      const label = parts.length >= 2 && parts[1] ? (parts[0] ?? '') : deriveLabelFromUrl(parts[0] ?? '');
      const rawUrl = parts.length >= 2 && parts[1] ? parts[1] : (parts[0] ?? '');
      const url = normalizeUrl(rawUrl);
      if (!url) continue;
      let platform = slugifyPlatform(label || url);
      while (existingPlatforms.has(platform)) {
        platform = `${platform}-${newItems.length + 1}`;
      }
      existingPlatforms.add(platform);
      const finalLabel = label || deriveLabelFromUrl(url);
      newItems.push({
        platform,
        label: finalLabel,
        handle: '',
        url,
        enabled: true,
        category: autoCategory(finalLabel, url),
        updatedAt: now
      });
    }
    if (newItems.length === 0) return;
    setHandles((prev) => {
      const next = [...prev, ...newItems];
      writeCachedHandles(next);
      return next;
    });
    setBulkText('');
    setDrawer('none');
    setBulkMode(false);
    setStatusMsg(`Imported ${newItems.length} website${newItems.length === 1 ? '' : 's'}.`);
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
      await fetch(`/api/v1/handles/${encodeURIComponent(item.platform)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
    setHandles((prev) => {
      const next = prev.filter((h) => h.platform !== item.platform);
      writeCachedHandles(next);
      return next;
    });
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
      await fetch(`/api/v1/handles/${encodeURIComponent(item.platform)}/open`, { method: 'POST' });
    } catch {
      // already opened
    }
  };

  const handleCheckHealth = async () => {
    setCheckingHealth(true);
    setStatusMsg('Checking uptime, latency & SSL across websites…');
    try {
      const res = await fetch('/api/v1/handles/health');
      const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { health?: HealthInfo[] };
        if (Array.isArray(data.health)) {
          const nextMap: Record<string, HealthInfo> = {};
          for (const h of data.health) nextMap[h.platform] = h;
          setHealthMap(nextMap);
          const upCount = data.health.filter((h) => h.ok).length;
          setStatusMsg(`Health check complete: ${upCount}/${data.health.length} reachable.`);
          return;
        }
      }
      setStatusMsg('Connect local API / Laptop Bridge to run live server health checks.');
    } catch {
      setStatusMsg('Could not run health check (local API offline).');
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleRunSnapshot = async () => {
    setStatusMsg(`Capturing snapshot for ${snapPlatform}…`);
    try {
      const res = await fetch(`/api/v1/handles/${encodeURIComponent(snapPlatform)}/snapshot`, {
        method: 'POST'
      });
      const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { snapshot?: SnapshotInfo };
        if (data.snapshot) {
          setSnapshots((prev) => ({ ...prev, [data.snapshot!.platform]: data.snapshot! }));
          setStatusMsg(data.snapshot.diffSummary ?? 'Snapshot captured.');
          return;
        }
      }
      setStatusMsg('Snapshot requires local ULTRON API.');
    } catch {
      setStatusMsg('Snapshot failed — check local API.');
    }
  };

  const handleBuildUtm = () => {
    const base = normalizeUrl(utmBaseUrl || handles[0]?.url || 'https://example.com');
    try {
      const u = new URL(base);
      if (utmSource.trim()) u.searchParams.set('utm_source', utmSource.trim());
      if (utmMedium.trim()) u.searchParams.set('utm_medium', utmMedium.trim());
      if (utmCampaign.trim()) u.searchParams.set('utm_campaign', utmCampaign.trim());
      const out = u.toString();
      setUtmResult(out);
      void navigator.clipboard?.writeText(out).catch(() => undefined);
      setStatusMsg('UTM link generated & ready.');
    } catch {
      setStatusMsg('Enter a valid URL for UTM generation.');
    }
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchBrief.trim()) return;
    try {
      const res = await fetch('/api/v1/handles/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brief: dispatchBrief.trim() })
      });
      const ct = typeof res.headers?.get === 'function' ? (res.headers.get('content-type') ?? '') : '';
      if (res.ok && ct.includes('application/json')) {
        const data = (await res.json()) as { dispatches?: Array<{ platform: string; label: string; copy: string }> };
        if (Array.isArray(data.dispatches)) {
          setDispatchResults(data.dispatches);
          setStatusMsg(`Generated ${data.dispatches.length} platform-tailored posts.`);
          return;
        }
      }
    } catch {
      // client fallback below
    }
    const localOut = handles.slice(0, 6).map((h) => ({
      platform: h.platform,
      label: h.label,
      copy: `[${h.label}] ${dispatchBrief.trim()}`
    }));
    setDispatchResults(localOut);
    setStatusMsg(`Generated ${localOut.length} platform drafts.`);
  };

  const handleRunDailyDigest = async () => {
    setStatusMsg('Running Daily Marketing Digest…');
    try {
      const res = await fetch('/api/v1/routines/routine-daily-marketing-digest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parameters: { focus: 'Ads, SEO & Social Growth' } })
      });
      if (res.ok) {
        setStatusMsg('Daily Marketing Digest completed and saved to Content Drafts.');
        return;
      }
    } catch {
      // fallback to chat
    }
    onAskUltron('Run my Daily Automated Marketing Digest across my handles and summarize');
  };

  const togglePin = (item: SocialHandle) => {
    void upsertEntry({ ...item, pinned: !item.pinned });
  };

  const filteredHandles = handles
    .filter((item) => {
      const cat = item.category ?? autoCategory(item.label, item.url);
      if (activeCategory !== 'All' && cat !== activeCategory) return false;
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.handle.toLowerCase().includes(q) ||
        item.platform.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));

  const leftDockItem = handles.find((h) => h.platform === dockLeft) ?? handles[0];
  const rightDockItem = handles.find((h) => h.platform === dockRight) ?? handles[1] ?? handles[0];

  return (
    <div className="companion-overview">
      <div className="companion-welcome" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1>Handles &amp; Websites ({handles.length})</h1>
          <p>Click any icon to open (or press Ctrl+1..9). Hover for name &amp; live status.</p>
          {statusMsg && <small>{statusMsg}</small>}
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            className="companion-input"
            placeholder="Search websites..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: '165px' }}
          />
          <button
            type="button"
            className="companion-secondary"
            onClick={() => setDrawer(drawer === 'dock' ? 'none' : 'dock')}
          >
            Split Dock
          </button>
          <button
            type="button"
            className="companion-secondary"
            disabled={checkingHealth}
            onClick={() => void handleCheckHealth()}
          >
            {checkingHealth ? 'Checking…' : 'Health'}
          </button>
          <button
            type="button"
            className="companion-secondary"
            onClick={() => setDrawer(drawer === 'snapshot' ? 'none' : 'snapshot')}
          >
            Watch Diff
          </button>
          <button
            type="button"
            className="companion-secondary"
            onClick={() => setDrawer(drawer === 'utm' ? 'none' : 'utm')}
          >
            UTM
          </button>
          <button
            type="button"
            className="companion-secondary"
            onClick={() => setDrawer(drawer === 'dispatch' ? 'none' : 'dispatch')}
          >
            Dispatch
          </button>
          <button
            type="button"
            className="companion-secondary"
            onClick={() => void handleRunDailyDigest()}
          >
            Digest
          </button>
          <button
            type="button"
            className="companion-secondary"
            onClick={() => setDrawer(drawer === 'lab' ? 'none' : 'lab')}
          >
            Growth Lab
          </button>
          <button
            type="button"
            className="companion-primary"
            onClick={() => setDrawer(drawer === 'add' ? 'none' : 'add')}
          >
            {drawer === 'add' ? 'Close' : '+ Add Website'}
          </button>
        </div>
      </div>

      {/* Category Filter Pills (Idea 4) */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            className={activeCategory === cat ? 'companion-primary' : 'companion-secondary'}
            style={{ padding: '5px 11px', fontSize: '12px' }}
            onClick={() => setActiveCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Ideas 11-20: Marketing & Growth Lab */}
      {drawer === 'lab' && (
        <HandlesGrowthLab
          handles={handles}
          onAskUltron={onAskUltron}
          onStatus={setStatusMsg}
        />
      )}

      {/* Idea 1 & 2: Embedded Split-Screen Dock + AI Auto-Action Bar */}
      {drawer === 'dock' && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
            <strong>Split-Screen Web Dock &amp; AI Action Bar</strong>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="companion-input"
                value={aiActionTarget}
                onChange={(e) => setAiActionTarget(e.target.value)}
              >
                {handles.map((h) => (
                  <option key={h.platform} value={h.platform}>{h.label}</option>
                ))}
              </select>
              <button
                type="button"
                className="companion-secondary"
                onClick={() => onAskUltron(`Open ${aiActionTarget} and summarize recent activity or key metrics`)}
              >
                AI Summarize
              </button>
              <button
                type="button"
                className="companion-secondary"
                onClick={() => onAskUltron(`Open ${aiActionTarget} and fetch new leads or updates`)}
              >
                AI Fetch Leads
              </button>
              <input
                className="companion-input"
                placeholder="Custom AI action..."
                value={customAiPrompt}
                onChange={(e) => setCustomAiPrompt(e.target.value)}
                style={{ width: '160px' }}
              />
              <button
                type="button"
                className="companion-primary"
                onClick={() => {
                  if (customAiPrompt.trim()) {
                    onAskUltron(`On ${aiActionTarget}: ${customAiPrompt.trim()}`);
                    setCustomAiPrompt('');
                  }
                }}
              >
                AI Run
              </button>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '12px' }}>
            {[{ slot: 'Left', item: leftDockItem, setSlot: setDockLeft }, { slot: 'Right', item: rightDockItem, setSlot: setDockRight }].map(
              ({ slot, item, setSlot }) => (
                <div key={slot} style={{ border: '1px solid var(--border-color)', borderRadius: '10px', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', background: 'var(--bg-surface-elevated)' }}>
                    <select
                      className="companion-input"
                      style={{ padding: '4px 8px', fontSize: '12px' }}
                      value={item?.platform ?? ''}
                      onChange={(e) => setSlot(e.target.value)}
                    >
                      {handles.map((h) => (
                        <option key={h.platform} value={h.platform}>{h.label}</option>
                      ))}
                    </select>
                    {item && (
                      <button
                        type="button"
                        className="companion-secondary"
                        style={{ padding: '4px 8px', fontSize: '11px' }}
                        onClick={() => void handleQuickOpen(item)}
                      >
                        Open Tab ↗
                      </button>
                    )}
                  </div>
                  {item && (
                    <iframe
                      title={`${slot} Dock - ${item.label}`}
                      src={item.url}
                      style={{ width: '100%', height: '320px', border: 'none', background: '#fff' }}
                      sandbox="allow-same-origin allow-scripts allow-forms allow-popups"
                    />
                  )}
                </div>
              )
            )}
          </div>
        </section>
      )}

      {/* Idea 7: Page Snapshot & Diff Watcher */}
      {drawer === 'snapshot' && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <h2 style={{ marginTop: 0, fontSize: '1rem' }}>Page Snapshot &amp; Diff Watcher</h2>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="companion-input"
              value={snapPlatform}
              onChange={(e) => setSnapPlatform(e.target.value)}
            >
              {handles.map((h) => (
                <option key={h.platform} value={h.platform}>{h.label}</option>
              ))}
            </select>
            <button type="button" className="companion-primary" onClick={() => void handleRunSnapshot()}>
              Capture &amp; Compare Diff
            </button>
          </div>
          {snapshots[snapPlatform] && (
            <div style={{ marginTop: '10px', fontSize: '12.5px' }}>
              <strong>{snapshots[snapPlatform]?.title}</strong> — {snapshots[snapPlatform]?.diffSummary}
            </div>
          )}
        </section>
      )}

      {/* Idea 8: UTM Link Builder */}
      {drawer === 'utm' && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <h2 style={{ marginTop: 0, fontSize: '1rem' }}>UTM Campaign Link Builder</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', alignItems: 'end' }}>
            <input className="companion-input" placeholder="Destination URL (https://...)" value={utmBaseUrl} onChange={(e) => setUtmBaseUrl(e.target.value)} />
            <input className="companion-input" placeholder="utm_source (instagram)" value={utmSource} onChange={(e) => setUtmSource(e.target.value)} />
            <input className="companion-input" placeholder="utm_medium (social)" value={utmMedium} onChange={(e) => setUtmMedium(e.target.value)} />
            <input className="companion-input" placeholder="utm_campaign" value={utmCampaign} onChange={(e) => setUtmCampaign(e.target.value)} />
            <button type="button" className="companion-primary" onClick={handleBuildUtm}>Build &amp; Copy UTM</button>
          </div>
          {utmResult && <p style={{ fontSize: '12px', marginTop: '8px', wordBreak: 'break-all' }}>{utmResult}</p>}
        </section>
      )}

      {/* Idea 6: Cross-Platform Content Dispatcher */}
      {drawer === 'dispatch' && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <h2 style={{ marginTop: 0, fontSize: '1rem' }}>Cross-Platform Campaign Dispatcher</h2>
          <form onSubmit={(e) => void handleDispatch(e)} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              className="companion-input"
              style={{ flex: 1, minWidth: '240px' }}
              placeholder="Write 1 campaign announcement or product update..."
              value={dispatchBrief}
              onChange={(e) => setDispatchBrief(e.target.value)}
            />
            <button type="submit" className="companion-primary">Generate Platform Posts</button>
          </form>
          {dispatchResults.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginTop: '12px' }}>
              {dispatchResults.map((d) => (
                <div key={d.platform} style={{ padding: '10px', borderRadius: '10px', border: '1px solid var(--border-color)', fontSize: '12px' }}>
                  <strong>{d.label}</strong>
                  <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{d.copy}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Add / Bulk Import Drawer */}
      {drawer === 'add' && (
        <section className="companion-card" style={{ marginBottom: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              {bulkMode ? 'Bulk Import Websites (20+ at once)' : 'Add Website or Marketing Handle'}
            </h2>
            <button type="button" className="companion-secondary" onClick={() => setBulkMode((prev) => !prev)}>
              {bulkMode ? 'Single Website' : 'Bulk Import (20+)'}
            </button>
          </div>

          {!bulkMode ? (
            <form
              onSubmit={(e) => void handleAddSingle(e)}
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', alignItems: 'end' }}
            >
              <label className="companion-label">
                Website Name
                <input required placeholder="e.g. Meta Ads Manager" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
              </label>
              <label className="companion-label">
                Website URL
                <input required placeholder="https://adsmanager.facebook.com" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
              </label>
              <label className="companion-label">
                Folder / Category
                <select className="companion-input" value={newCategory} onChange={(e) => setNewCategory(e.target.value as HandleCategory)}>
                  {CATEGORIES.filter((c) => c !== 'All').map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="companion-label">
                @Handle (optional)
                <input placeholder="@brand" value={newHandle} onChange={(e) => setNewHandle(e.target.value)} />
              </label>
              <button type="submit" className="companion-primary">Save Website</button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleBulkImport(e)} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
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
                <button type="submit" className="companion-primary">Import All Websites</button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Pure App Icon Grid */}
      {loading ? (
        <section className="companion-card">
          <p>Loading your accounts…</p>
        </section>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))',
            gap: '26px 18px',
            alignItems: 'center',
            justifyItems: 'center',
            paddingTop: '8px',
            paddingBottom: '28px'
          }}
        >
          {filteredHandles.map((item) => {
            const health = healthMap[item.platform];
            return (
              <button
                key={item.platform}
                type="button"
                className="handle-icon-tile"
                aria-label={`Open ${item.label}`}
                title={`${item.label} (${item.url})`}
                onClick={() => void handleQuickOpen(item)}
              >
                <span
                  role="button"
                  tabIndex={-1}
                  className="handle-tile-pin"
                  title={item.pinned ? 'Unpin' : 'Pin to top'}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePin(item);
                  }}
                >
                  {item.pinned ? '★' : '☆'}
                </span>
                <span
                  role="button"
                  tabIndex={-1}
                  className="handle-tile-remove"
                  title={`Remove ${item.label}`}
                  aria-label={`Remove ${item.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDelete(item);
                  }}
                >
                  ×
                </span>
                {health && (
                  <span
                    className={`handle-health-dot ${health.ok ? 'up' : 'down'}`}
                    title={health.ok ? `Online (${health.latencyMs}ms)` : 'Unreachable'}
                  />
                )}
                <PlatformLogo item={item} />
                <span className="handle-hover-name">
                  {item.label}
                  {health ? ` · ${health.ok ? `${health.latencyMs}ms` : 'Down'}` : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
