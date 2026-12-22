import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const HANDLES_LIST_TOOL_ID = 'handles.list';
export const HANDLES_OPEN_TOOL_ID = 'handles.open';

export interface SocialHandleRecord {
  platform: string;
  label: string;
  handle: string;
  url: string;
  enabled: boolean;
  updatedAt: string;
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
  input: { platform: string; label?: string; handle?: string; url?: string; enabled?: boolean },
  customPath?: string
): SocialHandleRecord[] {
  const platform = input.platform.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!platform) return loadSocialHandles(customPath);

  const list = loadSocialHandles(customPath);
  const existingIdx = list.findIndex((h) => h.platform === platform);
  const handle = (input.handle ?? '').trim();
  const url = buildProfileUrl(platform, handle, input.url);
  const record: SocialHandleRecord = {
    platform,
    label: (input.label ?? list[existingIdx]?.label ?? platform).trim() || platform,
    handle,
    url,
    enabled: input.enabled ?? list[existingIdx]?.enabled ?? true,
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
