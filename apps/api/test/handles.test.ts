import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchFastPathProposal } from '../src/orchestrator/orchestrator.js';
import {
  createHandlesListImplementation,
  createHandlesOpenImplementation,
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
});
