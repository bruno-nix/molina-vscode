/** Tests for dates.ts, ics.ts, calendar.ts and appconfig.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, isDate, isTime, prettyDay, weekStart, weekday } from './dates';
import { occurrences, parseIcs, parseRule } from './ics';
import { between, expandIcs, fromLocal } from './calendar';
import { parseDataDir } from './appconfig';

const SAMPLE = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Rust class\\, room 4\r\nDTSTART:20261130T090000\r\nDTEND:20261130T103000\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20261225\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Study group with a very long\r\n  title\r\nDTSTART;TZID=Europe/Paris:20261201T180000\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';

test('dates: add days, weekdays and friendly names', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(weekday('2026-11-29'), 0);
  assert.equal(weekStart('2026-12-02'), '2026-11-29');
  assert.equal(prettyDay('2026-11-30'), 'Mon 30 Nov');
  assert.ok(isDate('2026-12-31'));
  assert.ok(!isDate('2026-02-31'));
  assert.ok(isTime('') && isTime('09:30') && !isTime('24:00') && !isTime('9:30'));
});

test('ics: reads titles, times, all-day events and folded lines', () => {
  const events = parseIcs(SAMPLE);
  assert.equal(events.length, 3);
  assert.equal(events[0].title, 'Rust class, room 4');
  assert.deepEqual([events[0].day, events[0].start, events[0].end], ['2026-11-30', '09:00', '10:30']);
  assert.equal(events[1].start, '');
  assert.equal(events[2].title, 'Study group with a very long title');
});

test('ics: weekly repeat with count and chosen days', () => {
  assert.deepEqual(occurrences(parseIcs(SAMPLE)[2], '2027-12-31'), ['2026-12-01', '2026-12-08', '2026-12-15']);
  const rule = parseRule('FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261207');
  assert.ok(rule);
  const ev = { title: 'x', day: '2026-11-30', start: '', end: '', utc: false, rule };
  assert.deepEqual(occurrences(ev, '2027-01-01'), ['2026-11-30', '2026-12-02', '2026-12-07']);
  assert.equal(parseRule('FREQ=MONTHLY'), null);
});

test('calendar: expands, filters and sorts', () => {
  const imported = expandIcs(parseIcs(SAMPLE), '2026-11-29');
  const mine = fromLocal([{ id: 'a', title: 'Mine', day: '2026-12-01', start: '08:00', end: '' }]);
  const list = between([...imported, ...mine], '2026-12-01', '2026-12-01');
  assert.deepEqual(list.map((e) => e.title), ['Mine', 'Study group with a very long title']);
});

test('appconfig: reads the data folder line', () => {
  assert.equal(parseDataDir('# c\n\ndata_dir=/home/me/Documents/Molina\n'), '/home/me/Documents/Molina');
  assert.equal(parseDataDir('data_dir=\n'), null);
  assert.equal(parseDataDir('# data_dir=/x'), null);
});
