import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceFileEntry } from '@ultron/contracts';
import { WorkspacePanel } from './workspace-panel.js';

describe('WorkspacePanel', () => {
  const mockFiles: WorkspaceFileEntry[] = [
    {
      name: 'README.md',
      path: 'README.md',
      type: 'file',
      sizeBytes: 1024,
      updatedAt: '2026-11-04T10:00:00.000Z'
    },
    {
      name: 'index.ts',
      path: 'src/index.ts',
      type: 'file',
      sizeBytes: 512,
      updatedAt: '2026-11-04T10:05:00.000Z'
    }
  ];

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url === '/api/v1/workspace/files') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              root: 'D:/VS_code/Projects/Ultron/workspace',
              files: mockFiles
            })
          });
        }
        if (url.startsWith('/api/v1/workspace/files/content?path=')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              content: '# Hello from README\nThis is a test workspace file.'
            })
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

  it('renders file tree and loads workspace file list', async () => {
    render(<WorkspacePanel />);

    await waitFor(() => {
      expect(screen.getAllByText('README.md').length).toBeGreaterThan(0);
      expect(screen.getByText('index.ts')).toBeTruthy();
    });
  });

  it('selects a file and previews markdown content', async () => {
    render(<WorkspacePanel />);

    await waitFor(() => {
      expect(screen.getByTitle('README.md')).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle('README.md'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'Hello from README' })).toBeTruthy();
      expect(screen.getByText('This is a test workspace file.')).toBeTruthy();
    });
  });

  it('filters files when typing in search input', async () => {
    render(<WorkspacePanel />);

    await waitFor(() => {
      expect(screen.getByTitle('README.md')).toBeTruthy();
    });

    const searchInput = screen.getByPlaceholderText('Filter workspace files...');
    fireEvent.change(searchInput, { target: { value: 'index' } });

    expect(screen.queryByTitle('README.md')).toBeNull();
    expect(screen.getByText('index.ts')).toBeTruthy();
  });

  it('triggers onSendToChat when clicking Ask ULTRON button', async () => {
    const onSendToChat = vi.fn();
    render(<WorkspacePanel onSendToChat={onSendToChat} />);

    await waitFor(() => {
      expect(screen.getByTitle('README.md')).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle('README.md'));

    await waitFor(() => {
      expect(screen.getByText('⚡ Ask ULTRON')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('⚡ Ask ULTRON'));
    expect(onSendToChat).toHaveBeenCalledWith(
      expect.stringContaining('Review and analyze workspace file: README.md')
    );
  });
});
