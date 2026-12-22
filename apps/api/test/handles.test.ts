import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  matchChainedFastPathProposals,
  matchFastPathProposal
} from '../src/orchestrator/orchestrator.js';
import {
  autoCategorizeHandle,
  buildUtmUrl,
  createHandlesListImplementation,
  createHandlesOpenImplementation,
  dispatchCampaignBrief,
  getHandlesAnalytics,
  incrementHandleClick,
  loadSocialHandles,
  upsertSocialHandle
} from '../src/tools/handles.js';

describe('Social Handles Store, Tools & Fast-Paths', () => {
  it('loads default platforms including instagram, youtube, facebook, twitter, telegram', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-handles-'));
    try {
      const file = join(dir, 'handles.json');
      const list = loadSocialHandles(file);
      const platforms = list.map((h) => h.platform);
      expect(platforms).toContain('instagram');
      expect(platforms).toContain('youtube');
      expect(platforms).toContain('facebook');
      expect(platforms).toContain('twitter');
      expect(platforms).toContain('telegram');
      expect(platforms).toContain('whatsapp');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('upserts and opens a configured handle cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-handles-'));
    try {
      const file = join(dir, 'handles.json');
      upsertSocialHandle({ platform: 'instagram', handle: '@dhruv_dev', enabled: true }, file);

      const listImpl = createHandlesListImplementation(file);
      const listed = await listImpl({});
      expect(listed['success']).toBe(true);
      expect(listed['configuredCount']).toBe(1);

      const openImpl = createHandlesOpenImplementation(file);
      const opened = await openImpl({ platform: 'instagram' });
      expect(opened['success']).toBe(true);
      expect(opened['url']).toBe('https://www.instagram.com/dhruv_dev/');

      upsertSocialHandle({ platform: 'telegram', handle: '@dhruv_tg', enabled: false }, file);
      const blocked = await openImpl({ platform: 'telegram' });
      expect(blocked['success']).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes natural English and Hindi handle commands via fast-path', () => {
    expect(matchFastPathProposal('open my instagram')?.toolId).toBe('handles.open');
    expect(matchFastPathProposal('mera telegram kholo')?.arguments).toEqual({ platform: 'telegram' });
    expect(matchFastPathProposal('open my whatsapp')?.arguments).toEqual({ platform: 'whatsapp' });
    expect(matchFastPathProposal('whatsapp kholo')?.arguments).toEqual({ platform: 'whatsapp' });
    expect(matchFastPathProposal('open my youtube')?.arguments).toEqual({ platform: 'youtube' });
    expect(matchFastPathProposal('list my handles')?.toolId).toBe('handles.list');
  });

  it('auto-categorizes marketing sites, builds UTM links, tracks clicks, and dispatches campaign copy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-handles-intel-'));
    try {
      const file = join(dir, 'handles.json');
      expect(autoCategorizeHandle('Meta Ads', 'https://adsmanager.facebook.com')).toBe('Ads');
      expect(autoCategorizeHandle('Semrush', 'https://www.semrush.com')).toBe('SEO');
      expect(autoCategorizeHandle('HubSpot', 'https://app.hubspot.com')).toBe('CRM');
      expect(autoCategorizeHandle('Google Analytics', 'https://analytics.google.com')).toBe('Analytics');

      const utm = buildUtmUrl('https://ultron.dev', {
        source: 'instagram',
        medium: 'social',
        campaign: 'launch'
      });
      expect(utm).toContain('utm_source=instagram');
      expect(utm).toContain('utm_medium=social');
      expect(utm).toContain('utm_campaign=launch');

      incrementHandleClick('instagram', file);
      incrementHandleClick('instagram', file);
      const analytics = getHandlesAnalytics(file);
      expect(analytics.totalClicks).toBe(2);

      const dispatches = dispatchCampaignBrief('New AI Update live now!', ['instagram', 'twitter'], file);
      expect(dispatches).toHaveLength(2);
      expect(dispatches[0]?.copy).toContain('New AI Update live now!');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes handle browser summarize and chained image-gen + Instagram upload', () => {
    const summarizeProp = matchFastPathProposal('Open instagram and summarize recent activity or key metrics');
    expect(summarizeProp?.toolId).toBe('browser.act');
    expect(summarizeProp?.arguments['url']).toContain('instagram.com');

    const chain = matchChainedFastPathProposals(
      'create an image of a sports car and upload it to instagram on the thrills page'
    );
    expect(chain).toHaveLength(2);
    expect(chain?.[0]?.toolId).toBe('media.generate_image');
    expect(chain?.[1]?.toolId).toBe('handles.open');
    expect(chain?.[1]?.arguments).toEqual({ platform: 'instagram' });
  });
});
