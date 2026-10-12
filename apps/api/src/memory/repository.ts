import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  MemoryItem,
  MemoryAccessScope,
  MemoryScope,
  MemorySensitivity,
  MemorySourceKind,
  MemoryType
} from '@ultron/contracts';
import { MemoryError } from './errors.js';
import type {
  MemoryItemRow,
  MemoryItemState,
  MemoryItemStateRow,
  MemoryRepository,
  MemoryRepositoryOptions,
  MemorySearchMatch
} from './types.js';
import {
  MEMORY_ACCESS_SCOPES,
  MEMORY_SENSITIVITIES,
  MEMORY_SOURCE_KINDS,
  MEMORY_TYPES,
  contentFingerprint,
  validateConfidence,
  validateCreateInput,
  validateListOptions,
  validateMemoryId,
  validateScope,
  validateSearchCriteria,
  validateTimestamp,
  validateUpdateInput,
  type ValidatedMemoryInput
} from './validation.js';

const COLUMNS = `id, owner_id, workspace_id, type, content, source_kind, source_reference,
  confidence, sensitivity, access_scope, created_at, updated_at, expires_at,
  supersedes_id, pinned`;

const NESTED_TRANSACTION_ERROR = /within a transaction/i;

/**
 * Run `work` atomically with the write lock held from the start, so the
 * duplicate check and the insert cannot be separated by another writer. Runs
 * in a savepoint if the caller already holds a transaction.
 */
function inWriteTransaction<T>(database: DatabaseSync, work: () => T): T {
  let nested = false;

  try {
    database.exec('BEGIN IMMEDIATE');
  } catch (error) {
    if (!(error instanceof Error) || !NESTED_TRANSACTION_ERROR.test(error.message)) {
      throw error;
    }

    nested = true;
    database.exec('SAVEPOINT memory_write');
  }

  try {
    const result = work();

    database.exec(nested ? 'RELEASE SAVEPOINT memory_write' : 'COMMIT');

    return result;
  } catch (error) {
    if (nested) {
      database.exec('ROLLBACK TO SAVEPOINT memory_write');
      database.exec('RELEASE SAVEPOINT memory_write');
    } else {
      database.exec('ROLLBACK');
    }

    throw error;
  }
}

/**
 * Map a stored row to a MemoryItem, refusing rows that no valid write could
 * have produced (for example after tampering with the database file). Nothing
 * from the row is echoed in the error.
 */
function rowToItem(row: MemoryItemRow): MemoryItem {
  const sourceKind = row.source_kind as MemorySourceKind;

  try {
    if (
      !(MEMORY_TYPES as ReadonlyArray<string>).includes(row.type) ||
      !(MEMORY_SENSITIVITIES as ReadonlyArray<string>).includes(row.sensitivity) ||
      !(MEMORY_ACCESS_SCOPES as ReadonlyArray<string>).includes(row.access_scope) ||
      !(MEMORY_SOURCE_KINDS as ReadonlyArray<string>).includes(sourceKind) ||
      (row.pinned !== 0 && row.pinned !== 1) ||
      typeof row.content !== 'string' ||
      row.content.length === 0
    ) {
      throw new MemoryError('integrity_error');
    }

    validateMemoryId(row.id);
    validateConfidence(row.confidence);
    validateTimestamp(row.created_at, 'createdAt');
    validateTimestamp(row.updated_at, 'updatedAt');

    if (row.expires_at !== null) {
      validateTimestamp(row.expires_at, 'expiresAt');
    }

    if (row.supersedes_id !== null) {
      validateMemoryId(row.supersedes_id, 'supersedesId');
    }
  } catch {
    throw new MemoryError('integrity_error');
  }

  return Object.freeze({
    id: row.id,
    ownerId: row.owner_id,
    workspaceId: row.workspace_id,
    type: row.type as MemoryType,
    content: row.content,
    source: Object.freeze({ kind: sourceKind, reference: row.source_reference }),
    confidence: row.confidence,
    sensitivity: row.sensitivity as MemorySensitivity,
    accessScope: row.access_scope as MemoryAccessScope,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    supersedesId: row.supersedes_id,
    pinned: row.pinned === 1
  });
}

/** A status-aware row: the item, plus the validated id of its correction. */
function rowToState(row: MemoryItemStateRow): MemoryItemState {
  const item = rowToItem(row);

  if (row.superseded_by_id !== null) {
    try {
      validateMemoryId(row.superseded_by_id);
    } catch {
      throw new MemoryError('integrity_error');
    }
  }

  return Object.freeze({ item, supersededById: row.superseded_by_id });
}

export function createMemoryRepository(
  database: DatabaseSync,
  options: MemoryRepositoryOptions = {}
): MemoryRepository {
  const clock = options.now ?? Date.now;
  const generateId = options.generateId ?? randomUUID;
  const nowIso = (): string => new Date(clock()).toISOString();

  // Every statement is prepared once with bound parameters; no caller-supplied
  // value is ever interpolated into SQL.
  const insert = database.prepare(
    `INSERT INTO memory_items (
       id, owner_id, workspace_id, type, content, content_fingerprint,
       source_kind, source_reference, confidence, sensitivity, access_scope,
       created_at, updated_at, expires_at, supersedes_id, pinned
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const selectOne = database.prepare(
    `SELECT ${COLUMNS} FROM memory_items WHERE id = ? AND owner_id = ? AND workspace_id = ?`
  );
  const selectSuccessor = database.prepare(
    `SELECT id FROM memory_items WHERE supersedes_id = ? AND owner_id = ? AND workspace_id = ? LIMIT 1`
  );
  /*
   * An existing identical memory is an "active" one: not superseded by a
   * correction and not expired. Superseded and expired text may be written
   * again.
   */
  const selectDuplicate = database.prepare(
    `SELECT m.id FROM memory_items m
     WHERE m.owner_id = ? AND m.workspace_id = ? AND m.content_fingerprint = ?
       AND (m.expires_at IS NULL OR m.expires_at > ?)
       AND NOT EXISTS (SELECT 1 FROM memory_items s WHERE s.supersedes_id = m.id)
     LIMIT 1`
  );
  const selectList = database.prepare(
    `SELECT ${COLUMNS} FROM memory_items m
     WHERE m.owner_id = ? AND m.workspace_id = ?
       AND (? IS NULL OR m.type = ?)
       AND (? IS NULL OR m.pinned = ?)
       AND (? = 1 OR m.expires_at IS NULL OR m.expires_at > ?)
       AND (? = 1 OR NOT EXISTS (SELECT 1 FROM memory_items s WHERE s.supersedes_id = m.id))
       AND (? IS NULL OR instr(lower(m.content), ?) > 0)
     ORDER BY m.pinned DESC, m.updated_at DESC, m.rowid DESC
     LIMIT ? OFFSET ?`
  );
  // Status-aware reads (ADR-028): the item and the id of its correction come from one statement.
  const STATE_COLUMNS = `${COLUMNS},
    (SELECT s.id FROM memory_items s
      WHERE s.supersedes_id = m.id AND s.owner_id = m.owner_id AND s.workspace_id = m.workspace_id
      LIMIT 1) AS superseded_by_id`;
  const selectInspect = database.prepare(
    `SELECT ${STATE_COLUMNS} FROM memory_items m
     WHERE m.id = ? AND m.owner_id = ? AND m.workspace_id = ?`
  );
  const selectInspectList = database.prepare(
    `SELECT ${STATE_COLUMNS} FROM memory_items m
     WHERE m.owner_id = ? AND m.workspace_id = ?
       AND (? IS NULL OR m.type = ?)
       AND (? IS NULL OR m.pinned = ?)
       AND (? = 1 OR m.expires_at IS NULL OR m.expires_at > ?)
       AND (? = 1 OR NOT EXISTS (SELECT 1 FROM memory_items s WHERE s.supersedes_id = m.id))
       AND (? IS NULL OR ((? = 1 OR m.sensitivity = 'normal') AND instr(lower(m.content), ?) > 0))
     ORDER BY m.pinned DESC, m.updated_at DESC, m.rowid DESC
     LIMIT ? OFFSET ?`
  );
  const selectSnapshot = database.prepare(
    `SELECT ${STATE_COLUMNS} FROM memory_items m
     WHERE m.owner_id = ? AND m.workspace_id = ?
     ORDER BY m.created_at ASC, m.id ASC
     LIMIT ?`
  );
  const updateMutable = database.prepare(
    `UPDATE memory_items
     SET confidence = ?, access_scope = ?, expires_at = ?, pinned = ?, updated_at = ?
     WHERE id = ? AND owner_id = ? AND workspace_id = ?`
  );
  const deleteLineage = database.prepare(
    `WITH RECURSIVE lineage(id) AS (
       SELECT id FROM memory_items WHERE id = ? AND owner_id = ? AND workspace_id = ?
       UNION
       SELECT m.id FROM memory_items m JOIN lineage l
         ON (m.supersedes_id = l.id
             OR m.id = (SELECT p.supersedes_id FROM memory_items p WHERE p.id = l.id))
       WHERE m.owner_id = ? AND m.workspace_id = ?
     )
     DELETE FROM memory_items WHERE id IN (SELECT id FROM lineage)`
  );

  /** Storage failures surface as a fixed, safe error; typed memory errors pass through. */
  function guarded<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof MemoryError) {
        throw error;
      }

      throw new MemoryError('storage_error');
    }
  }

  const fetchRow = (scope: MemoryScope, id: string): MemoryItemRow | undefined =>
    selectOne.get(id, scope.ownerId, scope.workspaceId) as MemoryItemRow | undefined;

  function requireRow(scope: MemoryScope, id: string): MemoryItemRow {
    const row = fetchRow(scope, id);

    if (row === undefined) {
      throw new MemoryError('not_found');
    }

    return row;
  }

  /** Insert a validated item and read it back, so the result is the persisted record. */
  function insertValidated(
    scope: MemoryScope,
    input: ValidatedMemoryInput,
    supersedesId: string | null,
    now: string
  ): MemoryItem {
    const fingerprint = contentFingerprint(input.type, input.content);
    const duplicate = selectDuplicate.get(scope.ownerId, scope.workspaceId, fingerprint, now) as
      { id: string } | undefined;

    if (duplicate !== undefined) {
      throw new MemoryError('duplicate_memory', { existingId: duplicate.id });
    }

    const id = generateId();

    validateMemoryId(id, 'id');
    insert.run(
      id,
      scope.ownerId,
      scope.workspaceId,
      input.type,
      input.content,
      fingerprint,
      input.source.kind,
      input.source.reference,
      input.confidence,
      input.sensitivity,
      input.accessScope,
      now,
      now,
      input.expiresAt,
      supersedesId,
      input.pinned ? 1 : 0
    );

    return rowToItem(requireRow(scope, id));
  }

  const repository: MemoryRepository = {
    create(scopeInput, input): MemoryItem {
      const scope = validateScope(scopeInput);
      const now = nowIso();
      const validated = validateCreateInput(input, { now });

      return guarded(() =>
        inWriteTransaction(database, () => insertValidated(scope, validated, null, now))
      );
    },

    get(scopeInput, idInput): MemoryItem | undefined {
      const scope = validateScope(scopeInput);
      const id = validateMemoryId(idInput);

      return guarded(() => {
        const row = fetchRow(scope, id);

        return row === undefined ? undefined : rowToItem(row);
      });
    },

    list(scopeInput, optionsInput): MemoryItem[] {
      const scope = validateScope(scopeInput);
      const filters = validateListOptions(optionsInput);
      const now = nowIso();

      return guarded(() => {
        const rows = selectList.all(
          scope.ownerId,
          scope.workspaceId,
          filters.type,
          filters.type,
          filters.pinned === null ? null : filters.pinned ? 1 : 0,
          filters.pinned === null ? null : filters.pinned ? 1 : 0,
          filters.includeExpired ? 1 : 0,
          now,
          filters.includeSuperseded ? 1 : 0,
          filters.text,
          filters.text,
          filters.limit,
          filters.offset
        ) as unknown as MemoryItemRow[];

        return rows.map(rowToItem);
      });
    },

    inspect(scopeInput, idInput): MemoryItemState | undefined {
      const scope = validateScope(scopeInput);
      const id = validateMemoryId(idInput);

      return guarded(() => {
        const row = selectInspect.get(id, scope.ownerId, scope.workspaceId) as
          | MemoryItemStateRow
          | undefined;

        return row === undefined ? undefined : rowToState(row);
      });
    },

    inspectList(scopeInput, optionsInput, searchSensitiveText): MemoryItemState[] {
      const scope = validateScope(scopeInput);
      const filters = validateListOptions(optionsInput);
      const now = nowIso();

      if (typeof searchSensitiveText !== 'boolean') {
        throw new MemoryError('invalid_input', { field: 'searchSensitiveText' });
      }

      return guarded(() => {
        const rows = selectInspectList.all(
          scope.ownerId,
          scope.workspaceId,
          filters.type,
          filters.type,
          filters.pinned === null ? null : filters.pinned ? 1 : 0,
          filters.pinned === null ? null : filters.pinned ? 1 : 0,
          filters.includeExpired ? 1 : 0,
          now,
          filters.includeSuperseded ? 1 : 0,
          filters.text,
          searchSensitiveText ? 1 : 0,
          filters.text,
          filters.limit,
          filters.offset
        ) as unknown as MemoryItemStateRow[];

        return rows.map(rowToState);
      });
    },

    snapshot(scopeInput, maxItems): MemoryItemState[] {
      const scope = validateScope(scopeInput);

      if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 100_000) {
        throw new MemoryError('invalid_input', { field: 'maxItems' });
      }

      return guarded(() => {
        // One extra row distinguishes "exactly at the cap" from "over it".
        const rows = selectSnapshot.all(
          scope.ownerId,
          scope.workspaceId,
          maxItems + 1
        ) as unknown as MemoryItemStateRow[];

        if (rows.length > maxItems) {
          throw new MemoryError('limit_exceeded');
        }

        return rows.map(rowToState);
      });
    },

    search(scopeInput, criteriaInput): MemorySearchMatch[] {
      const scope = validateScope(scopeInput);
      const criteria = validateSearchCriteria(criteriaInput);
      const now = nowIso();

      /*
       * The statement text is assembled ONLY from fixed fragments and a count
       * of `?` placeholders (types, terms). Every caller-derived value,
       * including each term, is bound as a parameter. `instr` is a literal
       * substring test, so %, _ and quotes in a query have no special meaning.
       * Ordering is total: pinned, match strength, confidence, recency, id.
       */
      const typeFilter =
        criteria.types === null
          ? ''
          : `AND m.type IN (${criteria.types.map(() => '?').join(', ')})`;
      const termFilter = criteria.terms.map(() => 'AND instr(lower(m.content), ?) > 0').join(' ');
      return guarded(() => {
        const statement = database.prepare(
          `SELECT ${COLUMNS},
           CASE WHEN lower(m.content) = ? THEN 3
                WHEN instr(lower(m.content), ?) > 0 THEN 2
                ELSE 1 END AS match_rank
         FROM memory_items m
         WHERE m.owner_id = ? AND m.workspace_id = ?
           AND (m.expires_at IS NULL OR m.expires_at > ?)
           AND NOT EXISTS (SELECT 1 FROM memory_items s WHERE s.supersedes_id = m.id)
           AND (? = 1 OR m.sensitivity = 'normal')
           AND (? = 0 OR m.pinned = 1)
           ${typeFilter}
           ${termFilter}
         ORDER BY m.pinned DESC, match_rank DESC, m.confidence DESC,
                  m.updated_at DESC, m.created_at DESC, m.id ASC
         LIMIT ?`
        );

        const rows = statement.all(
          criteria.phrase,
          criteria.phrase,
          scope.ownerId,
          scope.workspaceId,
          now,
          criteria.includeSensitive ? 1 : 0,
          criteria.pinnedOnly ? 1 : 0,
          ...(criteria.types ?? []),
          ...criteria.terms,
          criteria.limit
        ) as unknown as Array<MemoryItemRow & { match_rank: number }>;

        return rows.map((row) => ({
          item: rowToItem(row),
          matchStrength: row.match_rank === 3 ? 'exact' : row.match_rank === 2 ? 'phrase' : 'terms'
        }));
      });
    },

    update(scopeInput, idInput, changes): MemoryItem {
      const scope = validateScope(scopeInput);
      const id = validateMemoryId(idInput);
      const now = nowIso();
      const update = validateUpdateInput(changes, now);

      return guarded(() =>
        inWriteTransaction(database, () => {
          const current = rowToItem(requireRow(scope, id));

          // A corrected item is history: it is no longer edited.
          if (selectSuccessor.get(id, scope.ownerId, scope.workspaceId) !== undefined) {
            throw new MemoryError('already_superseded');
          }

          updateMutable.run(
            update.confidence ?? current.confidence,
            update.accessScope ?? current.accessScope,
            update.expiresAt === undefined ? current.expiresAt : update.expiresAt,
            (update.pinned ?? current.pinned) ? 1 : 0,
            now,
            id,
            scope.ownerId,
            scope.workspaceId
          );

          return rowToItem(requireRow(scope, id));
        })
      );
    },

    setPinned(scope, id, pinned): MemoryItem {
      return repository.update(scope, id, { pinned });
    },

    correct(scopeInput, targetIdInput, input): MemoryItem {
      const scope = validateScope(scopeInput);
      const targetId = validateMemoryId(targetIdInput, 'targetId');
      const now = nowIso();

      return guarded(() =>
        inWriteTransaction(database, () => {
          const target = rowToItem(requireRow(scope, targetId));

          // Only the latest version can be corrected, so a chain never forks.
          if (selectSuccessor.get(targetId, scope.ownerId, scope.workspaceId) !== undefined) {
            throw new MemoryError('already_superseded');
          }

          const validated = validateCreateInput(input, {
            now,
            inheritedSensitivity: target.sensitivity
          });

          return insertValidated(scope, validated, target.id, now);
        })
      );
    },

    forget(scopeInput, idInput): number {
      const scope = validateScope(scopeInput);
      const id = validateMemoryId(idInput);

      return guarded(() =>
        inWriteTransaction(database, () =>
          Number(
            deleteLineage.run(
              id,
              scope.ownerId,
              scope.workspaceId,
              scope.ownerId,
              scope.workspaceId
            ).changes
          )
        )
      );
    }
  };

  return repository;
}
