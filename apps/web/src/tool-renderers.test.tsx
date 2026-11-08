import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CollapsibleDevJson,
  formatDateTime,
  formatTimeRange,
  HumanToolArgumentsCard,
  HumanToolResultCard,
  resolveCalendarUrl
} from './tool-renderers.js';

describe('tool-renderers', () => {
  afterEach(() => {
    cleanup();
  });
  describe('formatTimeRange', () => {
    it('formats a date and time range nicely', () => {
      const formatted = formatTimeRange(
        '2026-11-09T10:00:00.000Z',
        '2026-11-09T11:00:00.000Z'
      );
      expect(formatted).toContain('Nov 9, 2026');
      expect(formatted).toContain('•');
    });

    it('returns empty string if startStr is missing', () => {
      expect(formatTimeRange(undefined, undefined)).toBe('');
    });
  });

  describe('resolveCalendarUrl', () => {
    it('converts mock event urls with eid=evt- into safe date-based calendar URLs', () => {
      const url = resolveCalendarUrl(
        'https://calendar.google.com/calendar/event?eid=evt-200',
        '2026-11-09T10:00:00.000Z'
      );
      expect(url).toBe('https://calendar.google.com/calendar/r/day/2026/11/9');
    });

    it('preserves genuine Google Calendar event URLs', () => {
      const realGoogleUrl =
        'https://calendar.google.com/calendar/event?eid=YWJjZGVmZ2hpamsxMjM0NQ';
      expect(resolveCalendarUrl(realGoogleUrl, '2026-11-09T10:00:00.000Z')).toBe(realGoogleUrl);
    });

    it('falls back to Google Calendar root URL if no date provided', () => {
      expect(resolveCalendarUrl(undefined, undefined)).toBe(
        'https://calendar.google.com/calendar/r'
      );
    });
  });

  describe('HumanToolArgumentsCard', () => {
    it('renders executive proposed meeting parameters for calendar.create', () => {
      render(
        <HumanToolArgumentsCard
          toolId="calendar.create"
          args={{
            summary: 'Executive Standup',
            start: '2026-11-09T10:00:00.000Z',
            end: '2026-11-09T11:00:00.000Z',
            location: 'Boardroom A'
          }}
        />
      );

      expect(screen.getByText(/Proposed Meeting: Executive Standup/)).toBeTruthy();
      expect(screen.getByText('Schedule Request')).toBeTruthy();
      expect(screen.getByText(/Boardroom A/)).toBeTruthy();
      expect(screen.getByText(/Notification reminder enabled/)).toBeTruthy();
    });

    it('renders human search parameters for calendar.list', () => {
      render(
        <HumanToolArgumentsCard
          toolId="calendar.list"
          args={{
            timeMin: '2026-11-09T00:00:00.000Z',
            timeMax: '2026-11-09T23:59:59.000Z'
          }}
        />
      );

      expect(screen.getByText('🔍 Query Google Calendar')).toBeTruthy();
      expect(screen.getByText('Calendar Search')).toBeTruthy();
    });
  });

  describe('HumanToolResultCard', () => {
    it('renders executive meeting card for calendar.create result', () => {
      render(
        <HumanToolResultCard
          toolId="calendar.create"
          data={{
            summary: 'Product Roadmap Sync',
            start: '2026-11-09T10:00:00.000Z',
            end: '2026-11-09T11:00:00.000Z',
            htmlLink: 'https://calendar.google.com/event?id=123'
          }}
        />
      );

      expect(screen.getByText('📅 Product Roadmap Sync')).toBeTruthy();
      expect(screen.getByText('✓ Scheduled on Google Calendar')).toBeTruthy();
      expect(screen.getByText('Open in Google Calendar ↗')).toBeTruthy();
    });

    it('renders executive meeting list card for calendar.list result with events', () => {
      render(
        <HumanToolResultCard
          toolId="calendar.list"
          data={{
            events: [
              {
                summary: 'Design Review',
                start: '2026-11-09T10:00:00.000Z',
                end: '2026-11-09T11:00:00.000Z',
                htmlLink: 'https://calendar.google.com/event?id=evt-200'
              }
            ]
          }}
        />
      );

      expect(screen.getByText('📅 Google Calendar Meetings')).toBeTruthy();
      expect(screen.getByText('1 Meeting Found')).toBeTruthy();
      expect(screen.getByText('Design Review')).toBeTruthy();
      expect(screen.getByText('Open in Calendar ↗')).toBeTruthy();
    });

    it('renders empty calendar message when no events found', () => {
      render(
        <HumanToolResultCard
          toolId="calendar.list"
          data={{
            events: []
          }}
        />
      );

      expect(screen.getByText('📅 Google Calendar Meetings')).toBeTruthy();
      expect(screen.getByText('0 Meetings Found')).toBeTruthy();
      expect(
        screen.getByText('No meetings found on your calendar for this time period.')
      ).toBeTruthy();
    });

    it('renders error card when isSuccess is false', () => {
      render(
        <HumanToolResultCard
          toolId="calendar.create"
          isSuccess={false}
          errorMessage="Calendar API quota exceeded"
        />
      );

      expect(screen.getByText('❌ Action Failed')).toBeTruthy();
      expect(screen.getByText('Calendar API quota exceeded')).toBeTruthy();
    });
  });

  describe('CollapsibleDevJson', () => {
    it('renders collapsible details with raw json inside', () => {
      render(
        <CollapsibleDevJson
          label="Developer Details"
          data={{ foo: 'bar', count: 42 }}
        />
      );

      expect(screen.getByText('Developer Details')).toBeTruthy();
      expect(screen.getByText(/"foo": "bar"/)).toBeTruthy();
    });

    it('returns null if data is null or undefined', () => {
      const { container } = render(<CollapsibleDevJson data={undefined} />);
      expect(container.firstChild).toBeNull();
    });
  });
});
