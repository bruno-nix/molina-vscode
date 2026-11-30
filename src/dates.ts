/**
 * dates.ts - simple calendar maths on "YYYY-MM-DD" texts.
 * Everything uses UTC day numbers, so time zones never change the answer.
 */

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-29" -> days since 1970-01-01 (or NaN if it is not a date). */
export function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return NaN;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** Day number -> "2026-11-29". */
export function fromNumber(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

/** Adds (or subtracts) days. */
export function addDays(date: string, days: number): string {
  return fromNumber(dayNumber(date) + days);
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekday(date: string): number {
  return (((dayNumber(date) + 4) % 7) + 7) % 7;
}

/** The Sunday that starts the week containing `date`. */
export function weekStart(date: string): string {
  return addDays(date, -weekday(date));
}

/** Today's date in the computer's own time zone. */
export function todayLocal(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "2026-11-30" -> "Mon 30 Nov". */
export function prettyDay(date: string): string {
  if (Number.isNaN(dayNumber(date))) return date;
  const month = Number(date.slice(5, 7));
  return `${WEEKDAYS[weekday(date)].slice(0, 3)} ${Number(date.slice(8, 10))} ${MONTHS[month - 1]}`;
}

/** Is this a real date text? */
export function isDate(text: string): boolean {
  return !Number.isNaN(dayNumber(text)) && fromNumber(dayNumber(text)) === text;
}

/** Is this "HH:MM" (or empty)? */
export function isTime(text: string): boolean {
  return text === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
}
