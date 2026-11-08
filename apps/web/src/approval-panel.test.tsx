import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalPanel } from './approval-panel.js';

describe('ApprovalPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders empty state when there are no pending invocations', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          invocations: []
        })
      })
    );

    render(<ApprovalPanel />);
    expect(await screen.findByText('No tool invocations awaiting approval.')).toBeTruthy();
  });

  it('renders pending invocation with approve and reject buttons', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          invocations: [
            {
              invocationId: 'inv-test-123',
              toolId: 'file.read',
              arguments: { path: 'notes.txt' },
              argumentsFingerprint: 'abcdef0123456789abcdef0123456789',
              status: 'pending',
              createdAt: '2026-11-03T00:00:00.000Z',
              expiresAt: '2026-11-03T00:05:00.000Z'
            }
          ]
        })
      })
    );

    render(<ApprovalPanel />);
    expect(await screen.findByText('Tool: file.read')).toBeTruthy();
    expect(await screen.findByText('✓ Approve & Run Once')).toBeTruthy();
    expect(await screen.findByText('✗ Reject Action')).toBeTruthy();
  });
});
