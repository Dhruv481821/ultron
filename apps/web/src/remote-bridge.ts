/**
 * ULTRON Remote / Vercel Bridge
 *
 * When hosted on Vercel (or any static origin), routes `/api/*` requests to the
 * owner-configured local/tunneled laptop API URL and attaches the owner's
 * Bearer token stored exclusively in browser localStorage.
 *
 * In local Vite dev (`localhost` / `127.0.0.1` without a custom override), `/api/*`
 * continues to pass through Vite's local dev proxy untouched.
 */

const STORAGE_URL_KEY = 'ultron_remote_api_url';
const STORAGE_TOKEN_KEY = 'ultron_remote_api_token';

export interface BridgeConfig {
  apiUrl: string;
  apiToken: string;
}

export function getBridgeConfig(): BridgeConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { apiUrl: '', apiToken: '' };
  }
  return {
    apiUrl: (localStorage.getItem(STORAGE_URL_KEY) || '').trim().replace(/\/+$/, ''),
    apiToken: (localStorage.getItem(STORAGE_TOKEN_KEY) || '').trim()
  };
}

export function saveBridgeConfig(config: BridgeConfig): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const cleanUrl = config.apiUrl.trim().replace(/\/+$/, '');
  const cleanToken = config.apiToken.trim();
  if (cleanUrl) {
    localStorage.setItem(STORAGE_URL_KEY, cleanUrl);
  } else {
    localStorage.removeItem(STORAGE_URL_KEY);
  }
  if (cleanToken) {
    localStorage.setItem(STORAGE_TOKEN_KEY, cleanToken);
  } else {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
  }
}

export function installRemoteBridge(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const w = window as unknown as { __ultronBridgeInstalled?: boolean; fetch: typeof window.fetch };
  if (w.__ultronBridgeInstalled) return;
  w.__ultronBridgeInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const cfg = getBridgeConfig();
    if (!cfg.apiUrl) {
      return nativeFetch(input, init);
    }

    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!rawUrl.startsWith('/api/')) {
      return nativeFetch(input, init);
    }

    const targetUrl = `${cfg.apiUrl}${rawUrl.replace(/^\/api/, '')}`;
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    if (cfg.apiToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${cfg.apiToken}`);
    }

    if (input instanceof Request) {
      return nativeFetch(new Request(targetUrl, { ...init, headers }));
    }
    return nativeFetch(targetUrl, { ...init, headers });
  };
}
