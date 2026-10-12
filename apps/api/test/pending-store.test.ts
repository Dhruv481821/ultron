import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { PENDING_INVOCATIONS_SCHEMA_SQL } from '../src/database.js';
import {
  MAX_PENDING_ARGUMENT_BYTES,
  MAX_PENDING_INVOCATIONS,
  PendingStoreIntegrityError,
  createPendingInvocationStore
} from '../src/tools/pending-store.js';

function setup(ttlMs = 1000) {
  const db = new DatabaseSync(':memory:');

  db.exec(PENDING_INVOCATIONS_SCHEMA_SQL);

  const clock = { now: 1_000_000 };
  const store = createPendingInvocationStore(db, { ttlMs, now: () => clock.now });

  return { db, clock, store };
}

const inv = (id: string, args: Record<string, unknown> = { path: 'a.txt' }) => ({
  invocationId: id,
  toolId: 'file.read',
  arguments: args
});

describe('pending invocation store', () => {
  it('registers an invocation with a fingerprint and expiry', () => {
    const { store, clock } = setup();

    expect(store.register(inv('a'))).toBe('created');

    const record = store.get('a');

    expect(record).toMatchObject({ status: 'pending', toolId: 'file.read' });
    expect(record?.expiresAtMs).toBe(clock.now + 1000);
    expect(record?.argumentsFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never overwrites an existing invocation (first registration wins)', () => {
    const { store } = setup();

    store.register(inv('a', { path: 'first' }));

    expect(store.register(inv('a', { path: 'second' }))).toBe('exists');
    expect(store.get('a')?.arguments).toEqual({ path: 'first' });
  });

  it('refuses oversized and non-serialisable arguments', () => {
    const { store } = setup();
    const circular: Record<string, unknown> = {};

    circular['self'] = circular;

    expect(store.register(inv('big', { x: 'y'.repeat(MAX_PENDING_ARGUMENT_BYTES) }))).toBe(
      'arguments_rejected'
    );
    expect(store.register(inv('circ', circular))).toBe('arguments_rejected');
    expect(store.register(inv('bigint', { n: BigInt(1) }))).toBe('arguments_rejected');
    expect(store.get('big')).toBeUndefined();
  });

  it('bounds the number of simultaneously pending invocations', () => {
    const { store } = setup();

    for (let i = 0; i < MAX_PENDING_INVOCATIONS; i += 1) {
      expect(store.register(inv(`i${i.toString()}`))).toBe('created');
    }

    expect(store.register(inv('overflow'))).toBe('queue_full');

    // Deciding one frees a slot.
    store.reject('i0');
    expect(store.register(inv('overflow'))).toBe('created');
  });

  it('claim succeeds exactly once', () => {
    const { store } = setup();

    store.register(inv('a'));

    expect(store.claim('a')).toEqual({ claimed: true });
    expect(store.claim('a')).toMatchObject({ claimed: false, reason: 'not_pending' });
    expect(store.get('a')?.status).toBe('executing');
  });

  it('cannot claim or reject an unknown invocation', () => {
    const { store } = setup();

    expect(store.claim('nope')).toEqual({ claimed: false, reason: 'not_found' });
    expect(store.reject('nope')).toBe(false);
  });

  it('treats the expiry instant as expired (exact boundary)', () => {
    const { store, clock } = setup(1000);

    store.register(inv('a'));
    clock.now += 999;
    expect(store.claim('a').claimed).toBe(true);

    store.register(inv('b'));
    clock.now += 1000;
    expect(store.claim('b')).toMatchObject({ claimed: false, reason: 'expired' });
    expect(store.get('b')?.status).toBe('expired');
  });

  it('cannot reject an expired invocation, and expired rows leave the pending list', () => {
    const { store, clock } = setup(1000);

    store.register(inv('a'));
    clock.now += 5000;

    expect(store.reject('a')).toBe(false);
    expect(store.listPending()).toEqual([]);
  });

  it('a rejected invocation can never be claimed', () => {
    const { store } = setup();

    store.register(inv('a'));
    expect(store.reject('a')).toBe(true);
    expect(store.claim('a')).toMatchObject({ claimed: false, reason: 'not_pending' });
  });

  it('complete only applies to executing rows', () => {
    const { store } = setup();

    store.register(inv('a'));
    expect(store.complete('a', 'executed')).toBe(false);

    store.claim('a');
    expect(store.complete('a', 'executed')).toBe(true);
    expect(store.complete('a', 'failed')).toBe(false);
    expect(store.get('a')?.status).toBe('executed');
  });

  it('recovers rows left executing by a dead process as interrupted, never pending', () => {
    const { store } = setup();

    store.register(inv('a'));
    store.register(inv('b'));
    store.claim('a');

    expect(store.recoverInterrupted()).toBe(1);
    expect(store.get('a')?.status).toBe('interrupted');
    expect(store.get('b')?.status).toBe('pending');
    expect(store.claim('a').claimed).toBe(false);
  });

  it('reports a corrupt stored row as an integrity error instead of using it', () => {
    const { store, db } = setup();

    store.register(inv('a'));
    db.prepare(
      "UPDATE pending_invocations SET arguments_json = 'not json' WHERE invocation_id = 'a'"
    ).run();

    expect(() => store.get('a')).toThrow(PendingStoreIntegrityError);
  });

  it('survives a restart: a second store over the same database sees the same row', () => {
    const { store, db, clock } = setup();

    store.register(inv('a'));

    const reopened = createPendingInvocationStore(db, { ttlMs: 1000, now: () => clock.now });

    expect(reopened.listPending().map((r) => r.invocationId)).toEqual(['a']);
    expect(reopened.claim('a').claimed).toBe(true);
    expect(store.claim('a').claimed).toBe(false);
  });
});
