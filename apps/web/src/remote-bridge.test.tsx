import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBridgeConfig, installRemoteBridge, saveBridgeConfig } from './remote-bridge.js';

describe('Remote / Vercel Bridge', () => {
  beforeEach(() => {
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      }
    });
    delete (window as unknown as { __ultronBridgeInstalled?: boolean }).__ultronBridgeInstalled;
  });

  it('saves and trims bridge config in localStorage', () => {
    saveBridgeConfig({
      apiUrl: 'https://ultron.example.com///',
      apiToken: '  tok_123  '
    });
    expect(getBridgeConfig()).toEqual({
      apiUrl: 'https://ultron.example.com',
      apiToken: 'tok_123'
    });
  });

  it('rewrites /api/* requests and attaches Authorization Bearer token when configured', async () => {
    const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal('fetch', mockFetch);

    saveBridgeConfig({
      apiUrl: 'https://laptop-tunnel.example.com',
      apiToken: 'secret-local-token'
    });
    installRemoteBridge();

    await window.fetch('/api/v1/status');

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://laptop-tunnel.example.com/v1/status');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer secret-local-token');
  });
});
