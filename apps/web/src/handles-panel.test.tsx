import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HandlesPanel } from './handles-panel.js';

describe('HandlesPanel', () => {
  it('renders Instagram, YouTube, Facebook, X (Twitter), and Telegram handle cards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            handles: [
              { platform: 'instagram', label: 'Instagram', handle: '@dhruv', url: 'https://www.instagram.com/dhruv/', enabled: true, updatedAt: '' },
              { platform: 'youtube', label: 'YouTube', handle: '', url: 'https://www.youtube.com', enabled: true, updatedAt: '' },
              { platform: 'facebook', label: 'Facebook', handle: '', url: 'https://www.facebook.com', enabled: true, updatedAt: '' },
              { platform: 'twitter', label: 'X (Twitter)', handle: '', url: 'https://x.com', enabled: true, updatedAt: '' },
              { platform: 'telegram', label: 'Telegram', handle: '', url: 'https://web.telegram.org', enabled: true, updatedAt: '' }
            ]
          }),
          { status: 200 }
        )
      )
    );

    render(<HandlesPanel onAskUltron={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Instagram')).toBeTruthy();
      expect(screen.getByText('YouTube')).toBeTruthy();
      expect(screen.getByText('Facebook')).toBeTruthy();
      expect(screen.getByText('X (Twitter)')).toBeTruthy();
      expect(screen.getByText('Telegram')).toBeTruthy();
    });
  });
});
