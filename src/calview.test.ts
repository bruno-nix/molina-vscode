/** Tests for calview.ts and the capsule chart. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarHtml } from './calview';
import { capsuleBars } from './charts';
import { CalEvent } from './calendar';

const events: CalEvent[] = [
  { title: 'Rust <class>', day: '2026-12-01', start: '09:00', end: '10:30', kind: 'imported', id: '' },
  { title: 'Mine', day: '2026-12-02', start: '', end: '', kind: 'event', id: 'abc' },
];

test('calendar has both layouts, navigation and escaped titles', () => {
  const html = calendarHtml('2026-11-30', events, '2026-11-30');
  assert.ok(html.includes('cal-wide') && html.includes('cal-narrow'));
  assert.ok(html.includes('data-action="calPrev"') && html.includes('data-action="calNext"'));
  assert.ok(html.includes('Rust &lt;class&gt;'));
  assert.ok(html.includes('Nov 2026'));
});

test('only your own events can be deleted', () => {
  const html = calendarHtml('2026-11-30', events, '2026-11-30');
  assert.ok(html.includes('data-id="abc"'));
  assert.equal((html.match(/data-action="deleteEvent"/g) ?? []).length, 2); // once per layout
});

test('today is highlighted and the narrow list has 14 days', () => {
  const html = calendarHtml('2026-11-30', events, '2026-11-30');
  assert.ok(html.includes('dayhead now'));
  assert.equal((html.match(/class="daycard /g) ?? []).length, 14);
});

test('capsule bars: one per day, today darker', () => {
  const html = capsuleBars([0, 10, 20], ['Mo', 'Tu', 'We']);
  assert.equal((html.match(/cap-col/g) ?? []).length, 3);
  assert.ok(html.includes('cap-fill today'));
});
