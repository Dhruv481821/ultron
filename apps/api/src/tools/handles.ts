import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const HANDLES_LIST_TOOL_ID = 'handles.list';
export const HANDLES_OPEN_TOOL_ID = 'handles.open';

export type HandleCategory = 'Social' | 'Ads' | 'SEO' | 'CRM' | 'Analytics' | 'General';

export interface SocialHandleRecord {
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

export interface HandleHealthResult {
  platform: string;
  label: string;
  url: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  ssl: boolean;
  checkedAt: string;
  error?: string;
}

export interface HandleSnapshotRecord {
  platform: string;
  url: string;
  title: string;
  hash: string;
  textPreview: string;
  contentLength: number;
  checkedAt: string;
  changed?: boolean;
  diffSummary?: string;
}

export function autoCategorizeHandle(label: string, url: string): HandleCategory {
  const text = `${label} ${url}`.toLowerCase();
  if (/(adsmanager|ads\.google|tiktok\.com|campaignmanager|meta\s*ads|adroll|taboola)/.test(text)) {
    return 'Ads';
  }
  if (/(semrush|ahrefs|moz|screaming|ubersuggest|search\.google|yoast|seo)/.test(text)) {
    return 'SEO';
  }
  if (/(hubspot|salesforce|zoho|pipedrive|klaviyo|mailchimp|activecampaign|crm|shopify)/.test(text)) {
    return 'CRM';
  }
  if (/(analytics|hotjar|mixpanel|amplitude|clarity|plausible|matomo|looker)/.test(text)) {
    return 'Analytics';
  }
  if (/(instagram|telegram|whatsapp|twitter|x\.com|youtube|facebook|linkedin|discord|threads)/.test(text)) {
    return 'Social';
  }
  return 'General';
}

const DEFAULT_HANDLES: SocialHandleRecord[] = [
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
    platform: 'twitter',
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
  },
  {
    platform: 'linkedin',
    label: 'LinkedIn',
    handle: '',
    url: 'https://www.linkedin.com',
    enabled: false,
    updatedAt: ''
  },
  {
    platform: 'github',
    label: 'GitHub',
    handle: '',
    url: 'https://github.com',
    enabled: true,
    updatedAt: ''
  },
  {
    platform: 'discord',
    label: 'Discord',
    handle: '',
    url: 'https://discord.com/app',
    enabled: false,
    updatedAt: ''
  }
];

export function resolveHandlesFilePath(customPath?: string): string {
  if (customPath) return customPath;
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, 'data'))) return resolve(cwd, 'data', 'social-handles.json');
  if (existsSync(resolve(cwd, '..', '..', 'data'))) {
    return resolve(cwd, '..', '..', 'data', 'social-handles.json');
  }
  return resolve(cwd, 'data', 'social-handles.json');
}

export function buildProfileUrl(platform: string, handle: string, explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) {
    const raw = explicitUrl.trim();
    return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  }
  const clean = handle.trim().replace(/^@+/, '');
  if (!clean) {
    const def = DEFAULT_HANDLES.find((d) => d.platform === platform);
    return def?.url ?? 'https://www.google.com';
  }
  switch (platform) {
    case 'instagram':
      return `https://www.instagram.com/${encodeURIComponent(clean)}/`;
    case 'youtube':
      return `https://www.youtube.com/@${encodeURIComponent(clean)}`;
    case 'facebook':
      return `https://www.facebook.com/${encodeURIComponent(clean)}`;
    case 'twitter':
      return `https://x.com/${encodeURIComponent(clean)}`;
    case 'telegram':
      return `https://t.me/${encodeURIComponent(clean)}`;
    case 'whatsapp': {
      const digits = clean.replace(/[^0-9]/g, '');
      return digits.length >= 7 ? `https://wa.me/${digits}` : 'https://web.whatsapp.com';
    }
    case 'linkedin':
      return `https://www.linkedin.com/in/${encodeURIComponent(clean)}`;
    case 'github':
      return `https://github.com/${encodeURIComponent(clean)}`;
    default:
      return explicitUrl?.trim() || 'https://www.google.com';
  }
}

export function loadSocialHandles(customPath?: string): SocialHandleRecord[] {
  const filePath = resolveHandlesFilePath(customPath);
  if (!existsSync(filePath)) {
    return DEFAULT_HANDLES.map((h) => ({ ...h }));
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as SocialHandleRecord[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_HANDLES.map((h) => ({ ...h }));
    }
    // Merge any new default platforms missing from older saved file
    const map = new Map(parsed.map((item) => [item.platform.toLowerCase(), item]));
    for (const def of DEFAULT_HANDLES) {
      if (!map.has(def.platform)) {
        map.set(def.platform, { ...def });
      }
    }
    return Array.from(map.values());
  } catch {
    return DEFAULT_HANDLES.map((h) => ({ ...h }));
  }
}

export function saveSocialHandles(handles: SocialHandleRecord[], customPath?: string): void {
  const filePath = resolveHandlesFilePath(customPath);
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(filePath, JSON.stringify(handles, null, 2), 'utf-8');
}

export function upsertSocialHandle(
  input: {
    platform: string;
    label?: string;
    handle?: string;
    url?: string;
    enabled?: boolean;
    category?: HandleCategory;
    pinned?: boolean;
  },
  customPath?: string
): SocialHandleRecord[] {
  const platform = input.platform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!platform) return loadSocialHandles(customPath);

  const list = loadSocialHandles(customPath);
  const existingIdx = list.findIndex((h) => h.platform === platform);
  const existing = existingIdx >= 0 ? list[existingIdx] : undefined;
  const handle = (input.handle ?? existing?.handle ?? '').trim();
  const explicitUrl = input.url ?? (input.handle !== undefined ? undefined : existing?.url);
  const url = buildProfileUrl(platform, handle, explicitUrl);
  const label = (input.label ?? existing?.label ?? platform).trim() || platform;
  const record: SocialHandleRecord = {
    platform,
    label,
    handle,
    url,
    enabled: input.enabled ?? existing?.enabled ?? true,
    category: input.category ?? existing?.category ?? autoCategorizeHandle(label, url),
    pinned: input.pinned ?? existing?.pinned ?? false,
    clickCount: existing?.clickCount ?? 0,
    ...(existing?.lastOpenedAt ? { lastOpenedAt: existing.lastOpenedAt } : {}),
    updatedAt: new Date().toISOString()
  };

  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.push(record);
  }
  saveSocialHandles(list, customPath);
  return list;
}

export function incrementHandleClick(platform: string, customPath?: string): SocialHandleRecord[] {
  const normalized = platform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const list = loadSocialHandles(customPath);
  const idx = list.findIndex(
    (h) => h.platform === normalized || h.label.toLowerCase() === platform.trim().toLowerCase()
  );
  if (idx >= 0 && list[idx]) {
    list[idx] = {
      ...list[idx]!,
      clickCount: (list[idx]!.clickCount ?? 0) + 1,
      lastOpenedAt: new Date().toISOString()
    };
    saveSocialHandles(list, customPath);
  }
  return list;
}

export async function checkHandleHealth(
  item: Pick<SocialHandleRecord, 'platform' | 'label' | 'url'>,
  timeoutMs = 4000
): Promise<HandleHealthResult> {
  const started = Date.now();
  const ssl = /^https:\/\//i.test(item.url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res = await fetch(item.url, { method: 'HEAD', signal: controller.signal, redirect: 'follow' });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(item.url, { method: 'GET', signal: controller.signal, redirect: 'follow' });
    }
    return {
      platform: item.platform,
      label: item.label,
      url: item.url,
      ok: res.status >= 200 && res.status < 400,
      statusCode: res.status,
      latencyMs: Date.now() - started,
      ssl,
      checkedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      platform: item.platform,
      label: item.label,
      url: item.url,
      ok: false,
      statusCode: null,
      latencyMs: Date.now() - started,
      ssl,
      checkedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : 'Unreachable'
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAllHandlesHealth(customPath?: string): Promise<HandleHealthResult[]> {
  const handles = loadSocialHandles(customPath);
  return Promise.all(handles.map((h) => checkHandleHealth(h)));
}

function resolveSnapshotsPath(customHandlesPath?: string): string {
  const base = resolveHandlesFilePath(customHandlesPath);
  return resolve(dirname(base), 'handle-snapshots.json');
}

export function loadHandleSnapshots(customHandlesPath?: string): Record<string, HandleSnapshotRecord> {
  const snapPath = resolveSnapshotsPath(customHandlesPath);
  if (!existsSync(snapPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(snapPath, 'utf-8')) as Record<string, HandleSnapshotRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function snapshotHandlePage(
  platform: string,
  customHandlesPath?: string
): Promise<HandleSnapshotRecord> {
  const handles = loadSocialHandles(customHandlesPath);
  const target = handles.find((h) => h.platform === platform.trim().toLowerCase());
  if (!target) {
    throw new Error(`Handle "${platform}" not found.`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  let html = '';
  try {
    const res = await fetch(target.url, { method: 'GET', signal: controller.signal, redirect: 'follow' });
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] ?? target.label).replace(/\s+/g, ' ').trim();
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hash = createHash('sha256').update(plain).digest('hex').slice(0, 16);
  const textPreview = plain.slice(0, 240);

  const all = loadHandleSnapshots(customHandlesPath);
  const prev = all[target.platform];
  const changed = prev ? prev.hash !== hash : false;
  const diffSummary = !prev
    ? 'Baseline snapshot captured.'
    : changed
      ? `Page content changed (${prev.contentLength} -> ${plain.length} chars, title: "${title}").`
      : 'No changes detected since last snapshot.';

  const record: HandleSnapshotRecord = {
    platform: target.platform,
    url: target.url,
    title,
    hash,
    textPreview,
    contentLength: plain.length,
    checkedAt: new Date().toISOString(),
    changed,
    diffSummary
  };

  all[target.platform] = record;
  const snapPath = resolveSnapshotsPath(customHandlesPath);
  if (!existsSync(dirname(snapPath))) {
    mkdirSync(dirname(snapPath), { recursive: true });
  }
  writeFileSync(snapPath, JSON.stringify(all, null, 2), 'utf-8');
  return record;
}

export function buildUtmUrl(
  baseUrl: string,
  params: { source?: string; medium?: string; campaign?: string; content?: string }
): string {
  const normalized = /^https?:\/\//i.test(baseUrl.trim()) ? baseUrl.trim() : `https://${baseUrl.trim()}`;
  const url = new URL(normalized);
  if (params.source?.trim()) url.searchParams.set('utm_source', params.source.trim());
  if (params.medium?.trim()) url.searchParams.set('utm_medium', params.medium.trim());
  if (params.campaign?.trim()) url.searchParams.set('utm_campaign', params.campaign.trim());
  if (params.content?.trim()) url.searchParams.set('utm_content', params.content.trim());
  return url.toString();
}

export function getHandlesAnalytics(customPath?: string): {
  totalHandles: number;
  totalClicks: number;
  byCategory: Record<string, number>;
  topClicked: Array<{ platform: string; label: string; clickCount: number; lastOpenedAt?: string }>;
} {
  const list = loadSocialHandles(customPath);
  const byCategory: Record<string, number> = {};
  let totalClicks = 0;
  for (const item of list) {
    const cat = item.category ?? autoCategorizeHandle(item.label, item.url);
    byCategory[cat] = (byCategory[cat] ?? 0) + 1;
    totalClicks += item.clickCount ?? 0;
  }
  const topClicked = [...list]
    .sort((a, b) => (b.clickCount ?? 0) - (a.clickCount ?? 0))
    .slice(0, 8)
    .map((h) => ({
      platform: h.platform,
      label: h.label,
      clickCount: h.clickCount ?? 0,
      ...(h.lastOpenedAt ? { lastOpenedAt: h.lastOpenedAt } : {})
    }));
  return { totalHandles: list.length, totalClicks, byCategory, topClicked };
}

export function dispatchCampaignBrief(
  brief: string,
  platforms: string[],
  customPath?: string
): Array<{ platform: string; label: string; copy: string; url: string }> {
  const cleanBrief = brief.trim();
  const handles = loadSocialHandles(customPath);
  const selected =
    platforms.length > 0
      ? handles.filter((h) => platforms.includes(h.platform))
      : handles.filter((h) => h.enabled).slice(0, 6);

  return selected.map((h) => {
    let copy = cleanBrief;
    if (h.platform === 'instagram') {
      copy = `✨ ${cleanBrief}\n\n👉 Save & share this post!\n#Marketing #Growth #AI #Reels`;
    } else if (h.platform === 'twitter' || h.platform === 'x') {
      const short = cleanBrief.length > 220 ? `${cleanBrief.slice(0, 217)}...` : cleanBrief;
      copy = `🧵 ${short}\n\n#BuildInPublic #Growth`;
    } else if (h.platform === 'linkedin') {
      copy = `Key Insight:\n\n${cleanBrief}\n\nWhat's your take? Drop a comment below. #MarketingStrategy #Leadership`;
    } else if (h.platform === 'telegram') {
      copy = `📢 Update:\n${cleanBrief}\n\n🔗 ${h.url}`;
    } else {
      copy = `[${h.label}] ${cleanBrief}`;
    }
    return { platform: h.platform, label: h.label, copy, url: h.url };
  });
}

export function deleteSocialHandle(platform: string, customPath?: string): SocialHandleRecord[] {
  const normalized = platform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!normalized) return loadSocialHandles(customPath);
  const list = loadSocialHandles(customPath).filter((h) => h.platform !== normalized);
  saveSocialHandles(list, customPath);
  return list;
}

export function createHandlesListToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: HANDLES_LIST_TOOL_ID,
    name: 'List Social Handles',
    description:
      'Lists all configured social and platform account handles (Instagram, YouTube, Facebook, X/Twitter, Telegram, etc.).',
    riskClassification: 'GREEN',
    timeoutMs: 5_000,
    inputSchema: {
      type: 'object',
      properties: {}
    },
    outputDescription: 'List of configured account handles and URLs.'
  });
}

export function createHandlesListImplementation(customPath?: string): ToolImplementation {
  return async (): Promise<Record<string, unknown>> => {
    const handles = loadSocialHandles(customPath).filter((h) => h.enabled);
    const configured = handles.filter((h) => h.handle.length > 0);
    const summary =
      configured.length > 0
        ? configured.map((h) => `${h.label}: ${h.handle} (${h.url})`).join(', ')
        : handles.map((h) => h.label).join(', ');
    return {
      success: true,
      handles,
      configuredCount: configured.length,
      message:
        configured.length > 0
          ? `Your connected handles, sir: ${summary}.`
          : `You have ${handles.length} platforms enabled (${summary}). Add your usernames in the Handles tab so I can open your exact profiles.`
    };
  };
}

export function createHandlesOpenToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: HANDLES_OPEN_TOOL_ID,
    name: 'Open Social Handle',
    description:
      'Opens one of the owner’s configured social/platform accounts (Instagram, YouTube, Facebook, X/Twitter, Telegram, etc.) in the browser.',
    riskClassification: 'GREEN',
    timeoutMs: 10_000,
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          description: 'Platform name (e.g., "instagram", "youtube", "facebook", "twitter", "telegram").'
        }
      },
      required: ['platform']
    },
    outputDescription: 'Opened URL and account status.'
  });
}

export function createHandlesOpenImplementation(customPath?: string): ToolImplementation {
  return async (args): Promise<Record<string, unknown>> => {
    let platform = String(args['platform'] ?? '').trim().toLowerCase();
    if (platform === 'x') platform = 'twitter';

    const list = loadSocialHandles(customPath);
    const found = list.find((h) => h.platform === platform || h.label.toLowerCase() === platform);
    if (!found) {
      return {
        success: false,
        platform,
        message: `Platform "${platform}" is not configured in your Handles yet, sir.`
      };
    }
    if (!found.enabled) {
      return {
        success: false,
        platform,
        message: `Access to ${found.label} is currently disabled in Handles, sir. Enable it to allow Ultron access.`
      };
    }

    const targetUrl = found.url || buildProfileUrl(found.platform, found.handle);
    if (process.platform === 'win32' && process.env.NODE_ENV !== 'test') {
      const child = spawn('cmd.exe', ['/c', `start "" "${targetUrl}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    }

    return {
      success: true,
      platform: found.platform,
      label: found.label,
      handle: found.handle,
      url: targetUrl,
      message: found.handle
        ? `Opened your ${found.label} account (${found.handle}), sir.`
        : `Opened ${found.label} (${targetUrl}) on your screen, sir.`
    };
  };
}
