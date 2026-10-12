import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type DatabaseConnection } from '../src/database.js';
import { MemoryError } from '../src/memory/errors.js';
import { createMemoryRepository } from '../src/memory/repository.js';
import type { MemoryRepository } from '../src/memory/types.js';

/* Memory repository behaviour (ADR-025). Synthetic fixtures only. */

const OWNER_A = { ownerId: 'owner-a', workspaceId: 'ws-1' };
const OWNER_B = { ownerId: 'owner-b', workspaceId: 'ws-1' };
const OTHER_WORKSPACE = { ownerId: 'owner-a', workspaceId: 'ws-2' };

const fact = (content: string, extra: Record<string, unknown> = {}) => ({
  type: 'fact',
  content,
  source: { kind: 'user', reference: null },
  confidence: 0.8,
  ...extra
});

function code(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (error instanceof MemoryError) {
      return error.code;
    }

    throw error;
  }

  return 'no_error';
}

describe('memory repository', () => {
  let connection: DatabaseConnection;
  let repository: MemoryRepository;
  const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') };

  beforeEach(() => {
    connection = openDatabase(':memory:');
    clock.now = Date.parse('2026-01-01T00:00:00.000Z');
    repository = createMemoryRepository(connection.db, { now: () => clock.now });
  });

  afterEach(() => {
    connection.close();
  });

  const tick = (ms = 1000) => {
    clock.now += ms;
  };

  describe('creation', () => {
    it('stores a valid item and returns the persisted record', () => {
      const item = repository.create(OWNER_A, fact('Alpha is the codename.'));

      expect(item).toMatchObject({
        ownerId: 'owner-a',
        workspaceId: 'ws-1',
        type: 'fact',
        content: 'Alpha is the codename.',
        source: { kind: 'user', reference: null },
        confidence: 0.8,
        sensitivity: 'normal',
        accessScope: 'owner',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: null,
        supersedesId: null,
        pinned: false
      });
      expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(repository.get(OWNER_A, item.id)).toEqual(item);
    });

    it('matches what is physically stored (canonical persisted data)', () => {
      const item = repository.create(
        OWNER_A,
        fact('Stored text', { pinned: true, confidence: 0.25 })
      );
      const row = connection.db
        .prepare('SELECT * FROM memory_items WHERE id = ?')
        .get(item.id) as Record<string, unknown>;

      expect(row).toMatchObject({
        owner_id: 'owner-a',
        workspace_id: 'ws-1',
        content: 'Stored text',
        confidence: 0.25,
        pinned: 1,
        supersedes_id: null
      });
    });

    it('rejects invalid input before anything is written', () => {
      expect(code(() => repository.create(OWNER_A, fact('x', { type: 'bogus' })))).toBe(
        'invalid_input'
      );
      expect(code(() => repository.create(OWNER_A, fact('x', { confidence: Number.NaN })))).toBe(
        'invalid_input'
      );
      expect(code(() => repository.create(OWNER_A, fact('x'.repeat(2001))))).toBe('invalid_input');
      expect(code(() => repository.create(OWNER_A, fact('x', { expiresAt: 'soon' })))).toBe(
        'invalid_input'
      );
      expect(code(() => repository.create(OWNER_A, { type: 'fact' }))).toBe('invalid_input');
      expect(repository.list(OWNER_A, { includeExpired: true })).toHaveLength(0);
    });

    it('requires a valid scope on every call', () => {
      expect(code(() => repository.create(undefined as never, fact('x')))).toBe('invalid_input');
      expect(code(() => repository.list({ ownerId: 'a' } as never))).toBe('invalid_input');
      expect(code(() => repository.get({} as never, 'x'))).toBe('invalid_input');
      expect(code(() => repository.forget(null as never, 'x'))).toBe('invalid_input');
    });

    it('refuses sensitive memory without the opt-in and accepts it with one', () => {
      expect(code(() => repository.create(OWNER_A, fact('s', { sensitivity: 'sensitive' })))).toBe(
        'sensitive_opt_in_required'
      );
      expect(repository.list(OWNER_A)).toHaveLength(0);

      const item = repository.create(
        OWNER_A,
        fact('Synthetic sensitive note', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );

      expect(item.sensitivity).toBe('sensitive');
    });

    it('SQL metacharacters in content are stored as data', () => {
      const text = "Robert'); DROP TABLE memory_items;--";
      const item = repository.create(OWNER_A, fact(text));

      expect(repository.get(OWNER_A, item.id)?.content).toBe(text);
      expect(repository.list(OWNER_A, { text: 'drop table' })).toHaveLength(1);
    });
  });

  describe('deduplication', () => {
    it('rejects an exact duplicate in the same scope and names the existing record', () => {
      const first = repository.create(OWNER_A, fact('Alpha is the codename.'));

      try {
        repository.create(OWNER_A, fact('  Alpha   is the codename. '));
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryError);
        expect((error as MemoryError).code).toBe('duplicate_memory');
        expect((error as MemoryError).existingId).toBe(first.id);
      }

      expect(repository.list(OWNER_A)).toHaveLength(1);
    });

    it('does not merge similar-but-different text or a different type', () => {
      repository.create(OWNER_A, fact('Alpha is the codename.'));

      expect(() => repository.create(OWNER_A, fact('alpha is the codename.'))).not.toThrow();
      expect(() => repository.create(OWNER_A, fact('Alpha is the code name.'))).not.toThrow();
      expect(() =>
        repository.create(OWNER_A, fact('Alpha is the codename.', { type: 'note' }))
      ).not.toThrow();
    });

    it('is scoped: identical text in another owner or workspace is not a duplicate', () => {
      repository.create(OWNER_A, fact('Shared wording.'));

      expect(() => repository.create(OWNER_B, fact('Shared wording.'))).not.toThrow();
      expect(() => repository.create(OTHER_WORKSPACE, fact('Shared wording.'))).not.toThrow();
    });

    it('allows the text again once the earlier item expired or was corrected', () => {
      repository.create(OWNER_A, fact('Expiring text.', { expiresAt: '2026-01-01T00:10:00.000Z' }));
      clock.now = Date.parse('2026-01-01T01:00:00.000Z');
      expect(() => repository.create(OWNER_A, fact('Expiring text.'))).not.toThrow();

      const old = repository.create(OWNER_A, fact('Old wording.'));

      repository.correct(OWNER_A, old.id, fact('New wording.'));
      expect(() => repository.create(OWNER_A, fact('Old wording.'))).not.toThrow();
    });
  });

  describe('scoping', () => {
    it('get returns nothing for another owner or workspace, exactly like a missing id', () => {
      const item = repository.create(OWNER_A, fact('Private to owner A.'));

      expect(repository.get(OWNER_A, item.id)).toBeDefined();
      expect(repository.get(OWNER_B, item.id)).toBeUndefined();
      expect(repository.get(OTHER_WORKSPACE, item.id)).toBeUndefined();
      expect(repository.get(OWNER_A, '00000000-0000-4000-8000-000000000000')).toBeUndefined();
    });

    it('list never returns another scope, and workspace access scope grants nothing', () => {
      repository.create(OWNER_A, fact('A one'));
      repository.create(OWNER_A, fact('A shared', { accessScope: 'workspace' }));
      repository.create(OWNER_B, fact('B one'));
      repository.create(OTHER_WORKSPACE, fact('A other workspace'));

      expect(
        repository
          .list(OWNER_A)
          .map((i) => i.content)
          .sort()
      ).toEqual(['A one', 'A shared']);
      expect(repository.list(OWNER_B).map((i) => i.content)).toEqual(['B one']);
      expect(repository.list(OTHER_WORKSPACE).map((i) => i.content)).toEqual(['A other workspace']);
    });

    it('update, pin, correct and forget are denied across scopes', () => {
      const item = repository.create(OWNER_A, fact('Guarded.'));

      expect(code(() => repository.update(OWNER_B, item.id, { pinned: true }))).toBe('not_found');
      expect(code(() => repository.setPinned(OTHER_WORKSPACE, item.id, true))).toBe('not_found');
      expect(code(() => repository.correct(OWNER_B, item.id, fact('Hijack.')))).toBe('not_found');
      expect(repository.forget(OWNER_B, item.id)).toBe(0);
      expect(repository.forget(OTHER_WORKSPACE, item.id)).toBe(0);
      expect(repository.get(OWNER_A, item.id)).toMatchObject({
        content: 'Guarded.',
        pinned: false
      });
    });
  });

  describe('listing and retention', () => {
    it('orders pinned first, then most recently updated', () => {
      const a = repository.create(OWNER_A, fact('first'));

      tick();
      const b = repository.create(OWNER_A, fact('second'));

      tick();
      const c = repository.create(OWNER_A, fact('third'));

      repository.setPinned(OWNER_A, a.id, true);

      expect(repository.list(OWNER_A).map((i) => i.id)).toEqual([a.id, c.id, b.id]);
    });

    it('filters by type, pinned flag and text, and bounds the page', () => {
      repository.create(OWNER_A, fact('Alpha fact'));
      repository.create(OWNER_A, fact('Alpha note', { type: 'note' }));
      repository.create(OWNER_A, fact('Beta fact', { pinned: true }));

      expect(repository.list(OWNER_A, { type: 'note' })).toHaveLength(1);
      expect(repository.list(OWNER_A, { pinned: true })).toHaveLength(1);
      expect(repository.list(OWNER_A, { text: 'ALPHA' })).toHaveLength(2);
      expect(repository.list(OWNER_A, { limit: 1 })).toHaveLength(1);
      expect(repository.list(OWNER_A, { limit: 1, offset: 2 })).toHaveLength(1);
      expect(code(() => repository.list(OWNER_A, { limit: 1000 }))).toBe('invalid_input');
    });

    it('stores expiry as given and excludes expired items from normal listing without deleting them', () => {
      const item = repository.create(
        OWNER_A,
        fact('Short lived.', { expiresAt: '2026-01-01T00:05:00.000Z' })
      );

      expect(item.expiresAt).toBe('2026-01-01T00:05:00.000Z');
      expect(repository.list(OWNER_A)).toHaveLength(1);

      clock.now = Date.parse('2026-01-01T00:05:00.001Z');

      expect(repository.list(OWNER_A)).toHaveLength(0);
      expect(repository.list(OWNER_A, { includeExpired: true })).toHaveLength(1);
      expect(repository.get(OWNER_A, item.id)).toBeDefined();
      expect(connection.db.prepare('SELECT COUNT(*) AS n FROM memory_items').get()).toEqual({
        n: 1
      });
    });

    it('rejects an expiry that is not in the future', () => {
      expect(
        code(() => repository.create(OWNER_A, fact('x', { expiresAt: '2026-01-01T00:00:00.000Z' })))
      ).toBe('invalid_input');
    });
  });

  describe('update and pinning', () => {
    it('pins and unpins without touching identity, content or provenance', () => {
      const original = repository.create(
        OWNER_A,
        fact('Immutable core.', { source: { kind: 'task', reference: 'task-9' } })
      );

      tick();
      const pinned = repository.setPinned(OWNER_A, original.id, true);

      expect(pinned.pinned).toBe(true);
      expect(pinned.updatedAt).toBe('2026-01-01T00:00:01.000Z');
      expect(pinned).toMatchObject({
        id: original.id,
        ownerId: original.ownerId,
        workspaceId: original.workspaceId,
        content: original.content,
        type: original.type,
        sensitivity: original.sensitivity,
        source: { kind: 'task', reference: 'task-9' },
        createdAt: original.createdAt
      });
      expect(repository.setPinned(OWNER_A, original.id, false).pinned).toBe(false);
    });

    it('updates confidence, access scope and expiry, validating each', () => {
      const item = repository.create(OWNER_A, fact('Tunable.'));
      const updated = repository.update(OWNER_A, item.id, {
        confidence: 0.1,
        accessScope: 'workspace',
        expiresAt: '2027-01-01T00:00:00.000Z'
      });

      expect(updated).toMatchObject({
        confidence: 0.1,
        accessScope: 'workspace',
        expiresAt: '2027-01-01T00:00:00.000Z'
      });
      expect(repository.update(OWNER_A, item.id, { expiresAt: null }).expiresAt).toBeNull();
      expect(code(() => repository.update(OWNER_A, item.id, { confidence: 2 }))).toBe(
        'invalid_input'
      );
      expect(
        code(() => repository.update(OWNER_A, item.id, { expiresAt: '2025-01-01T00:00:00.000Z' }))
      ).toBe('invalid_input');
    });

    it('refuses to change content, identity, ownership, sensitivity or provenance', () => {
      const item = repository.create(OWNER_A, fact('Fixed.'));

      for (const changes of [
        { content: 'Rewritten.' },
        { ownerId: 'owner-b' },
        { workspaceId: 'ws-9' },
        { id: 'x' },
        { source: { kind: 'user', reference: null } },
        { sensitivity: 'sensitive' },
        { createdAt: '2020-01-01T00:00:00.000Z' }
      ]) {
        expect(code(() => repository.update(OWNER_A, item.id, changes))).toBe('immutable_field');
      }

      expect(repository.get(OWNER_A, item.id)).toEqual(item);
    });

    it('pinning does not bypass scope or retention', () => {
      const item = repository.create(
        OWNER_A,
        fact('Pinned but expiring.', { expiresAt: '2026-01-01T00:05:00.000Z' })
      );

      repository.setPinned(OWNER_A, item.id, true);
      expect(repository.list(OWNER_B, { pinned: true })).toHaveLength(0);

      clock.now = Date.parse('2026-01-01T01:00:00.000Z');
      expect(repository.list(OWNER_A, { pinned: true })).toHaveLength(0);
    });
  });

  describe('correction and supersession', () => {
    it('creates a new item that supersedes the original and leaves the original intact', () => {
      const original = repository.create(
        OWNER_A,
        fact('The office is in Paris.', { pinned: true })
      );

      tick();
      const correction = repository.correct(
        OWNER_A,
        original.id,
        fact('The office is in Lyon.', { source: { kind: 'application', reference: null } })
      );

      expect(correction.id).not.toBe(original.id);
      expect(correction).toMatchObject({
        supersedesId: original.id,
        ownerId: 'owner-a',
        workspaceId: 'ws-1',
        content: 'The office is in Lyon.',
        source: { kind: 'application', reference: null },
        pinned: false
      });
      expect(repository.get(OWNER_A, original.id)).toEqual(original);
    });

    it('normal listing shows only the latest version; history is available on request', () => {
      const original = repository.create(OWNER_A, fact('Version one.'));
      const correction = repository.correct(OWNER_A, original.id, fact('Version two.'));

      expect(repository.list(OWNER_A).map((i) => i.id)).toEqual([correction.id]);
      expect(repository.list(OWNER_A, { includeSuperseded: true })).toHaveLength(2);
    });

    it('rejects correcting an already corrected item, so a chain cannot fork', () => {
      const original = repository.create(OWNER_A, fact('Version one.'));

      repository.correct(OWNER_A, original.id, fact('Version two.'));

      expect(code(() => repository.correct(OWNER_A, original.id, fact('Version three.')))).toBe(
        'already_superseded'
      );
      expect(code(() => repository.update(OWNER_A, original.id, { pinned: true }))).toBe(
        'already_superseded'
      );
    });

    it('rejects an unknown target and an identical correction', () => {
      const original = repository.create(OWNER_A, fact('Same text.'));

      expect(
        code(() => repository.correct(OWNER_A, '00000000-0000-4000-8000-000000000000', fact('x')))
      ).toBe('not_found');
      expect(code(() => repository.correct(OWNER_A, 'not-a-uuid', fact('x')))).toBe(
        'invalid_input'
      );
      expect(code(() => repository.correct(OWNER_A, original.id, fact('Same text.')))).toBe(
        'duplicate_memory'
      );
    });

    it('a correction of a sensitive item inherits sensitive and needs the opt-in', () => {
      const original = repository.create(
        OWNER_A,
        fact('Synthetic sensitive fact.', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );

      expect(
        code(() => repository.correct(OWNER_A, original.id, fact('Corrected sensitive fact.')))
      ).toBe('sensitive_opt_in_required');
      expect(
        code(() =>
          repository.correct(
            OWNER_A,
            original.id,
            fact('Corrected sensitive fact.', { sensitivity: 'sensitive' })
          )
        )
      ).toBe('sensitive_opt_in_required');

      const inherited = repository.correct(
        OWNER_A,
        original.id,
        fact('Corrected sensitive fact.', { sensitiveOptIn: true })
      );

      expect(inherited.sensitivity).toBe('sensitive');

      const explicit = repository.correct(
        OWNER_A,
        inherited.id,
        fact('Corrected again.', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );

      expect(explicit.sensitivity).toBe('sensitive');
    });

    it('refuses to downgrade a sensitive item to normal through a correction', () => {
      const original = repository.create(
        OWNER_A,
        fact('Synthetic sensitive fact.', { sensitivity: 'sensitive', sensitiveOptIn: true })
      );

      for (const extra of [{}, { sensitiveOptIn: true }]) {
        expect(
          code(() =>
            repository.correct(
              OWNER_A,
              original.id,
              fact('Downgraded text.', { sensitivity: 'normal', ...extra })
            )
          )
        ).toBe('invalid_input');
      }

      expect(repository.list(OWNER_A)).toHaveLength(1);
      expect(repository.get(OWNER_A, original.id)).toEqual(original);
      expect(
        repository.correct(
          OWNER_A,
          original.id,
          fact('Legitimate correction.', { sensitiveOptIn: true })
        ).sensitivity
      ).toBe('sensitive');
    });

    it('a normal item can still be corrected as normal', () => {
      const original = repository.create(OWNER_A, fact('Plain fact.'));

      expect(repository.correct(OWNER_A, original.id, fact('Plain fact, fixed.')).sensitivity).toBe(
        'normal'
      );
    });

    it('the schema rejects a correction that points at nothing or at itself', () => {
      const item = repository.create(OWNER_A, fact('Anchor.'));

      expect(() =>
        connection.db
          .prepare('UPDATE memory_items SET supersedes_id = ? WHERE id = ?')
          .run('00000000-0000-4000-8000-000000000000', item.id)
      ).toThrow();
      expect(() =>
        connection.db
          .prepare('UPDATE memory_items SET supersedes_id = id WHERE id = ?')
          .run(item.id)
      ).toThrow();
    });
  });

  describe('forget', () => {
    it('deletes exactly the requested item when it has no correction chain', () => {
      const keep = repository.create(OWNER_A, fact('Keep me.'));
      const drop = repository.create(OWNER_A, fact('Drop me.'));

      expect(repository.forget(OWNER_A, drop.id)).toBe(1);
      expect(repository.get(OWNER_A, drop.id)).toBeUndefined();
      expect(repository.get(OWNER_A, keep.id)).toBeDefined();
      expect(repository.forget(OWNER_A, drop.id)).toBe(0);
    });

    it('removes the whole correction chain so an older version cannot resurface', () => {
      const v1 = repository.create(OWNER_A, fact('Version one.'));
      const v2 = repository.correct(OWNER_A, v1.id, fact('Version two.'));
      const v3 = repository.correct(OWNER_A, v2.id, fact('Version three.'));
      const unrelated = repository.create(OWNER_A, fact('Unrelated.'));

      expect(repository.forget(OWNER_A, v3.id)).toBe(3);
      expect(repository.list(OWNER_A, { includeSuperseded: true }).map((i) => i.id)).toEqual([
        unrelated.id
      ]);
    });

    it('forgetting an old version also removes its corrections', () => {
      const v1 = repository.create(OWNER_A, fact('Version one.'));

      repository.correct(OWNER_A, v1.id, fact('Version two.'));

      expect(repository.forget(OWNER_A, v1.id)).toBe(2);
      expect(
        repository.list(OWNER_A, { includeSuperseded: true, includeExpired: true })
      ).toHaveLength(0);
    });

    it('requires owner, workspace and an exact id', () => {
      const item = repository.create(OWNER_A, fact('Scoped delete.'));

      expect(code(() => repository.forget(OWNER_A, '%'))).toBe('invalid_input');
      expect(code(() => repository.forget(OWNER_A, '' as never))).toBe('invalid_input');
      expect(repository.forget(OWNER_B, item.id)).toBe(0);
      expect(repository.forget(OTHER_WORKSPACE, item.id)).toBe(0);
      expect(repository.get(OWNER_A, item.id)).toBeDefined();
    });
  });

  describe('integrity and safe failure', () => {
    it('refuses to return a row that no valid write could have produced', () => {
      const item = repository.create(OWNER_A, fact('Tamper target.'));

      connection.db.exec('PRAGMA ignore_check_constraints = ON');
      connection.db.prepare("UPDATE memory_items SET type = 'bogus' WHERE id = ?").run(item.id);

      expect(code(() => repository.get(OWNER_A, item.id))).toBe('integrity_error');
    });

    it('reports storage failures with a fixed message and no SQL or content', () => {
      const closed = openDatabase(':memory:');
      const broken = createMemoryRepository(closed.db);

      closed.db.exec('DROP TABLE memory_items');

      try {
        broken.list(OWNER_A);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryError);
        expect((error as MemoryError).code).toBe('storage_error');
        expect((error as MemoryError).message).not.toMatch(/memory_items|SELECT/i);
      }

      closed.close();
    });

    it('a failed write leaves no partial record', () => {
      const original = repository.create(OWNER_A, fact('Base.'));

      expect(
        code(() => repository.correct(OWNER_A, original.id, fact('Dup.', { confidence: 5 })))
      ).toBe('invalid_input');
      expect(repository.list(OWNER_A, { includeSuperseded: true })).toHaveLength(1);
    });
  });
});
