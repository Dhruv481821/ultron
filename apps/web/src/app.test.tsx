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
    await screen.findByText('SYSTEM RUNNING');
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
    await screen.findByText('STATUS UNKNOWN');
    expect((screen.getByLabelText('Ask Ultron anything…') as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/v1/orchestrate')).toBe(false);
  });

  it('toggles left sidebar with ChatGPT-style close button and reopen button', () => {
    render(<App />);

    // Initially, left sidebar is open and has "New chat" button
    expect(screen.getByText('New chat')).toBeTruthy();

    // Find and click the ChatGPT-style close button inside the left sidebar header
    const closeLeftBtn = screen.getByLabelText('Close left sidebar');
    fireEvent.click(closeLeftBtn);

    // Left sidebar should now be closed
    expect(screen.queryByText('New chat')).toBeNull();

    // Reopen via topbar toggle button
    const openLeftBtn = screen.getByLabelText('Toggle Left Sidebar');
    fireEvent.click(openLeftBtn);

    // Left sidebar should be visible again
    expect(screen.getByText('New chat')).toBeTruthy();
  });

  it('toggles right Subsystems sidebar with close button and reopen button', () => {
    render(<App />);

    // Initially, right sidebar is open and has "SUBSYSTEMS" header
    expect(screen.getByText('SUBSYSTEMS')).toBeTruthy();

    // Find and click the close button inside the Subsystems sidebar header
    const closeRightBtn = screen.getByLabelText('Close right sidebar');
    fireEvent.click(closeRightBtn);

    // Right sidebar should now be closed
    expect(screen.queryByText('SUBSYSTEMS')).toBeNull();

    // Reopen via topbar Subsystems button
    const toggleSubsystemsBtn = screen.getByText('Subsystems');
    fireEvent.click(toggleSubsystemsBtn);

    // Right sidebar should be visible again
    expect(screen.getByText('SUBSYSTEMS')).toBeTruthy();
  });
});
