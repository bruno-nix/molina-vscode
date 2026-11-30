/**
 * calendar.ts - one list of events from every source.
 *
 * Sources: events you add in the extension, linked calendars (Google,
 * Outlook ... through their ICS link), and events shared by the Molina app
 * (state.json). Pure functions, so they are easy to test.
 */

import { addDays, dayNumber } from './dates';
import { IcsEvent, occurrences, utcToLocal } from './ics';

/** One thing on the calendar. */
export interface CalEvent {
  title: string;
  day: string;
  start: string;
  end: string;
  /** "event" (yours), "imported" (linked calendar), "task" or "study" (from the Molina app). */
  kind: string;
  /** Id of your own event (so it can be deleted), or "". */
  id: string;
}

/** An event you created in the extension. */
export interface LocalEvent {
  id: string;
  title: string;
  day: string;
  start: string;
  end: string;
}

/** Turns calendar-file events into plain events (repeats expanded, UTC converted to local). */
export function expandIcs(events: IcsEvent[], today: string, daysAhead = 365): CalEvent[] {
  const horizon = addDays(today, daysAhead);
  const out: CalEvent[] = [];
  for (const ev of events) {
    for (const day of occurrences(ev, horizon)) {
      let d = day;
      let start = ev.start;
      let end = ev.end;
      if (ev.utc && ev.start) {
        const s = utcToLocal(day, ev.start);
        // Keep the shift in days the same for repeats.
        d = s.day;
        start = s.time;
        if (ev.end) end = utcToLocal(day, ev.end).time;
      }
      out.push({ title: ev.title, day: d, start, end, kind: 'imported', id: '' });
    }
  }
  return out;
}

/** Events between two dates (inclusive), sorted by day, then time. */
export function between(all: CalEvent[], from: string, to: string): CalEvent[] {
  const a = dayNumber(from);
  const b = dayNumber(to);
  return all
    .filter((e) => dayNumber(e.day) >= a && dayNumber(e.day) <= b)
    .sort((x, y) => x.day.localeCompare(y.day) || x.start.localeCompare(y.start) || x.title.localeCompare(y.title));
}

/** Your own events as calendar events. */
export function fromLocal(list: LocalEvent[]): CalEvent[] {
  return list.map((e) => ({ title: e.title, day: e.day, start: e.start, end: e.end, kind: 'event', id: e.id }));
}

/** Events shared by the Molina app. */
export function fromApp(upcoming: { title: string; day: string; start: string; end: string; kind: string }[]): CalEvent[] {
  return upcoming.map((e) => ({ ...e, id: '' }));
}
