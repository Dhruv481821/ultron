import type {
  CalendarCreateEventInput,
  CalendarDeleteEventInput,
  CalendarEventV1,
  CalendarListInput,
  CalendarListResult,
  CalendarUpdateEventInput,
  ToolDefinition
} from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const CALENDAR_LIST_TOOL_ID = 'calendar.list';
export const CALENDAR_GET_TOOL_ID = 'calendar.get';
export const CALENDAR_CREATE_TOOL_ID = 'calendar.create';
export const CALENDAR_UPDATE_TOOL_ID = 'calendar.update';
export const CALENDAR_DELETE_TOOL_ID = 'calendar.delete';
export const CALENDAR_PURGE_TOOL_ID = 'calendar.purge';

export interface CalendarProvider {
  list(input: CalendarListInput): Promise<CalendarListResult>;
  get(eventId: string): Promise<CalendarEventV1>;
  create(
    input: CalendarCreateEventInput
  ): Promise<CalendarEventV1 & { conflicts?: CalendarEventV1[] }>;
  update(input: CalendarUpdateEventInput): Promise<CalendarEventV1>;
  delete(input: CalendarDeleteEventInput): Promise<{ deleted: boolean; eventId: string }>;
}

/**
 * MockCalendarProvider:
 * In-memory deterministic mock for Calendar tests with conflict detection.
 */
export class MockCalendarProvider implements CalendarProvider {
  private events = new Map<string, CalendarEventV1>([
    [
      'evt-101',
      {
        id: 'evt-101',
        summary: 'Sprint Planning',
        description: 'Bi-weekly sprint planning and backlog review.',
        start: '2026-11-05T09:00:00Z',
        end: '2026-11-05T10:00:00Z',
        location: 'Virtual / Meet',
        attendees: ['owner@ultron.local', 'team@example.com'],
        htmlLink: 'https://calendar.google.com/calendar/event?eid=evt-101'
      }
    ],
    [
      'evt-102',
      {
        id: 'evt-102',
        summary: 'Security Triage',
        description: 'Weekly vulnerability and dependency audit triage.',
        start: '2026-11-05T14:00:00Z',
        end: '2026-11-05T15:00:00Z',
        location: 'War Room B',
        attendees: ['owner@ultron.local', 'security@example.com'],
        htmlLink: 'https://calendar.google.com/calendar/event?eid=evt-102'
      }
    ]
  ]);

  private nextEventId = 200;

  async list(input: CalendarListInput): Promise<CalendarListResult> {
    const minMs = input.timeMin ? new Date(input.timeMin).getTime() : 0;
    const maxMs = input.timeMax ? new Date(input.timeMax).getTime() : Infinity;

    const matched = Array.from(this.events.values()).filter((e) => {
      const startMs = new Date(e.start).getTime();
      return startMs >= minMs && startMs <= maxMs;
    });

    const limit = input.maxResults ? Math.min(input.maxResults, 50) : 20;

    return {
      events: matched.slice(0, limit),
      timeZone: 'UTC'
    };
  }

  async get(eventId: string): Promise<CalendarEventV1> {
    const evt = this.events.get(eventId);
    if (!evt) {
      throw new Error(`Calendar event '${eventId}' not found.`);
    }
    return evt;
  }

  async create(
    input: CalendarCreateEventInput
  ): Promise<CalendarEventV1 & { conflicts?: CalendarEventV1[] }> {
    const newStartMs = new Date(input.start).getTime();
    const newEndMs = new Date(input.end).getTime();

    if (isNaN(newStartMs) || isNaN(newEndMs) || newEndMs <= newStartMs) {
      throw new Error("Invalid event start or end time: 'end' must be strictly after 'start'.");
    }

    // Detect overlapping commitments
    const conflicts = Array.from(this.events.values()).filter((e) => {
      const eStartMs = new Date(e.start).getTime();
      const eEndMs = new Date(e.end).getTime();
      return newStartMs < eEndMs && newEndMs > eStartMs;
    });

    const id = `evt-${this.nextEventId++}`;
    const newEvent: CalendarEventV1 = {
      id,
      summary: input.summary,
      description: input.description,
      start: input.start,
      end: input.end,
      location: input.location,
      attendees: input.attendees,
      htmlLink: `https://calendar.google.com/calendar/event?eid=${id}`
    };

    this.events.set(id, newEvent);

    return {
      ...newEvent,
      ...(conflicts.length > 0 ? { conflicts } : {})
    };
  }

  async update(input: CalendarUpdateEventInput): Promise<CalendarEventV1> {
    const existing = await this.get(input.eventId);

    const updated: CalendarEventV1 = {
      ...existing,
      summary: input.summary ?? existing.summary,
      description: input.description ?? existing.description,
      start: input.start ?? existing.start,
      end: input.end ?? existing.end,
      location: input.location ?? existing.location
    };

    const startMs = new Date(updated.start).getTime();
    const endMs = new Date(updated.end).getTime();
    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
      throw new Error("Invalid updated event times: 'end' must be strictly after 'start'.");
    }

    this.events.set(input.eventId, updated);
    return updated;
  }

  async delete(input: CalendarDeleteEventInput): Promise<{ deleted: boolean; eventId: string }> {
    const exists = this.events.has(input.eventId);
    if (!exists) {
      throw new Error(`Cannot delete: Calendar event '${input.eventId}' not found.`);
    }
    this.events.delete(input.eventId);
    return { deleted: true, eventId: input.eventId };
  }
}

// -----------------------------------------------------------------------------
// Tool Definitions
// -----------------------------------------------------------------------------

export function createCalendarListToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_LIST_TOOL_ID,
    name: 'Calendar List Events',
    description: "List scheduled events within a date range in the owner's primary calendar.",
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        timeMin: { type: 'string', description: 'ISO 8601 lower bound for event start time.' },
        timeMax: { type: 'string', description: 'ISO 8601 upper bound for event start time.' },
        maxResults: { type: 'number', description: 'Maximum events to return (1-50).' }
      },
      required: []
    },
    outputDescription: 'List of calendar events with times, summaries, and locations.',
    timeoutMs: 5_000
  });
}

export function createCalendarGetToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_GET_TOOL_ID,
    name: 'Calendar Get Event',
    description: 'Retrieve details of a specific calendar event by ID.',
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Unique calendar event identifier.' }
      },
      required: ['eventId']
    },
    outputDescription: 'Full event details.',
    timeoutMs: 5_000
  });
}

export function createCalendarCreateToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_CREATE_TOOL_ID,
    name: 'Calendar Create Event',
    description:
      'Schedule a new event on the owner calendar. Requires exact JIT owner approval with conflict preview.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title or summary.' },
        start: { type: 'string', description: 'ISO 8601 start timestamp.' },
        end: { type: 'string', description: 'ISO 8601 end timestamp.' },
        description: { type: 'string', description: 'Optional detailed description.' },
        location: { type: 'string', description: 'Optional meeting location or link.' },
        attendees: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional attendee email addresses.'
        }
      },
      required: ['summary', 'start', 'end']
    },
    outputDescription: 'Created event details with calendar link and any schedule conflicts.',
    timeoutMs: 5_000
  });
}

export function createCalendarUpdateToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_UPDATE_TOOL_ID,
    name: 'Calendar Update Event',
    description: 'Modify an existing calendar event. Requires exact JIT owner approval.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'ID of the event to modify.' },
        summary: { type: 'string', description: 'New event summary.' },
        start: { type: 'string', description: 'New ISO 8601 start timestamp.' },
        end: { type: 'string', description: 'New ISO 8601 end timestamp.' },
        description: { type: 'string', description: 'New event description.' },
        location: { type: 'string', description: 'New location.' }
      },
      required: ['eventId']
    },
    outputDescription: 'Updated event details.',
    timeoutMs: 5_000
  });
}

export function createCalendarDeleteToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_DELETE_TOOL_ID,
    name: 'Calendar Delete Event',
    description: 'Remove an event from the calendar. Requires exact JIT owner approval.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'ID of the event to delete.' }
      },
      required: ['eventId']
    },
    outputDescription: 'Confirmation of deletion.',
    timeoutMs: 5_000
  });
}

export function createCalendarPurgeToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALENDAR_PURGE_TOOL_ID,
    name: 'Calendar Purge',
    description: 'Bulk deletion of calendar events. Strictly BLOCKED by Phase 7 security policy.',
    riskClassification: 'BLOCKED',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    },
    outputDescription: 'Blocked by policy.',
    timeoutMs: 1_000
  });
}

// -----------------------------------------------------------------------------
// Implementations
// -----------------------------------------------------------------------------

export function createCalendarListImplementation(provider: CalendarProvider): ToolImplementation {
  return async (args) => {
    const timeMin = typeof args['timeMin'] === 'string' ? args['timeMin'] : undefined;
    const timeMax = typeof args['timeMax'] === 'string' ? args['timeMax'] : undefined;
    const maxResults = typeof args['maxResults'] === 'number' ? args['maxResults'] : undefined;

    return (await provider.list({ timeMin, timeMax, maxResults })) as unknown as Record<
      string,
      unknown
    >;
  };
}

export function createCalendarGetImplementation(provider: CalendarProvider): ToolImplementation {
  return async (args) => {
    const eventId = args['eventId'];
    if (typeof eventId !== 'string' || eventId.trim().length === 0) {
      throw new Error("calendar.get requires a non-empty 'eventId' string argument.");
    }
    return (await provider.get(eventId)) as unknown as Record<string, unknown>;
  };
}

export function createCalendarCreateImplementation(provider: CalendarProvider): ToolImplementation {
  return async (args) => {
    const summary = args['summary'];
    if (typeof summary !== 'string' || summary.trim().length === 0) {
      throw new Error("calendar.create requires a 'summary' string.");
    }
    const start = args['start'];
    if (typeof start !== 'string') {
      throw new Error("calendar.create requires a 'start' ISO timestamp string.");
    }
    const end = args['end'];
    if (typeof end !== 'string') {
      throw new Error("calendar.create requires an 'end' ISO timestamp string.");
    }
    const description = typeof args['description'] === 'string' ? args['description'] : undefined;
    const location = typeof args['location'] === 'string' ? args['location'] : undefined;
    const attendees = Array.isArray(args['attendees'])
      ? (args['attendees'] as string[])
      : undefined;

    return (await provider.create({
      summary,
      start,
      end,
      description,
      location,
      attendees
    })) as unknown as Record<string, unknown>;
  };
}

export function createCalendarUpdateImplementation(provider: CalendarProvider): ToolImplementation {
  return async (args) => {
    const eventId = args['eventId'];
    if (typeof eventId !== 'string' || eventId.trim().length === 0) {
      throw new Error("calendar.update requires a non-empty 'eventId' string.");
    }
    const summary = typeof args['summary'] === 'string' ? args['summary'] : undefined;
    const start = typeof args['start'] === 'string' ? args['start'] : undefined;
    const end = typeof args['end'] === 'string' ? args['end'] : undefined;
    const description = typeof args['description'] === 'string' ? args['description'] : undefined;
    const location = typeof args['location'] === 'string' ? args['location'] : undefined;

    return (await provider.update({
      eventId,
      summary,
      start,
      end,
      description,
      location
    })) as unknown as Record<string, unknown>;
  };
}

export function createCalendarDeleteImplementation(provider: CalendarProvider): ToolImplementation {
  return async (args) => {
    const eventId = args['eventId'];
    if (typeof eventId !== 'string' || eventId.trim().length === 0) {
      throw new Error("calendar.delete requires a non-empty 'eventId' string.");
    }
    return (await provider.delete({ eventId })) as unknown as Record<string, unknown>;
  };
}

export const calendarPurgeImplementation: ToolImplementation = async () => {
  throw new Error('calendar.purge is strictly BLOCKED by Phase 7 security policy.');
};
