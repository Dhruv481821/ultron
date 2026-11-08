import { render, screen, waitFor } from '@testing-library/react';
import type { MemoryItemList } from '@ultron/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryPanel } from './memory-panel.js';

describe('MemoryPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders memory management controls and capture form', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ items: [] }) as MemoryItemList
      })
    );

    render(<MemoryPanel />);

    expect(screen.getByText('Structured Memory Subsystem')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('+ Store Memory')).toBeTruthy();
    });
    expect(screen.getByPlaceholderText(/e.g. User prefers Python/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/Search stored memory content/)).toBeTruthy();
  });

  it('renders loaded memory items with metadata and badges', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () =>
          ({
            items: [
              {
                id: '11111111-2222-3333-4444-555555555555',
                ownerId: 'default-owner',
                workspaceId: 'default-workspace',
                type: 'preference',
                content: 'User prefers dark mode and concise responses',
                source: { kind: 'user', reference: null },
                confidence: 0.95,
                sensitivity: 'normal',
                accessScope: 'owner',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                expiresAt: null,
                supersedesId: null,
                pinned: true
              }
            ]
          }) as MemoryItemList
      })
    );

    render(<MemoryPanel />);

    await waitFor(() => {
      expect(screen.getByText('User prefers dark mode and concise responses')).toBeTruthy();
      expect(screen.getByText('📌 PINNED')).toBeTruthy();
      expect(screen.getByText('95% CONFIDENCE')).toBeTruthy();
      expect(screen.getByText('✏️ Correct')).toBeTruthy();
      expect(screen.getByText('🗑️ Forget')).toBeTruthy();
    });
  });
});
