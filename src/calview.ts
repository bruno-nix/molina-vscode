/**
 * calview.ts - draws the calendar as HTML.
 *
 * Two layouts are written at once and CSS picks one by width:
 *   - WIDE (big panel): a week with one column per day.
 *   - NARROW (side bar / phone-like): a list of coloured day cards.
 * Pure functions, so they are easy to test.
 */

import { esc } from './charts';
import { CalEvent } from './calendar';
import { addDays, MONTHS, WEEKDAYS, weekStart, weekday } from './dates';
import { icon } from './icons';

/** One coloured event box. Your own events get a delete button. */
function chip(e: CalEvent): string {
  const time = e.start ? (e.end ? `${e.start} - ${e.end}` : e.start) : '';
  const remove = e.id
    ? `<button class="chip-x" title="Delete" data-action="deleteEvent" data-id="${esc(e.id)}">${icon('close', 12)}</button>`
    : '';
  return `<div class="chip chip-${esc(e.kind)}"><div><b>${esc(e.title)}</b>${time ? `<small>${esc(time)}</small>` : ''}</div>${remove}</div>`;
}

/** The calendar page body. `anchor` is the date being looked at. */
export function calendarHtml(anchor: string, events: CalEvent[], today: string): string {
  const month = Number(anchor.slice(5, 7));
  const title = `${MONTHS[month - 1]} ${anchor.slice(0, 4)}`;

  // WIDE: one week.
  const start = weekStart(anchor);
  let heads = '';
  let cols = '';
  for (let i = 0; i < 7; i++) {
    const day = addDays(start, i);
    heads += `<div class="dayhead${day === today ? ' now' : ''}"><small>${WEEKDAYS[i].slice(0, 3)}</small><b>${Number(day.slice(8, 10))}</b></div>`;
    cols += `<div class="daycol">${events.filter((e) => e.day === day).map(chip).join('')}</div>`;
  }

  // NARROW: 14 coloured day cards.
  const palette = ['day-a', 'day-b', 'day-c', 'day-d'];
  let cards = '';
  for (let i = 0; i < 14; i++) {
    const day = addDays(anchor, i);
    const list = events.filter((e) => e.day === day);
    cards += `<div class="daycard ${palette[i % 4]}">
      <div class="dc-date"><small>${WEEKDAYS[weekday(day)]}</small><b>${Number(day.slice(8, 10))}</b><span>${MONTHS[Number(day.slice(5, 7)) - 1].toUpperCase()}</span></div>
      <div class="dc-items">${list.length ? list.map(chip).join('') : '<small class="muted">Nothing planned</small>'}</div></div>`;
  }

  return `
  <section class="card">
    <div class="cal-head">
      <h3>${esc(title)}</h3>
      <div class="cal-nav">
        <button class="icon-btn" data-action="calPrev" title="Earlier">${icon('left', 16)}</button>
        <button class="btn small" data-action="calToday">Today</button>
        <button class="icon-btn" data-action="calNext" title="Later">${icon('right', 16)}</button>
      </div>
    </div>
    <div class="cal-wide"><div class="wk-head">${heads}</div><div class="wk-cols">${cols}</div></div>
    <div class="cal-narrow">${cards}</div>
    <div class="legend">
      <span><i class="dot chip-event"></i>Yours</span><span><i class="dot chip-imported"></i>Linked</span>
      <span><i class="dot chip-task"></i>Molina tasks</span><span><i class="dot chip-study"></i>Study</span>
    </div>
  </section>`;
}
