/**
 * ics.ts - reads calendar files (.ics).
 *
 * Google Calendar, Outlook and others can share a calendar as a link
 * ("secret address in iCal format"). This turns that text into events.
 * Supported: title, start, end, all-day, simple daily/weekly repeats.
 * Not supported: monthly/yearly repeats and time zone names (shown as written).
 */

import { addDays, dayNumber, fromNumber, weekday } from './dates';

export interface Rule {
  weekly: boolean;
  interval: number;
  days: number[]; // weekdays for weekly rules, 0 = Sunday; empty = same as start
  until: string | null;
  count: number | null;
}

export interface IcsEvent {
  title: string;
  day: string;
  start: string; // HH:MM or "" for all-day
  end: string;
  utc: boolean;  // times end with Z and must be converted to local time
  rule: Rule | null;
}

/** Joins "folded" lines (a line starting with a space continues the last one). */
function unfold(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && lines.length > 0) lines[lines.length - 1] += raw.slice(1);
    else lines.push(raw);
  }
  return lines;
}

/** Removes calendar text escapes. */
function unescapeText(text: string): string {
  return text.replace(/\\[nN]/g, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

/** "20261129T090000Z" -> { day, time, utc }. */
function parseValue(value: string): { day: string; time: string; utc: boolean } | null {
  let v = value.trim();
  const utc = v.endsWith('Z');
  v = v.replace(/Z$/, '');
  const [date, time = ''] = v.split('T');
  if (!/^\d{8}$/.test(date)) return null;
  return {
    day: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
    time: time.length >= 4 ? `${time.slice(0, 2)}:${time.slice(2, 4)}` : '',
    utc,
  };
}

/** Reads "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261231". */
export function parseRule(text: string): Rule | null {
  let freq = '';
  const rule: Rule = { weekly: false, interval: 1, days: [], until: null, count: null };
  for (const part of text.split(';')) {
    const [key, value = ''] = part.split('=');
    if (key === 'FREQ') freq = value;
    else if (key === 'INTERVAL') rule.interval = Math.max(1, parseInt(value, 10) || 1);
    else if (key === 'COUNT') rule.count = parseInt(value, 10) || null;
    else if (key === 'UNTIL') rule.until = parseValue(value)?.day ?? null;
    else if (key === 'BYDAY') {
      rule.days = value.split(',').map((d) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(d.slice(-2))).filter((n) => n >= 0);
    }
  }
  if (freq === 'DAILY') return rule;
  if (freq === 'WEEKLY') return { ...rule, weekly: true };
  return null; // monthly/yearly repeats are not supported
}

/** Reads all events from calendar text. */
export function parseIcs(text: string): IcsEvent[] {
  const events: IcsEvent[] = [];
  let current: IcsEvent | null = null;
  let endSeen = false;

  for (const line of unfold(text)) {
    const l = line.trimEnd();
    if (l === 'BEGIN:VEVENT') {
      current = { title: '', day: '', start: '', end: '', utc: false, rule: null };
      endSeen = false;
    } else if (l === 'END:VEVENT') {
      if (current && current.day) {
        if (!current.title) current.title = '(no title)';
        if (!endSeen) current.end = '';
        events.push(current);
      }
      current = null;
    } else if (current) {
      const colon = l.indexOf(':');
      if (colon < 0) continue;
      const name = l.slice(0, colon).split(';')[0];
      const value = l.slice(colon + 1);
      if (name === 'SUMMARY') current.title = unescapeText(value);
      else if (name === 'DTSTART') {
        const v = parseValue(value);
        if (v) Object.assign(current, { day: v.day, start: v.time, utc: v.utc });
      } else if (name === 'DTEND') {
        const v = parseValue(value);
        if (v) {
          current.end = v.time;
          endSeen = true;
        }
      } else if (name === 'RRULE') current.rule = parseRule(value);
    }
  }
  return events;
}

/** All the days an event happens on, up to `horizon`. */
export function occurrences(ev: IcsEvent, horizon: string): string[] {
  const rule = ev.rule;
  if (!rule) return [ev.day];
  const first = dayNumber(ev.day);
  const limit = dayNumber(horizon);
  if (Number.isNaN(first) || Number.isNaN(limit)) return [ev.day];

  const until = Math.min(rule.until ? dayNumber(rule.until) : Infinity, limit);
  const startWeek = first - weekday(ev.day);
  const days: string[] = [];
  for (let n = first; n <= until && days.length < 400; n++) {
    const date = fromNumber(n);
    let hit: boolean;
    if (rule.weekly) {
      const wanted = rule.days.length > 0 ? rule.days : [weekday(ev.day)];
      hit = Math.floor((n - startWeek) / 7) % rule.interval === 0 && wanted.includes(weekday(date));
    } else {
      hit = (n - first) % rule.interval === 0;
    }
    if (hit) {
      days.push(date);
      if (rule.count !== null && days.length >= rule.count) break;
    }
  }
  return days.length > 0 ? days : [ev.day];
}

/** Converts a UTC time ("2026-11-30", "09:00") to local day and time. */
export function utcToLocal(day: string, time: string): { day: string; time: string } {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi));
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

/** Convenience: shift a date by days (re-exported for the calendar). */
export const shiftDay = addDays;
