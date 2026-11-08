import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeStudioPanel } from './code-studio-panel.js';

describe('CodeStudioPanel', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, options?: RequestInit) => {
        if (url === '/api/v1/workspace/files') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              root: 'D:/VS_code/Projects/Ultron/workspace',
              files: [
                {
                  name: 'index.html',
                  path: 'index.html',
                  type: 'file',
                  sizeBytes: 250,
                  updatedAt: '2026-11-08T10:00:00.000Z'
                }
              ]
            })
          });
        }
        if (url.startsWith('/api/v1/workspace/files/content?path=')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              content: '<div class="box">Spinning Box</div>'
            })
          });
        }
        if (url === '/api/v1/workspace/terminal') {
          const body = JSON.parse(String(options?.body || '{}'));
          return Promise.resolve({
            ok: true,
            json: async () => ({
              command: body.command,
              exitCode: 0,
              stdout: 'index.html\nstyles.css',
              stderr: '',
              durationMs: 14
            })
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders Code Studio with Screen 1 (Code Editor) and Screen 2 (Code Result) side by side', async () => {
    render(
      <CodeStudioPanel
        initialPath="index.html"
        initialContent="<html><body><h1>Test</h1></body></html>"
      />
    );

    expect(screen.getByText('Code Studio & Live Preview')).toBeTruthy();
    expect(screen.getByText('Screen 1')).toBeTruthy();
    expect(screen.getByText(/Screen 2/)).toBeTruthy();
    expect(screen.getByText('Terminal')).toBeTruthy();
    expect(screen.getByText(/Format Code/i)).toBeTruthy();
    expect(screen.getByText(/Save \(Ctrl\+S\)/i)).toBeTruthy();
    expect(screen.getByTitle('ULTRON Live Code Preview')).toBeTruthy();
  });

  it('toggles the integrated terminal drawer with Ctrl + ` keyboard shortcut and button', async () => {
    render(
      <CodeStudioPanel
        initialPath="index.html"
        initialContent="<style>.box{color:red}</style>"
      />
    );

    // Initially, terminal drawer is hidden
    expect(screen.queryByPlaceholderText(/Type shell command/i)).toBeNull();

    // Toggle terminal open using Ctrl + ` shortcut key
    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    expect(screen.getByPlaceholderText(/Type shell command/i)).toBeTruthy();
    expect(screen.getByRole('region', { name: /Integrated Terminal/i })).toBeTruthy();

    // Toggle terminal closed using Ctrl + ` shortcut key
    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    expect(screen.queryByPlaceholderText(/Type shell command/i)).toBeNull();

    // Toggle terminal open using Terminal button
    const terminalBtn = screen.getByText('Terminal');
    fireEvent.click(terminalBtn);
    expect(screen.getByPlaceholderText(/Type shell command/i)).toBeTruthy();
  });

  it('executes a terminal command and displays stdout in terminal screen', async () => {
    render(<CodeStudioPanel />);

    // Open terminal drawer
    const terminalBtn = screen.getByText('Terminal');
    fireEvent.click(terminalBtn);

    const input = screen.getByPlaceholderText(/Type shell command/i);
    fireEvent.change(input, { target: { value: 'dir' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText(/styles\.css/i)).toBeTruthy();
    });
  });
});
