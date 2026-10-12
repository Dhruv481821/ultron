import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { MemoryError } from '../src/memory/errors.js';
import { createMemoryManagementService } from '../src/memory/management.js';
import { createMemoryRepository } from '../src/memory/repository.js';
import type {
  MemoryManagementAccess,
  MemoryManagementService,
  MemoryRepository
} from '../src/memory/types.js';
import { MAX_EXPORT_ITEMS } from '../src/memory/validation.js';

/* Trusted memory management (ADR-028). Synthetic fixtures only. */

const SCOPE = { ownerId: 'owner-a', workspaceId: 'ws-1' };
const OTHER_OWNER = { ownerId: 'owner-b', workspaceId: 'ws-1' };
const OTHER_WORKSPACE = { ownerId: 'owner-a', workspaceId: 'ws-2' };
const ACCESS: MemoryManagementAccess = { sensitiveContent: 'allow' };
const MISSING_ID = '00000000-0000-4000-8000-00000000ffff';

const memory = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'fact',
  content,
  source: { kind: 'user', reference: null },
  confidence: 0.5,
  ...extra
});

const sensitive = (content: string, extra: Record<string, unknown> = {}) =>
  memory(content, { sensitivity: 'sensitive', sensitiveOptIn: true, ...extra });

function failure(work: () => unknown): { code: string; field: string | undefined } {
  try {
    work();
  } catch (error) {
    if (error instanceof MemoryError) {
      return { code: error.code, field: error.field };
    }

    throw error;
  }

  throw new Error('expected a MemoryError');
}

describe('memory management', () => {
  let connection: DatabaseConnection;
  let repository: MemoryRepository;
  let service: MemoryManagementService;
  const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') };
  const tick = (ms = 1000) => {
    clock.now += ms;
  };

  beforeEach(() => {
    connection = openDatabase(':memory:');
    clock.now = Date.parse('2026-01-01T00:00:00.000Z');
    repository = createMemoryRepository(connection.db, { now: () => clock.now });
    service = createMemoryManagementService(repository, { now: () => clock.now });
  });

  afterEach(() => {
    connection.close();
  });

  const texts = (scope = SCOPE, request: unknown = {}, access?: MemoryManagementAccess) =>
    service.list(scope, request, access).items.map((item) => item.content);

  describe('list', () => {
    it('lists current items, pinned first then most recently updated, deterministically', () => {
      repository.create(SCOPE, memory('first'));
      tick();
      repository.create(SCOPE, memory('second'));
      tick();
      repository.create(SCOPE, memory('pinned', { pinned: true }));

      expect(texts()).toEqual(['pinned', 'second', 'first']);
      expect(texts()).toEqual(texts());
    });

    it('excludes expired and superseded items by default and shows them on request', () => {
      const soon = new Date(clock.now + 1_000).toISOString();
      repository.create(SCOPE, memory('expiring', { expiresAt: soon }));
      const old = repository.create(SCOPE, memory('old version'));
      const current = repository.correct(SCOPE, old.id, memory('new version'));
      tick(2_000);

      expect(texts()).toEqual(['new version']);

      const all = service.list(SCOPE, { includeExpired: true, includeSuperseded: true }).items;
      const byContent = Object.fromEntries(all.map((item) => [item.content, item]));

      expect(all).toHaveLength(3);
      expect(byContent['expiring']?.status).toBe('expired');
      expect(byContent['old version']).toMatchObject({
        status: 'superseded',
        supersededById: current.id
      });
      expect(byContent['new version']).toMatchObject({
        status: 'active',
        supersedesId: old.id,
        supersededById: null
      });
    });

    it('bounds limit and offset and rejects unbounded or unknown requests', () => {
      for (let n = 0; n < 5; n += 1) {
        repository.create(SCOPE, memory(`entry ${n}`));
        tick();
      }

      expect(service.list(SCOPE, { limit: 2 }).items).toHaveLength(2);
      expect(service.list(SCOPE, { limit: 2, offset: 4 }).items).toHaveLength(1);

      for (const request of [
        { limit: 0 },
        { limit: 201 },
        { limit: Infinity },
        { offset: -1 },
        { offset: 10_001 },
        { orderBy: 'content' },
        { where: '1=1' },
        { ownerId: 'owner-b' },
        { scope: OTHER_OWNER },
        { sensitiveContent: 'allow' },
        { includeSensitive: true },
        'all'
      ]) {
        expect(failure(() => service.list(SCOPE, request)).code).toBe('invalid_input');
      }
    });

    it('is isolated by owner and workspace', () => {
      repository.create(SCOPE, memory('mine'));
      repository.create(OTHER_OWNER, memory('other owner'));
      repository.create(OTHER_WORKSPACE, memory('other workspace'));

      expect(texts(SCOPE)).toEqual(['mine']);
      expect(texts(OTHER_OWNER)).toEqual(['other owner']);
      expect(texts(OTHER_WORKSPACE)).toEqual(['other workspace']);
    });

    it('requires a valid scope', () => {
      for (const scope of [undefined, null, {}, { ownerId: 'owner-a' }, 'owner-a']) {
        expect(failure(() => service.list(scope as never)).code).toBe('invalid_input');
      }
    });

    it('filters by type, pinned and text', () => {
      repository.create(SCOPE, memory('alpha fact'));
      repository.create(SCOPE, memory('alpha note', { type: 'note' }));
      repository.create(SCOPE, memory('beta pinned', { pinned: true }));

      expect(texts(SCOPE, { type: 'note' })).toEqual(['alpha note']);
      expect(texts(SCOPE, { pinned: true })).toEqual(['beta pinned']);
      expect(texts(SCOPE, { text: 'ALPHA' })).toHaveLength(2);
    });

    it('fails closed on a tampered row', () => {
      repository.create(SCOPE, memory('tamper me'));
      connection.db.exec('PRAGMA ignore_check_constraints = ON');
      connection.db.exec('UPDATE memory_items SET confidence = 9');

      expect(failure(() => service.list(SCOPE)).code).toBe('integrity_error');
    });
  });

  describe('get', () => {
    it('returns an item, or undefined for a missing id and for another scope', () => {
      const item = repository.create(SCOPE, memory('inspect me'));

      expect(service.get(SCOPE, { id: item.id })).toMatchObject({
        id: item.id,
        content: 'inspect me',
        status: 'active',
        contentRedacted: false
      });
      expect(service.get(SCOPE, { id: MISSING_ID })).toBeUndefined();
      expect(service.get(OTHER_OWNER, { id: item.id })).toBeUndefined();
      expect(service.get(OTHER_WORKSPACE, { id: item.id })).toBeUndefined();
    });

    it('returns expired and superseded items with an explicit status', () => {
      const soon = new Date(clock.now + 1_000).toISOString();
      const expiring = repository.create(SCOPE, memory('expiring', { expiresAt: soon }));
      const old = repository.create(SCOPE, memory('old'));
      const current = repository.correct(SCOPE, old.id, memory('new'));
      tick(2_000);

      expect(service.get(SCOPE, { id: expiring.id })?.status).toBe('expired');
      expect(service.get(SCOPE, { id: old.id })).toMatchObject({
        status: 'superseded',
        supersededById: current.id
      });
    });

    it('rejects invalid ids and unknown request keys', () => {
      for (const request of [
        undefined,
        null,
        {},
        { id: 'not-a-uuid' },
        { id: 42 },
        { id: MISSING_ID, ownerId: 'owner-b' },
        { id: MISSING_ID, sensitiveContent: 'allow' },
        MISSING_ID
      ]) {
        expect(failure(() => service.get(SCOPE, request)).code).toBe('invalid_input');
      }
    });

    it('fails closed on a tampered row', () => {
      const item = repository.create(SCOPE, memory('tamper me'));
      connection.db.exec('PRAGMA ignore_check_constraints = ON');
      connection.db.exec('UPDATE memory_items SET confidence = 9');

      expect(failure(() => service.get(SCOPE, { id: item.id })).code).toBe('integrity_error');
    });
  });

  describe('sensitive memory', () => {
    it('shows sensitive items as redacted stubs without the access capability', () => {
      const item = repository.create(SCOPE, sensitive('synthetic secret detail'));

      const stub = service.get(SCOPE, { id: item.id });

      expect(stub).toMatchObject({
        id: item.id,
        content: null,
        contentRedacted: true,
        sensitivity: 'sensitive',
        status: 'active'
      });
      expect(JSON.stringify(service.list(SCOPE))).not.toContain('synthetic secret detail');
      expect(JSON.stringify(service.export(SCOPE))).not.toContain('synthetic secret detail');
    });

    it('releases content only through the separate access argument', () => {
      const item = repository.create(SCOPE, sensitive('synthetic secret detail'));

      expect(service.get(SCOPE, { id: item.id }, ACCESS)?.content).toBe('synthetic secret detail');
      expect(texts(SCOPE, {}, ACCESS)).toEqual(['synthetic secret detail']);
    });

    it('cannot be unlocked through the request, or by a malformed access value', () => {
      const item = repository.create(SCOPE, sensitive('synthetic secret detail'));

      for (const request of [
        { id: item.id, sensitiveContent: 'allow' },
        { id: item.id, includeSensitive: true },
        { id: item.id, access: ACCESS }
      ]) {
        expect(failure(() => service.get(SCOPE, request)).code).toBe('invalid_input');
      }

      for (const access of [
        true,
        'allow',
        1,
        {},
        { sensitiveContent: true },
        { sensitiveContent: 'deny' },
        { sensitiveContent: 'allow', extra: 1 }
      ]) {
        expect(failure(() => service.get(SCOPE, { id: item.id }, access as never)).code).toBe(
          'invalid_input'
        );
      }
    });

    it('does not let the text filter reveal sensitive content without access', () => {
      repository.create(SCOPE, sensitive('synthetic diagnosis text'));
      repository.create(SCOPE, memory('ordinary diagnosis note'));

      expect(texts(SCOPE, { text: 'diagnosis' })).toEqual(['ordinary diagnosis note']);
      expect(texts(SCOPE, { text: 'synthetic' })).toEqual([]);
      expect(texts(SCOPE, { text: 'synthetic' }, ACCESS)).toEqual(['synthetic diagnosis text']);
    });
  });

  describe('correct', () => {
    it('creates a new item that supersedes the original and leaves it unchanged', () => {
      const original = repository.create(SCOPE, memory('launch in March'));
      tick();

      const created = service.correct(SCOPE, {
        id: original.id,
        correction: memory('launch in April')
      });

      expect(created).toMatchObject({
        content: 'launch in April',
        supersedesId: original.id,
        supersededById: null,
        status: 'active'
      });
      expect(created.id).not.toBe(original.id);
      expect(repository.get(SCOPE, original.id)).toEqual(original);
      expect(service.get(SCOPE, { id: original.id })).toMatchObject({
        status: 'superseded',
        supersededById: created.id
      });
      expect(texts()).toEqual(['launch in April']);
    });

    it('stays inside the supplied scope', () => {
      const original = repository.create(SCOPE, memory('mine'));
      const request = { id: original.id, correction: memory('hijack') };

      expect(failure(() => service.correct(OTHER_OWNER, request)).code).toBe('not_found');
      expect(failure(() => service.correct(OTHER_WORKSPACE, request)).code).toBe('not_found');

      const created = service.correct(SCOPE, { id: original.id, correction: memory('fixed') });
      expect(repository.get(SCOPE, created.id)).toMatchObject({
        ownerId: 'owner-a',
        workspaceId: 'ws-1'
      });
      expect(repository.list(OTHER_OWNER)).toEqual([]);
    });

    it('cannot smuggle scope or other keys into the request or the correction', () => {
      const original = repository.create(SCOPE, memory('mine'));

      for (const request of [
        { id: original.id, correction: memory('x'), ownerId: 'owner-b' },
        { id: original.id, correction: { ...memory('x'), ownerId: 'owner-b' } },
        { id: original.id, correction: { ...memory('x'), workspaceId: 'ws-2' } },
        { id: original.id },
        { id: original.id, correction: 'text' }
      ]) {
        expect(failure(() => service.correct(SCOPE, request)).code).toBe('invalid_input');
      }
    });

    it('inherits sensitivity and enforces the sensitive opt-in', () => {
      const original = repository.create(SCOPE, sensitive('sensitive original'));

      expect(
        failure(() => service.correct(SCOPE, { id: original.id, correction: memory('no opt in') }))
          .code
      ).toBe('sensitive_opt_in_required');
      expect(repository.list(SCOPE)).toHaveLength(1);

      const created = service.correct(SCOPE, {
        id: original.id,
        correction: memory('sensitive correction', { sensitiveOptIn: true })
      });

      // The result follows the same redaction rule as every other read.
      expect(created).toMatchObject({
        sensitivity: 'sensitive',
        content: null,
        contentRedacted: true
      });
      expect(service.get(SCOPE, { id: created.id }, ACCESS)?.content).toBe('sensitive correction');
    });

    it('only corrects the latest version', () => {
      const original = repository.create(SCOPE, memory('v1'));
      service.correct(SCOPE, { id: original.id, correction: memory('v2') });

      expect(
        failure(() => service.correct(SCOPE, { id: original.id, correction: memory('v3') })).code
      ).toBe('already_superseded');
    });
  });

  describe('forget', () => {
    it('deletes the item and its correction chain, and is idempotent', () => {
      const original = repository.create(SCOPE, memory('v1'));
      const current = repository.correct(SCOPE, original.id, memory('v2'));
      repository.create(SCOPE, memory('unrelated'));

      expect(service.forget(SCOPE, { id: current.id })).toEqual({ deleted: 2 });
      expect(service.forget(SCOPE, { id: current.id })).toEqual({ deleted: 0 });
      expect(texts()).toEqual(['unrelated']);
      expect(service.get(SCOPE, { id: original.id })).toBeUndefined();
    });

    it("cannot forget another scope's memory and does not reveal it", () => {
      const item = repository.create(SCOPE, memory('keep me'));

      expect(service.forget(OTHER_OWNER, { id: item.id })).toEqual({ deleted: 0 });
      expect(service.forget(OTHER_WORKSPACE, { id: item.id })).toEqual({ deleted: 0 });
      expect(service.forget(SCOPE, { id: MISSING_ID })).toEqual({ deleted: 0 });
      expect(repository.get(SCOPE, item.id)).toEqual(item);
    });

    it('forgets sensitive items without the access capability', () => {
      const item = repository.create(SCOPE, sensitive('sensitive'));

      expect(service.forget(SCOPE, { id: item.id })).toEqual({ deleted: 1 });
    });

    it('rejects invalid ids and extra keys', () => {
      for (const request of [undefined, {}, { id: 'x' }, { id: MISSING_ID, cascade: true }]) {
        expect(failure(() => service.forget(SCOPE, request)).code).toBe('invalid_input');
      }
    });
  });

  describe('export', () => {
    it('is a complete, versioned snapshot of active, expired and superseded history', () => {
      const soon = new Date(clock.now + 1_000).toISOString();
      repository.create(SCOPE, memory('expiring', { expiresAt: soon }));
      tick();
      const old = repository.create(SCOPE, memory('old'));
      tick();
      repository.correct(SCOPE, old.id, memory('new'));
      tick();
      repository.create(SCOPE, sensitive('hidden'));
      tick(5_000);

      const result = service.export(SCOPE);

      expect(result).toMatchObject({
        format: 'ultron.memory.export',
        version: 1,
        exportedAt: new Date(clock.now).toISOString(),
        scope: SCOPE,
        sensitiveContent: 'redacted',
        counts: { total: 4, active: 2, expired: 1, superseded: 1, sensitive: 1 }
      });
      expect(result.items.map((item) => item.content)).toEqual(['expiring', 'old', 'new', null]);
    });

    it('is byte-identical for identical data and clock, ordered by createdAt then id', () => {
      const ids = [
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000001'
      ];
      const ordered = createMemoryRepository(connection.db, {
        now: () => clock.now,
        generateId: () => ids.shift() ?? MISSING_ID
      });
      const exporter = createMemoryManagementService(ordered, { now: () => clock.now });

      ordered.create(SCOPE, memory('a'));
      ordered.create(SCOPE, memory('b'));
      ordered.create(SCOPE, memory('c'));

      const first = JSON.stringify(exporter.export(SCOPE));

      expect(JSON.stringify(exporter.export(SCOPE))).toBe(first);
      // Same createdAt for all three: ids decide, ascending.
      expect(exporter.export(SCOPE).items.map((item) => item.content)).toEqual(['c', 'b', 'a']);
    });

    it('never includes another owner or workspace', () => {
      repository.create(SCOPE, memory('mine'));
      repository.create(OTHER_OWNER, memory('other owner'));
      repository.create(OTHER_WORKSPACE, memory('other workspace'));

      const result = service.export(SCOPE);

      expect(result.items.map((item) => item.content)).toEqual(['mine']);
      expect(JSON.stringify(result)).not.toMatch(/other owner|other workspace|owner-b|ws-2/);
    });

    it('includes sensitive content only with the access capability', () => {
      repository.create(SCOPE, sensitive('synthetic secret detail'));

      const redacted = service.export(SCOPE);
      const full = service.export(SCOPE, {}, ACCESS);

      expect(redacted.sensitiveContent).toBe('redacted');
      expect(redacted.items[0]).toMatchObject({ content: null, contentRedacted: true });
      expect(full.sensitiveContent).toBe('included');
      expect(full.items[0]).toMatchObject({
        content: 'synthetic secret detail',
        contentRedacted: false
      });
    });

    it('takes no parameters and no access through the request', () => {
      for (const request of [
        { includeHistory: true },
        { sensitiveContent: 'allow' },
        { ownerId: 'x' },
        'all'
      ]) {
        expect(failure(() => service.export(SCOPE, request)).code).toBe('invalid_input');
      }

      expect(service.export(SCOPE, undefined).items).toEqual([]);
      expect(service.export(SCOPE, {}).items).toEqual([]);
    });

    it('fails with limit_exceeded instead of truncating', () => {
      for (let n = 0; n < 3; n += 1) {
        repository.create(SCOPE, memory(`entry ${n}`));
      }

      expect(repository.snapshot(SCOPE, 3)).toHaveLength(3);
      expect(failure(() => repository.snapshot(SCOPE, 2)).code).toBe('limit_exceeded');
      expect(failure(() => repository.snapshot(SCOPE, 0)).code).toBe('invalid_input');
      expect(MAX_EXPORT_ITEMS).toBe(5_000);
    });

    it('fails closed on a tampered row', () => {
      repository.create(SCOPE, memory('tamper me'));
      connection.db.exec('PRAGMA ignore_check_constraints = ON');
      connection.db.exec('UPDATE memory_items SET confidence = 9');

      expect(failure(() => service.export(SCOPE)).code).toBe('integrity_error');
    });
  });

  describe('output shape', () => {
    it('exposes no fingerprint, scope keys or storage fields on items or in exports', () => {
      repository.create(SCOPE, memory('shape check'));

      const item = service.list(SCOPE).items[0];

      expect(Object.keys(item ?? {}).sort()).toEqual([
        'accessScope',
        'confidence',
        'content',
        'contentRedacted',
        'createdAt',
        'expiresAt',
        'id',
        'pinned',
        'sensitivity',
        'source',
        'status',
        'supersededById',
        'supersedesId',
        'type',
        'updatedAt'
      ]);
      expect(JSON.stringify(service.export(SCOPE))).not.toMatch(
        /fingerprint|content_fingerprint|owner_id|workspace_id|rowid|superseded_by_id/i
      );
    });
  });

  describe('trust boundary', () => {
    it('is not imported or referenced by any code outside the memory module', () => {
      const root = fileURLToPath(new URL('../src', import.meta.url));
      const offenders: string[] = [];
      const visit = (directory: string): void => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);

          if (entry.isDirectory()) {
            if (entry.name !== 'memory') {
              visit(path);
            }
          } else if (
            /\.tsx?$/.test(entry.name) &&
            /createMemoryManagementService|MemoryManagementService|memory\/management/.test(
              readFileSync(path, 'utf8')
            )
          ) {
            offenders.push(relative(root, path).split(sep).join('/'));
          }
        }
      };

      visit(root);

      // Not the orchestrator, tools, runner, approval flow, routes or app composition.
      expect(offenders).toEqual([]);
    });
  });
});
