import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HandlesPanel } from './handles-panel.js';

describe('HandlesPanel', () => {
  it('renders 1-click launch buttons for Instagram, Telegram, WhatsApp, X, YouTube, Facebook', async () => {
    vi.stubGlobal('open', vi.fn());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            handles: [
              { platform: 'instagram', label: 'Instagram', handle: '', url: 'https://www.instagram.com', enabled: true, updatedAt: '' },
              { platform: 'telegram', label: 'Telegram', handle: '', url: 'https://web.telegram.org', enabled: true, updatedAt: '' },
              { platform: 'whatsapp', label: 'WhatsApp', handle: '', url: 'https://web.whatsapp.com', enabled: true, updatedAt: '' },
              { platform: 'twitter', label: 'X (Twitter)', handle: '', url: 'https://x.com', enabled: true, updatedAt: '' },
              { platform: 'youtube', label: 'YouTube', handle: '', url: 'https://www.youtube.com', enabled: true, updatedAt: '' },
              { platform: 'facebook', label: 'Facebook', handle: '', url: 'https://www.facebook.com', enabled: true, updatedAt: '' }
            ]
          }),
          { status: 200 }
        )
      )
    );

    render(<HandlesPanel onAskUltron={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Open Instagram')).toBeTruthy();
      expect(screen.getByText('Open Telegram')).toBeTruthy();
      expect(screen.getByText('Open WhatsApp')).toBeTruthy();
      expect(screen.getByText('Open X (Twitter)')).toBeTruthy();
      expect(screen.getByText('Open YouTube')).toBeTruthy();
      expect(screen.getByText('Open Facebook')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Open WhatsApp'));
    expect(window.open).toHaveBeenCalledWith('https://web.whatsapp.com', '_blank', 'noopener,noreferrer');
  });
});
