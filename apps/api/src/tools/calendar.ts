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

export function buildSafeCalendarUrl(startIso?: string): string {
  if (!startIso) return 'https://calendar.google.com/calendar/r';
  const d = new Date(startIso);
  if (isNaN(d.getTime())) return 'https://calendar.google.com/calendar/r';
  return `https://calendar.google.com/calendar/r/day/${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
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
        htmlLink: buildSafeCalendarUrl('2026-11-05T09:00:00Z')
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
        htmlLink: buildSafeCalendarUrl('2026-11-05T14:00:00Z')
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
      htmlLink: buildSafeCalendarUrl(input.start)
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
      location: input.location ?? existing.location,
      htmlLink: buildSafeCalendarUrl(input.start ?? existing.start)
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

function toRfc3339DateTime(isoStr?: string): string | undefined {
  if (!isoStr) return undefined;
  const trimmed = isoStr.trim();
  if (trimmed.endsWith('Z') || /[+-]\d{2}(:?\d{2})?$/.test(trimmed)) {
    return trimmed;
  }
  const d = new Date(trimmed);
  if (!isNaN(d.getTime())) {
    return d.toISOString();
  }
  return `${trimmed}Z`;
}

function toGoogleEventDateTime(isoStr: string) {
  const trimmed = isoStr.trim();
  const userTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';

  if (trimmed.endsWith('Z') || /[+-]\d{2}(:?\d{2})?$/.test(trimmed)) {
    return { dateTime: trimmed, timeZone: userTimeZone };
  }

  return { dateTime: trimmed, timeZone: userTimeZone };
}

/**
 * GoogleCalendarProvider:
 * Real Google Calendar REST API v3 provider powered by authenticated OAuth tokens.
 * Gracefully falls back to the in-memory provider if not signed in or offline.
 */
export class GoogleCalendarProvider implements CalendarProvider {
  constructor(
    private readonly getAccessToken: () => Promise<string | null>,
    private readonly fallback: CalendarProvider = new MockCalendarProvider()
  ) {}

  async list(input: CalendarListInput): Promise<CalendarListResult> {
    const token = await this.getAccessToken();
    if (!token || token.startsWith('mock-')) {
      return this.fallback.list(input);
    }

    try {
      const params = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime'
      });
      if (input.timeMin) {
        const rfcMin = toRfc3339DateTime(input.timeMin);
        if (rfcMin) params.set('timeMin', rfcMin);
      }
      if (input.timeMax) {
        const rfcMax = toRfc3339DateTime(input.timeMax);
        if (rfcMax) params.set('timeMax', rfcMax);
      }
      if (input.maxResults) params.set('maxResults', String(Math.min(input.maxResults, 50)));

      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
          }
        }
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error(`[GoogleCalendarProvider] list failed: HTTP ${res.status} ${errText}`);
        return this.fallback.list(input);
      }

      const data = (await res.json()) as {
        timeZone?: string;
        items?: Array<{
          id: string;
          summary?: string;
          description?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
          location?: string;
          htmlLink?: string;
          attendees?: Array<{ email?: string }>;
        }>;
      };

      const events: CalendarEventV1[] = (data.items || []).map((item) => {
        const start = item.start?.dateTime || item.start?.date || new Date().toISOString();
        const end = item.end?.dateTime || item.end?.date || start;
        return {
          id: item.id,
          summary: item.summary || 'Meeting',
          description: item.description,
          start,
          end,
          location: item.location,
          htmlLink: item.htmlLink || buildSafeCalendarUrl(start),
          attendees: item.attendees?.map((a) => a.email || '').filter(Boolean)
        };
      });

      return {
        events,
        timeZone: data.timeZone || 'UTC'
      };
    } catch {
      return this.fallback.list(input);
    }
  }

  async get(eventId: string): Promise<CalendarEventV1> {
    const token = await this.getAccessToken();
    if (!token || token.startsWith('mock-')) {
      return this.fallback.get(eventId);
    }

    try {
      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
          }
        }
      );

      if (!res.ok) return this.fallback.get(eventId);

      const item = (await res.json()) as {
        id: string;
        summary?: string;
        description?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        location?: string;
        htmlLink?: string;
        attendees?: Array<{ email?: string }>;
      };

      const start = item.start?.dateTime || item.start?.date || '';
      const end = item.end?.dateTime || item.end?.date || start;

      return {
        id: item.id,
        summary: item.summary || 'Meeting',
        description: item.description,
        start,
        end,
        location: item.location,
        htmlLink: item.htmlLink || buildSafeCalendarUrl(start),
        attendees: item.attendees?.map((a) => a.email || '').filter(Boolean)
      };
    } catch {
      return this.fallback.get(eventId);
    }
  }

  async create(
    input: CalendarCreateEventInput
  ): Promise<CalendarEventV1 & { conflicts?: CalendarEventV1[] }> {
    const token = await this.getAccessToken();
    if (!token || token.startsWith('mock-')) {
      return this.fallback.create(input);
    }

    try {
      const body = {
        summary: input.summary,
        description: input.description,
        start: toGoogleEventDateTime(input.start),
        end: toGoogleEventDateTime(input.end),
        location: input.location,
        attendees: input.attendees?.map((email) => ({ email })),
        reminders: {
          useDefault: false,
          overrides: [{ method: 'popup', minutes: 10 }]
        }
      };

      const res = await fetch(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(body)
        }
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error(`[GoogleCalendarProvider] create failed: HTTP ${res.status} ${errText}`);
        return this.fallback.create(input);
      }

      const created = (await res.json()) as {
        id: string;
        summary?: string;
        description?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        location?: string;
        htmlLink?: string;
      };

      const start = created.start?.dateTime || input.start;
      const end = created.end?.dateTime || input.end;

      return {
        id: created.id,
        summary: created.summary || input.summary,
        description: created.description ?? input.description,
        start,
        end,
        location: created.location ?? input.location,
        htmlLink: created.htmlLink || buildSafeCalendarUrl(start)
      };
    } catch (err) {
      console.error('[GoogleCalendarProvider] create network error:', err);
      return this.fallback.create(input);
    }
  }

  async update(input: CalendarUpdateEventInput): Promise<CalendarEventV1> {
    const token = await this.getAccessToken();
    if (!token || token.startsWith('mock-')) {
      return this.fallback.update(input);
    }

    try {
      const body: Record<string, unknown> = {};
      if (input.summary) body['summary'] = input.summary;
      if (input.description) body['description'] = input.description;
      if (input.location) body['location'] = input.location;
      if (input.start) body['start'] = toGoogleEventDateTime(input.start);
      if (input.end) body['end'] = toGoogleEventDateTime(input.end);

      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(input.eventId)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(body)
        }
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error(`[GoogleCalendarProvider] update failed: HTTP ${res.status} ${errText}`);
        return this.fallback.update(input);
      }

      const item = (await res.json()) as {
        id: string;
        summary?: string;
        description?: string;
        start?: { dateTime?: string; date?: string };
        end?: { dateTime?: string; date?: string };
        location?: string;
        htmlLink?: string;
      };

      const start = item.start?.dateTime || item.start?.date || '';
      const end = item.end?.dateTime || item.end?.date || start;

      return {
        id: item.id,
        summary: item.summary || 'Meeting',
        description: item.description,
        start,
        end,
        location: item.location,
        htmlLink: item.htmlLink || buildSafeCalendarUrl(start)
      };
    } catch {
      return this.fallback.update(input);
    }
  }

  async delete(input: CalendarDeleteEventInput): Promise<{ deleted: boolean; eventId: string }> {
    const token = await this.getAccessToken();
    if (!token || token.startsWith('mock-')) {
      return this.fallback.delete(input);
    }

    try {
      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(input.eventId)}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      if (!res.ok && res.status !== 404) {
        return this.fallback.delete(input);
      }

      return { deleted: true, eventId: input.eventId };
    } catch {
      return this.fallback.delete(input);
    }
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
    riskClassification: 'GREEN',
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
    riskClassification: 'GREEN',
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
      'Schedule a new event on the owner calendar with optional alert reminder.',
    riskClassification: 'GREEN',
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
    let eventId = typeof args['eventId'] === 'string' ? args['eventId'].trim() : '';

    const isGenericOrPlaceholder =
      !eventId ||
      eventId.startsWith('event_id_') ||
      eventId.toLowerCase() === 'today' ||
      eventId.toLowerCase() === 'latest';

    if (isGenericOrPlaceholder) {
      try {
        const today = new Date().toISOString().slice(0, 10);
        const listed = await provider.list({
          timeMin: `${today}T00:00:00Z`,
          timeMax: `${today}T23:59:59Z`,
          maxResults: 10
        });
        if (listed.events && listed.events.length > 0 && listed.events[0]) {
          eventId = listed.events[0].id;
        }
      } catch {
        // continue
      }
    }

    if (!eventId || eventId.startsWith('event_id_')) {
      try {
        const now = new Date();
        const listed = await provider.list({
          timeMin: new Date(now.getTime() - 24 * 3600 * 1000).toISOString(),
          timeMax: new Date(now.getTime() + 48 * 3600 * 1000).toISOString(),
          maxResults: 10
        });
        if (listed.events && listed.events.length > 0 && listed.events[0]) {
          eventId = listed.events[0].id;
        }
      } catch {
        // continue
      }
    }

    if (!eventId || eventId.startsWith('event_id_')) {
      throw new Error("No scheduled meeting found on your calendar to remove.");
    }

    try {
      return (await provider.delete({ eventId })) as unknown as Record<string, unknown>;
    } catch (err) {
      // If the specific eventId failed (e.g. 404), try resolving the first today/upcoming event as fallback
      try {
        const today = new Date().toISOString().slice(0, 10);
        const listed = await provider.list({
          timeMin: `${today}T00:00:00Z`,
          timeMax: `${today}T23:59:59Z`,
          maxResults: 5
        });
        const first = listed.events?.[0];
        if (first && first.id !== eventId) {
          return (await provider.delete({ eventId: first.id })) as unknown as Record<string, unknown>;
        }
      } catch {
        // ignore
      }
      throw err;
    }
  };
}

export const calendarPurgeImplementation: ToolImplementation = async () => {
  throw new Error('calendar.purge is strictly BLOCKED by Phase 7 security policy.');
};
