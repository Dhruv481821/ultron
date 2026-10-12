import type {
  MemoryExport,
  MemoryForgetResult,
  MemoryManagementItem,
  MemoryManagementList,
  MemoryManagementStatus
} from '@ultron/contracts';
import type { MemoryItemState, MemoryManagementService, MemoryRepository } from './types.js';
import {
  MAX_EXPORT_ITEMS,
  validateCorrectRequest,
  validateEmptyRequest,
  validateIdRequest,
  validateManagementAccess,
  validateScope
} from './validation.js';

/**
 * Trusted memory management over the repository (ADR-028): list, inspect,
 * correct, forget and export for ONE owner/workspace.
 *
 * Boundaries:
 * - The scope is always the first argument; requests are strict and cannot
 *   carry or override it. Another scope behaves as missing.
 * - Correction and forgetting are the repository's own primitives; nothing is
 *   reimplemented here.
 * - Sensitive items are always visible as redacted stubs (so the owner can see
 *   that they exist and forget them). Their content is released only by the
 *   separate `access` capability, which request validators cannot express.
 * - This module is not a tool and is not imported by the orchestrator, tool
 *   runner, approval flow or app composition. The model has no path to it.
 * - Nothing here logs, and errors never carry content.
 */
export interface MemoryManagementOptions {
  /** Clock override (epoch ms). Use the repository's clock so "expired" agrees everywhere. */
  now?: () => number;
}

export function createMemoryManagementService(
  repository: MemoryRepository,
  options: MemoryManagementOptions = {}
): MemoryManagementService {
  const clock = options.now ?? Date.now;

  function toView(
    state: MemoryItemState,
    now: string,
    allowSensitive: boolean
  ): MemoryManagementItem {
    const { item, supersededById } = state;
    const redacted = item.sensitivity === 'sensitive' && !allowSensitive;
    const status: MemoryManagementStatus =
      supersededById !== null
        ? 'superseded'
        : item.expiresAt !== null && item.expiresAt <= now
          ? 'expired'
          : 'active';

    const view: MemoryManagementItem = {
      id: item.id,
      type: item.type,
      content: redacted ? null : item.content,
      contentRedacted: redacted,
      source: item.source,
      confidence: item.confidence,
      sensitivity: item.sensitivity,
      accessScope: item.accessScope,
      pinned: item.pinned,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      expiresAt: item.expiresAt,
      supersedesId: item.supersedesId,
      supersededById,
      status
    };

    return Object.freeze(view);
  }

  const nowIso = (): string => new Date(clock()).toISOString();

  return {
    list(scopeInput, request, accessInput): MemoryManagementList {
      const scope = validateScope(scopeInput);
      const allow = validateManagementAccess(accessInput);
      const now = nowIso();
      // The repository validates the list filters strictly (unknown keys are rejected).
      const states = repository.inspectList(scope, request, allow);

      return Object.freeze({ items: states.map((state) => toView(state, now, allow)) });
    },

    get(scopeInput, request, accessInput): MemoryManagementItem | undefined {
      const scope = validateScope(scopeInput);
      const id = validateIdRequest(request);
      const allow = validateManagementAccess(accessInput);
      const state = repository.inspect(scope, id);

      return state === undefined ? undefined : toView(state, nowIso(), allow);
    },

    correct(scopeInput, request, accessInput): MemoryManagementItem {
      const scope = validateScope(scopeInput);
      const { id, correction } = validateCorrectRequest(request);
      const allow = validateManagementAccess(accessInput);
      // The repository's correction primitive: new item, original untouched, one transaction.
      const created = repository.correct(scope, id, correction);

      return toView({ item: created, supersededById: null }, nowIso(), allow);
    },

    forget(scopeInput, request): MemoryForgetResult {
      const scope = validateScope(scopeInput);
      const id = validateIdRequest(request);

      return Object.freeze({ deleted: repository.forget(scope, id) });
    },

    export(scopeInput, request, accessInput): MemoryExport {
      const scope = validateScope(scopeInput);

      validateEmptyRequest(request);

      const allow = validateManagementAccess(accessInput);
      const now = nowIso();
      const items = repository
        .snapshot(scope, MAX_EXPORT_ITEMS)
        .map((state) => toView(state, now, allow));
      const count = (status: MemoryManagementStatus): number =>
        items.filter((item) => item.status === status).length;

      const result: MemoryExport = {
        format: 'ultron.memory.export',
        version: 1,
        exportedAt: now,
        scope: { ownerId: scope.ownerId, workspaceId: scope.workspaceId },
        sensitiveContent: allow ? 'included' : 'redacted',
        counts: {
          total: items.length,
          active: count('active'),
          expired: count('expired'),
          superseded: count('superseded'),
          sensitive: items.filter((item) => item.sensitivity === 'sensitive').length
        },
        items
      };

      return Object.freeze(result);
    }
  };
}
