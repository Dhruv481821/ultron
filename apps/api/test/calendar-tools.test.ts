import { describe, expect, it } from 'vitest';
import {
  CALENDAR_CREATE_TOOL_ID,
  CALENDAR_DELETE_TOOL_ID,
  CALENDAR_GET_TOOL_ID,
  CALENDAR_LIST_TOOL_ID,
  CALENDAR_PURGE_TOOL_ID,
  CALENDAR_UPDATE_TOOL_ID,
  MockCalendarProvider,
  calendarPurgeImplementation,
  createCalendarCreateImplementation,
  createCalendarCreateToolDefinition,
  createCalendarDeleteImplementation,
  createCalendarDeleteToolDefinition,
  createCalendarGetImplementation,
  createCalendarGetToolDefinition,
  createCalendarListImplementation,
  createCalendarListToolDefinition,
  createCalendarPurgeToolDefinition,
  createCalendarUpdateImplementation,
  createCalendarUpdateToolDefinition
} from '../src/tools/calendar.js';
import { createPolicyGateway } from '../src/tools/policy.js';

describe('Phase 7: Bounded Calendar Integration (ADR-032)', () => {
  const policy = createPolicyGateway();
  const provider = new MockCalendarProvider();

  describe('Policy Gateway Invariants (ADR-032 & ROADMAP Phase 7)', () => {
    it('evaluates calendar.list and calendar.get as YELLOW (requires approval/scope)', () => {
      const listDef = createCalendarListToolDefinition();
      expect(listDef.id).toBe(CALENDAR_LIST_TOOL_ID);
      expect(listDef.riskClassification).toBe('YELLOW');
      expect(policy.evaluate(listDef).decision).toBe('REQUIRE_APPROVAL');

      const getDef = createCalendarGetToolDefinition();
      expect(getDef.id).toBe(CALENDAR_GET_TOOL_ID);
      expect(getDef.riskClassification).toBe('YELLOW');
      expect(policy.evaluate(getDef).decision).toBe('REQUIRE_APPROVAL');
    });

    it('evaluates calendar.create, calendar.update, and calendar.delete as RED (requires exact JIT approval)', () => {
      const createDef = createCalendarCreateToolDefinition();
      expect(createDef.id).toBe(CALENDAR_CREATE_TOOL_ID);
      expect(createDef.riskClassification).toBe('RED');
      expect(policy.evaluate(createDef).decision).toBe('REQUIRE_APPROVAL');

      const updateDef = createCalendarUpdateToolDefinition();
      expect(updateDef.id).toBe(CALENDAR_UPDATE_TOOL_ID);
      expect(updateDef.riskClassification).toBe('RED');
      expect(policy.evaluate(updateDef).decision).toBe('REQUIRE_APPROVAL');

      const deleteDef = createCalendarDeleteToolDefinition();
      expect(deleteDef.id).toBe(CALENDAR_DELETE_TOOL_ID);
      expect(deleteDef.riskClassification).toBe('RED');
      expect(policy.evaluate(deleteDef).decision).toBe('REQUIRE_APPROVAL');
    });

    it('strictly BLOCKS calendar.purge by policy gateway', () => {
      const purgeDef = createCalendarPurgeToolDefinition();
      expect(purgeDef.id).toBe(CALENDAR_PURGE_TOOL_ID);
      expect(purgeDef.riskClassification).toBe('BLOCKED');
      expect(policy.evaluate(purgeDef).decision).toBe('BLOCK');
    });

    it('throws if calendarPurgeImplementation is called', async () => {
      await expect(calendarPurgeImplementation({})).rejects.toThrow(
        /strictly BLOCKED by Phase 7 security policy/i
      );
    });
  });

  describe('calendar execution & conflict detection', () => {
    it('lists scheduled events in date window', async () => {
      const listImpl = createCalendarListImplementation(provider);
      const res = (await listImpl({})) as { events: Array<{ id: string; summary: string }> };
      expect(res.events).toHaveLength(2);
      expect(res.events[0]?.summary).toBe('Sprint Planning');
    });

    it('retrieves specific event details', async () => {
      const getImpl = createCalendarGetImplementation(provider);
      const res = (await getImpl({ eventId: 'evt-101' })) as { id: string; location: string };
      expect(res.id).toBe('evt-101');
      expect(res.location).toBe('Virtual / Meet');
    });

    it('creates an event with conflict detection preview', async () => {
      const createImpl = createCalendarCreateImplementation(provider);

      // Create an event that overlaps with evt-101 (09:00 - 10:00)
      const res = (await createImpl({
        summary: 'Emergency Sync',
        start: '2026-11-05T09:30:00Z',
        end: '2026-11-05T10:30:00Z'
      })) as { id: string; conflicts?: Array<{ id: string; summary: string }> };

      expect(res.id).toBeTruthy();
      expect(res.conflicts).toHaveLength(1);
      expect(res.conflicts?.[0]?.id).toBe('evt-101');
    });

    it('fails closed when end time is before start time', async () => {
      const createImpl = createCalendarCreateImplementation(provider);
      await expect(
        createImpl({
          summary: 'Bad Timing',
          start: '2026-11-05T10:00:00Z',
          end: '2026-11-05T09:00:00Z'
        })
      ).rejects.toThrow(/'end' must be strictly after 'start'/);
    });

    it('updates and deletes an event cleanly', async () => {
      const updateImpl = createCalendarUpdateImplementation(provider);
      const updated = (await updateImpl({
        eventId: 'evt-102',
        summary: 'Updated Security Triage'
      })) as { summary: string };
      expect(updated.summary).toBe('Updated Security Triage');

      const deleteImpl = createCalendarDeleteImplementation(provider);
      const deleted = (await deleteImpl({ eventId: 'evt-102' })) as { deleted: boolean };
      expect(deleted.deleted).toBe(true);

      const getImpl = createCalendarGetImplementation(provider);
      await expect(getImpl({ eventId: 'evt-102' })).rejects.toThrow(/not found/);
    });
  });
});
