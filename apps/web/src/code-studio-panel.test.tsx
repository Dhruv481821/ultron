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

  it('renders Code Studio with terminal and live preview', async () => {
    render(
      <CodeStudioPanel
        initialPath="index.html"
        initialContent="<html><body><h1>Test</h1></body></html>"
      />
    );

    expect(screen.getByText('Code Studio & Live Preview')).toBeTruthy();
    expect(screen.getByText('Terminal')).toBeTruthy();
    expect(screen.getByTitle('ULTRON Live Code Preview')).toBeTruthy();
  });

  it('executes a terminal command and displays stdout in terminal screen', async () => {
    render(<CodeStudioPanel />);

    const input = screen.getByPlaceholderText(/Type shell command/i);
    fireEvent.change(input, { target: { value: 'dir' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText(/styles\.css/i)).toBeTruthy();
    });
  });

  it('switches between Terminal and Code Editor tabs', async () => {
    render(
      <CodeStudioPanel
        initialPath="index.html"
        initialContent="<style>.box{color:red}</style>"
      />
    );

    const editorTabBtn = screen.getByText(/Code Editor/i);
    fireEvent.click(editorTabBtn);

    expect(screen.getByText(/Format Code/i)).toBeTruthy();
    expect(screen.getByText(/Save \(Ctrl\+S\)/i)).toBeTruthy();
  });
});
