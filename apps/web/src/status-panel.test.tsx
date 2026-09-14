import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusPanel } from './status-panel.js';
describe('StatusPanel', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('shows the API status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'ok',
          service: 'ultron-api',
          timestamp: '2026-01-01T00:00:00.000Z'
        })
      })
    );
    render(<StatusPanel />);
    expect(await screen.findByText('Local API: ok')).toBeTruthy();
  });
});
