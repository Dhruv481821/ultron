import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.js';

describe('App Sidebar Toggles', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url === '/api/v1/chat/conversations') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ conversations: [] })
          });
        }
        if (url === '/api/v1/emergency-stop') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ state: 'running', stopped: false, generation: 1 })
          });
        }
        if (url === '/api/v1/orchestrate') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ reply: 'Live connection confirmed' })
          });
        }
        if (url === '/api/v1/approvals') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ invocations: [] })
          });
        }
        if (url.includes('/status')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ status: 'ok' })
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('routes an overview prompt through the existing orchestration contract', async () => {
    render(<App />);
    await waitFor(() => {
      expect((screen.getByLabelText('Ask Ultron anything…') as HTMLInputElement).disabled).toBe(false);
    });
    fireEvent.change(screen.getByLabelText('Ask Ultron anything…'), {
      target: { value: 'What is 2 + 2?' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/v1/orchestrate');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[1]?.method).toBe('POST');
      expect(JSON.parse(String(calls[0]?.[1]?.body))).toMatchObject({
        input: 'What is 2 + 2?',
        history: []
      });
    });
  });
  it('blocks overview execution while emergency stop status is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    render(<App />);
    await waitFor(() => {
      expect((screen.getByLabelText('Ask Ultron anything…') as HTMLInputElement).disabled).toBe(true);
    });
    expect((screen.getByLabelText('Ask Ultron anything…') as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/v1/orchestrate')).toBe(false);
  });

  it('closes left sidebar with ChatGPT-style close button and hides topbar clutter', () => {
    render(<App />);

    // Initially, left sidebar is open and has "New chat" button
    expect(screen.getByText('New chat')).toBeTruthy();
    expect(screen.queryByLabelText('Toggle Left Sidebar')).toBeNull();
    expect(screen.queryByLabelText('Desktop layout')).toBeNull();

    // Find and click the ChatGPT-style close button inside the left sidebar header
    const closeLeftBtn = screen.getByLabelText('Close left sidebar');
    fireEvent.click(closeLeftBtn);

    // Left sidebar should now be closed
    expect(screen.queryByText('New chat')).toBeNull();
  });

  it('moves Subsystems & Controls into Settings without a right sidebar', () => {
    render(<App />);

    expect(screen.queryByText('SUBSYSTEMS')).toBeNull();
    fireEvent.click(screen.getByText('Settings'));
    expect(screen.getByText('Subsystems & Controls')).toBeTruthy();
  });
});
