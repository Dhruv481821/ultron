import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { MemoryError } from '../src/memory/errors.js';
import { createMemoryRepository } from '../src/memory/repository.js';
import { createMemoryRetrievalService } from '../src/memory/retrieval.js';
import type { MemoryRepository, MemoryRetrievalService } from '../src/memory/types.js';

/* Deterministic memory retrieval (ADR-026). Synthetic fixtures only. */

const SCOPE = { ownerId: 'owner-a', workspaceId: 'ws-1' };
const OTHER_OWNER = { ownerId: 'owner-b', workspaceId: 'ws-1' };
const OTHER_WORKSPACE = { ownerId: 'owner-a', workspaceId: 'ws-2' };

const memory = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'fact',
  content,
  source: { kind: 'user', reference: null },
  confidence: 0.5,
  ...extra
});

function failure(work: () => unknown): {
  code: string;
  field: string | undefined;
  message: string;
} {
  try {
    work();
  } catch (error) {
    if (error instanceof MemoryError) {
      return { code: error.code, field: error.field, message: error.message };
    }

    throw error;
  }

  throw new Error('expected a MemoryError');
}

describe('memory retrieval', () => {
  let connection: DatabaseConnection;
  let repository: MemoryRepository;
  let retrieval: MemoryRetrievalService;
  const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') };

  beforeEach(() => {
    connection = openDatabase(':memory:');
    clock.now = Date.parse('2026-01-01T00:00:00.000Z');
    repository = createMemoryRepository(connection.db, { now: () => clock.now });
    retrieval = createMemoryRetrievalService(repository);
  });

  afterEach(() => {
    connection.close();
    vi.restoreAllMocks();
  });

  const tick = (ms = 1000) => {
    clock.now += ms;
  };
  const contents = (query: string, request: Record<string, unknown> = {}, scope = SCOPE) =>
    retrieval.retrieve(scope, { query, ...request }).items.map((hit) => hit.content);

  describe('scope', () => {
    it('only returns items for the caller owner and workspace', () => {
      repository.create(SCOPE, memory('Project Alpha budget.'));
      repository.create(OTHER_OWNER, memory('Project Alpha budget, other owner.'));
      repository.create(OTHER_WORKSPACE, memory('Project Alpha budget, other workspace.'));

      expect(contents('alpha')).toEqual(['Project Alpha budget.']);
      expect(contents('alpha', {}, OTHER_OWNER)).toEqual(['Project Alpha budget, other owner.']);
      expect(contents('alpha', {}, OTHER_WORKSPACE)).toEqual([
        'Project Alpha budget, other workspace.'
      ]);
    });

    it('treats another scope as empty, never as an error that reveals it', () => {
      repository.create(OTHER_OWNER, memory('Only owner b has this.'));

      expect(retrieval.retrieve(SCOPE, { query: 'owner b' })).toEqual({
        items: [],
        truncated: false
      });
    });

    it('fails closed on a missing or malformed scope and on scope keys in the request', () => {
      repository.create(SCOPE, memory('Alpha.'));

      for (const scope of [
        undefined,
        null,
        {},
        { ownerId: 'owner-a' },
        { ownerId: '', workspaceId: 'ws-1' }
      ]) {
        expect(failure(() => retrieval.retrieve(scope as never, { query: 'alpha' })).code).toBe(
          'invalid_input'
        );
      }

      for (const key of [
        'ownerId',
        'workspaceId',
        'scope',
        'includeExpired',
        'includeSuperseded'
      ]) {
        expect(failure(() => retrieval.retrieve(SCOPE, { query: 'alpha', [key]: 'x' })).field).toBe(
          key
        );
      }
    });

    it('repository.search validates its own criteria and scope', () => {
      expect(failure(() => repository.search(SCOPE, { phrase: '' })).code).toBe('invalid_input');
      expect(
        failure(() =>
          repository.search({ ownerId: 'x' } as never, {
            phrase: 'a',
            terms: ['a'],
            types: null,
            includeSensitive: false,
            pinnedOnly: false,
            limit: 5
          })
        ).code
      ).toBe('invalid_input');
    });
  });

  describe('query handling', () => {
    it('rejects an empty, whitespace-only, missing or non-string query', () => {
      for (const query of ['', '   ', '\t\n  ', undefined, null, 42, ['alpha'], {}]) {
        const error = failure(() => retrieval.retrieve(SCOPE, { query }));

        expect(error.code).toBe('invalid_input');
        expect(error.field).toBe('query');
      }

      expect(failure(() => retrieval.retrieve(SCOPE, undefined)).field).toBe('request');
      expect(failure(() => retrieval.retrieve(SCOPE, 'alpha')).field).toBe('request');
    });

    it('finds items by case-insensitive substring and requires every term', () => {
      repository.create(SCOPE, memory('Alpha launch is in March.'));
      repository.create(SCOPE, memory('Beta launch is in June.'));

      expect(contents('LAUNCH')).toHaveLength(2);
      expect(contents('alpha march')).toEqual(['Alpha launch is in March.']);
      expect(contents('march alpha')).toEqual(['Alpha launch is in March.']);
      expect(contents('alpha june')).toEqual([]);
      expect(contents('  alpha \n\t march  ')).toEqual(['Alpha launch is in March.']);
    });

    it('classifies how each result matched', () => {
      repository.create(SCOPE, memory('alpha beta'));
      repository.create(SCOPE, memory('the alpha beta plan'));
      repository.create(SCOPE, memory('beta then alpha'));

      const hits = retrieval.retrieve(SCOPE, { query: 'Alpha Beta' }).items;

      expect(hits.map((hit) => [hit.content, hit.matchStrength])).toEqual([
        ['alpha beta', 'exact'],
        ['the alpha beta plan', 'phrase'],
        ['beta then alpha', 'terms']
      ]);
    });

    it('folds ASCII case only; other characters match exactly', () => {
      repository.create(SCOPE, memory('Visit the café.'));

      expect(contents('CAFé')).toEqual(['Visit the café.']);
      expect(contents('café')).toEqual(['Visit the café.']);
      expect(contents('CAFÉ')).toEqual([]);
    });

    it('matches Unicode text, normalising the query to NFC', () => {
      repository.create(SCOPE, memory('東京 office opens 🎉.'));
      repository.create(SCOPE, memory('Visit the café.'));

      expect(contents('東京')).toEqual(['東京 office opens 🎉.']);
      expect(contents('🎉')).toEqual(['東京 office opens 🎉.']);
      // 'e' + combining acute (decomposed) is normalised to the composed 'é'.
      expect(contents('café')).toEqual(['Visit the café.']);
    });

    it('treats SQL wildcard characters as literal text', () => {
      repository.create(SCOPE, memory('Budget is 100% done.'));
      repository.create(SCOPE, memory('Budget is 1000 done.'));
      repository.create(SCOPE, memory('Snake_case name.'));
      repository.create(SCOPE, memory('Snake case name.'));

      expect(contents('100%')).toEqual(['Budget is 100% done.']);
      expect(contents('%')).toEqual(['Budget is 100% done.']);
      expect(contents('_')).toEqual(['Snake_case name.']);
      expect(contents('e_c')).toEqual(['Snake_case name.']);
      expect(contents('1_00')).toEqual([]);
      expect(contents('\\')).toEqual([]);
    });

    it('treats quotes and SQL metacharacters as data (parameterised)', () => {
      repository.create(SCOPE, memory("It's the owner's note."));
      repository.create(SCOPE, memory('Another note.'));

      expect(contents("owner's")).toEqual(["It's the owner's note."]);

      for (const query of [
        "'; DROP TABLE memory_items; --",
        '" OR 1=1 --',
        "' OR '1'='1",
        'x%" UNION SELECT * FROM audit_events --',
        ' ; DELETE FROM memory_items'
      ]) {
        expect(contents(query)).toEqual([]);
      }

      expect(repository.list(SCOPE)).toHaveLength(2);
    });

    it('rejects control characters in the query', () => {
      for (const query of ['alpha\u0000', 'alpha\u0007beta', 'alpha\u007f']) {
        expect(failure(() => retrieval.retrieve(SCOPE, { query })).field).toBe('query');
      }
    });

    it('bounds the query length and the number of distinct terms', () => {
      repository.create(SCOPE, memory('a'.repeat(300)));

      expect(contents('a'.repeat(256))).toHaveLength(1);
      expect(failure(() => retrieval.retrieve(SCOPE, { query: 'a'.repeat(257) })).field).toBe(
        'query'
      );
      // Oversized input is refused even when it is mostly whitespace.
      expect(failure(() => retrieval.retrieve(SCOPE, { query: `${' '.repeat(300)}a` })).field).toBe(
        'query'
      );

      expect(contents('a a a a a a a a a a')).toHaveLength(1);
      expect(contents('a b c d e f g h')).toEqual([]);
      expect(failure(() => retrieval.retrieve(SCOPE, { query: 'a b c d e f g h i' })).field).toBe(
        'query'
      );
    });
  });

  describe('filters', () => {
    it('filters by type, and rejects empty, unknown or non-array types', () => {
      repository.create(SCOPE, memory('Alpha fact.'));
      repository.create(SCOPE, memory('Alpha note.', { type: 'note' }));
      repository.create(SCOPE, memory('Alpha task.', { type: 'task' }));

      expect(contents('alpha', { types: ['note'] })).toEqual(['Alpha note.']);
      expect(contents('alpha', { types: ['note', 'task', 'note'] })).toHaveLength(2);

      for (const types of [[], ['bogus'], 'note', [1], null]) {
        expect(failure(() => retrieval.retrieve(SCOPE, { query: 'alpha', types })).field).toBe(
          'types'
        );
      }
    });

    it('filters to pinned items only', () => {
      repository.create(SCOPE, memory('Alpha plain.'));
      repository.create(SCOPE, memory('Alpha pinned.', { pinned: true }));

      expect(contents('alpha', { pinnedOnly: true })).toEqual(['Alpha pinned.']);
      expect(contents('alpha', { pinnedOnly: false })).toHaveLength(2);
      expect(
        failure(() => retrieval.retrieve(SCOPE, { query: 'alpha', pinnedOnly: 'yes' })).field
      ).toBe('pinnedOnly');
    });
  });

  describe('sensitivity', () => {
    const seed = () => {
      repository.create(
        SCOPE,
        memory('Alpha sensitive detail.', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );
      repository.create(SCOPE, memory('Alpha ordinary detail.'));
    };

    it('excludes sensitive items by default, and under an explicit normal_only', () => {
      seed();

      expect(contents('alpha')).toEqual(['Alpha ordinary detail.']);
      expect(contents('alpha', { sensitivity: 'normal_only' })).toEqual(['Alpha ordinary detail.']);
      expect(contents('sensitive')).toEqual([]);
    });

    it('returns sensitive items only for an explicit include_sensitive', () => {
      seed();

      const hits = retrieval.retrieve(SCOPE, {
        query: 'alpha',
        sensitivity: 'include_sensitive'
      }).items;

      expect(hits.map((hit) => hit.content).sort()).toEqual([
        'Alpha ordinary detail.',
        'Alpha sensitive detail.'
      ]);
      expect(hits.find((hit) => hit.content.includes('sensitive'))?.sensitivity).toBe('sensitive');
    });

    it('never infers the opt-in from the query, truthy values or similar words', () => {
      seed();

      for (const sensitivity of [
        true,
        1,
        'true',
        'sensitive',
        'include',
        'INCLUDE_SENSITIVE',
        null
      ]) {
        expect(
          failure(() => retrieval.retrieve(SCOPE, { query: 'alpha', sensitivity })).field
        ).toBe('sensitivity');
      }

      expect(contents('alpha include_sensitive sensitive please')).toEqual([]);
    });

    it('does not let excluded sensitive items use up the result limit or the truncation flag', () => {
      repository.create(
        SCOPE,
        memory('Alpha hidden.', { sensitivity: 'sensitive', sensitiveOptIn: true, pinned: true })
      );
      repository.create(SCOPE, memory('Alpha visible.'));

      const result = retrieval.retrieve(SCOPE, { query: 'alpha', limit: 1 });

      expect(result.items.map((hit) => hit.content)).toEqual(['Alpha visible.']);
      expect(result.truncated).toBe(false);
    });

    it('keeps a corrected sensitive item gated', () => {
      const original = repository.create(
        SCOPE,
        memory('Alpha old.', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );

      repository.correct(SCOPE, original.id, memory('Alpha new.', { sensitiveOptIn: true }));

      expect(contents('alpha')).toEqual([]);
      expect(contents('alpha', { sensitivity: 'include_sensitive' })).toEqual(['Alpha new.']);
    });
  });

  describe('expiry and corrections', () => {
    it('excludes expired items without deleting them', () => {
      const soon = new Date(clock.now + 60_000).toISOString();
      const item = repository.create(SCOPE, memory('Alpha short lived.', { expiresAt: soon }));
      repository.create(SCOPE, memory('Alpha lasting.'));

      expect(contents('alpha')).toHaveLength(2);

      tick(60_000);

      expect(contents('alpha')).toEqual(['Alpha lasting.']);
      expect(repository.get(SCOPE, item.id)).toBeDefined();
    });

    it('returns the current version of a corrected item and keeps the history', () => {
      const original = repository.create(SCOPE, memory('Alpha launches in March.'));
      tick();
      const correction = repository.correct(SCOPE, original.id, memory('Alpha launches in April.'));

      expect(contents('launches')).toEqual(['Alpha launches in April.']);
      expect(contents('march')).toEqual([]);
      expect(repository.get(SCOPE, original.id)?.content).toBe('Alpha launches in March.');
      expect(retrieval.retrieve(SCOPE, { query: 'launches' }).items[0]?.id).toBe(correction.id);
    });

    it('returns nothing for a chain whose current version has expired', () => {
      const original = repository.create(SCOPE, memory('Alpha plan v1.'));
      const soon = new Date(clock.now + 60_000).toISOString();
      repository.correct(SCOPE, original.id, memory('Alpha plan v2.', { expiresAt: soon }));
      tick(60_000);

      expect(contents('alpha plan')).toEqual([]);
    });

    it('does not return forgotten items', () => {
      const item = repository.create(SCOPE, memory('Alpha forgotten.'));
      repository.forget(SCOPE, item.id);

      expect(contents('alpha')).toEqual([]);
    });
  });

  describe('ordering', () => {
    it('ranks pinned first, then match strength, confidence, then recency', () => {
      repository.create(SCOPE, memory('x plan alpha beta', { confidence: 0.9 }));
      tick();
      repository.create(SCOPE, memory('beta plan alpha', { pinned: true, confidence: 0.1 }));
      tick();
      repository.create(SCOPE, memory('alpha beta', { confidence: 0.1 }));

      expect(contents('alpha beta')).toEqual([
        // pinned beats everything, even with the weakest match and confidence
        'beta plan alpha',
        // exact beats phrase despite lower confidence
        'alpha beta',
        'x plan alpha beta'
      ]);
    });

    it('breaks ties on confidence, then on the most recent update', () => {
      repository.create(SCOPE, memory('alpha low', { confidence: 0.2 }));
      tick();
      repository.create(SCOPE, memory('alpha high', { confidence: 0.9 }));
      tick();
      const older = repository.create(SCOPE, memory('alpha mid older', { confidence: 0.5 }));
      tick();
      repository.create(SCOPE, memory('alpha mid newer', { confidence: 0.5 }));

      expect(contents('alpha')).toEqual([
        'alpha high',
        'alpha mid newer',
        'alpha mid older',
        'alpha low'
      ]);

      tick();
      repository.update(SCOPE, older.id, { pinned: false });

      // an update refreshes recency, so the touched item now leads its tie
      expect(contents('alpha').slice(1, 3)).toEqual(['alpha mid older', 'alpha mid newer']);
    });

    it('orders fully equal items by id, independent of insertion order', () => {
      const ids = ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001'];
      const sequential = createMemoryRepository(connection.db, {
        now: () => clock.now,
        generateId: () => ids.shift() ?? '00000000-0000-4000-8000-000000000003'
      });
      const service = createMemoryRetrievalService(sequential);

      sequential.create(SCOPE, memory('alpha first inserted'));
      sequential.create(SCOPE, memory('alpha second inserted'));

      const run = () => service.retrieve(SCOPE, { query: 'alpha' }).items.map((hit) => hit.id);

      expect(run()).toEqual([
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002'
      ]);
      expect(run()).toEqual(run());
    });
  });

  describe('limits and results', () => {
    it('applies the default limit, honours an explicit one and reports truncation', () => {
      for (let index = 0; index < 12; index += 1) {
        repository.create(SCOPE, memory(`Alpha entry ${String(index).padStart(2, '0')}.`));
        tick();
      }

      const defaulted = retrieval.retrieve(SCOPE, { query: 'alpha' });
      const three = retrieval.retrieve(SCOPE, { query: 'alpha', limit: 3 });
      const all = retrieval.retrieve(SCOPE, { query: 'alpha', limit: 12 });

      expect(defaulted.items).toHaveLength(10);
      expect(defaulted.truncated).toBe(true);
      expect(three.items).toHaveLength(3);
      expect(three.truncated).toBe(true);
      expect(all.items).toHaveLength(12);
      expect(all.truncated).toBe(false);
    });

    it('rejects, rather than clamps, an out-of-range or non-integer limit', () => {
      for (const limit of [0, -1, 51, 1000, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5', null]) {
        expect(failure(() => retrieval.retrieve(SCOPE, { query: 'alpha', limit })).field).toBe(
          'limit'
        );
      }

      expect(retrieval.retrieve(SCOPE, { query: 'alpha', limit: 50 }).items).toEqual([]);
    });

    it('caps results at the maximum even with many matches', () => {
      for (let index = 0; index < 60; index += 1) {
        repository.create(SCOPE, memory(`Alpha bulk ${index}.`));
      }

      const result = retrieval.retrieve(SCOPE, { query: 'alpha', limit: 50 });

      expect(result.items).toHaveLength(50);
      expect(result.truncated).toBe(true);
    });

    it('returns an empty, non-truncated result when nothing matches', () => {
      repository.create(SCOPE, memory('Alpha.'));

      expect(retrieval.retrieve(SCOPE, { query: 'zzz-nothing' })).toEqual({
        items: [],
        truncated: false
      });
      expect(
        retrieval.retrieve({ ownerId: 'nobody', workspaceId: 'nowhere' }, { query: 'alpha' })
      ).toEqual({ items: [], truncated: false });
    });

    it('returns only the documented fields and no internals', () => {
      repository.create(SCOPE, memory('Alpha shape.', { expiresAt: '2030-01-01T00:00:00.000Z' }));

      const result = retrieval.retrieve(SCOPE, { query: 'alpha' });
      const hit = result.items[0];

      expect(Object.keys(hit ?? {}).sort()).toEqual([
        'accessScope',
        'confidence',
        'content',
        'createdAt',
        'expiresAt',
        'id',
        'matchStrength',
        'pinned',
        'sensitivity',
        'source',
        'type',
        'updatedAt'
      ]);
      expect(JSON.stringify(result)).not.toMatch(/fingerprint|owner-a|ws-1|supersedes/i);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(hit)).toBe(true);
    });

    it('does not mutate stored data', () => {
      const item = repository.create(SCOPE, memory('Alpha stable.'));

      retrieval.retrieve(SCOPE, { query: 'alpha' });

      expect(repository.get(SCOPE, item.id)).toEqual(item);
    });
  });

  describe('safe failure', () => {
    it('keeps queries and memory content out of errors and logs', () => {
      const secret = 'synthetic-canary-9f3a';
      repository.create(
        SCOPE,
        memory(`Alpha ${secret}.`, { sensitivity: 'sensitive', sensitiveOptIn: true })
      );
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined)
      );
      const errors = [
        failure(() => retrieval.retrieve(SCOPE, { query: `${secret} ${'x '.repeat(300)}` })),
        failure(() => retrieval.retrieve(SCOPE, { query: secret, limit: 999 })),
        failure(() => retrieval.retrieve(SCOPE, { query: secret, sensitivity: secret }))
      ];

      retrieval.retrieve(SCOPE, { query: secret });
      retrieval.retrieve(SCOPE, { query: secret, sensitivity: 'include_sensitive' });

      for (const error of errors) {
        expect(error.message).not.toContain(secret);
        expect(error.message).not.toContain('Alpha');
      }

      expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain(secret);
    });

    it('maps a storage failure to a fixed error', () => {
      repository.create(SCOPE, memory('Alpha.'));
      connection.db.exec('ALTER TABLE memory_items RENAME TO memory_items_gone');

      const error = failure(() => retrieval.retrieve(SCOPE, { query: 'alpha' }));

      expect(error.code).toBe('storage_error');
      expect(error.message).not.toMatch(/memory_items|SELECT/i);
    });

    it('refuses a tampered row instead of returning it', () => {
      repository.create(SCOPE, memory('Alpha.'));
      connection.db.exec('PRAGMA ignore_check_constraints = ON');
      connection.db.exec("UPDATE memory_items SET confidence = 7 WHERE content = 'Alpha.'");

      expect(failure(() => retrieval.retrieve(SCOPE, { query: 'alpha' })).code).toBe(
        'integrity_error'
      );
    });
  });

  describe('boundary', () => {
    it('is imported only by the composition root, nowhere else outside the memory module', () => {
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
            /from '[^']*\/memory\//.test(readFileSync(path, 'utf8'))
          ) {
            offenders.push(relative(root, path).split(sep).join('/'));
          }
        }
      };

      visit(root);

      // app.ts composes the concrete memory services (ADR-027). The orchestrator, prompt
      // builder, tools and security code must not import the memory module (they receive
      // a narrow injected context instead).
      expect(offenders).toEqual(['app.ts']);
    });
  });
});
