import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandlesPanel } from './handles-panel.js';

describe('HandlesPanel', () => {
  afterEach(() => {
    cleanup();
  });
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
      expect(screen.getByLabelText('Open Instagram')).toBeTruthy();
      expect(screen.getByLabelText('Open Telegram')).toBeTruthy();
      expect(screen.getByLabelText('Open WhatsApp')).toBeTruthy();
      expect(screen.getByLabelText('Open X (Twitter)')).toBeTruthy();
      expect(screen.getByLabelText('Open YouTube')).toBeTruthy();
      expect(screen.getByLabelText('Open Facebook')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Open WhatsApp'));
    expect(window.open).toHaveBeenCalledWith('https://web.whatsapp.com', '_blank', 'noopener,noreferrer');
  });

  it('adds a custom marketing website and supports bulk import offline', async () => {
    vi.stubGlobal('open', vi.fn());
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    render(<HandlesPanel onAskUltron={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('+ Add Website')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('+ Add Website'));
    fireEvent.change(screen.getByPlaceholderText('e.g. Meta Ads Manager'), {
      target: { value: 'HubSpot CRM' }
    });
    fireEvent.change(screen.getByPlaceholderText('https://adsmanager.facebook.com'), {
      target: { value: 'app.hubspot.com' }
    });
    fireEvent.click(screen.getByText('Save Website'));

    await waitFor(() => {
      expect(screen.getByLabelText('Open HubSpot CRM')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Open HubSpot CRM'));
    expect(window.open).toHaveBeenCalledWith('https://app.hubspot.com', '_blank', 'noopener,noreferrer');
  });
});
