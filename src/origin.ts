/**
 * origin.ts - the "brain" of the Molina extension.
 *
 * It has NO VS Code code inside, only plain functions, so it is easy to read
 * and easy to test. It answers two questions:
 *   1. When text is added to a file, did you TYPE it, PASTE it, or was it
 *      INSERTED all at once by something else (AI completion, an agent)?
 *   2. Which lines of a file came from which source?
 *
 * Honest limit: this raises the cost of cheating, it cannot prove it.
 * Someone can retype AI code by hand and it will look "typed".
 */

/** Where a line of code came from. */
export type Origin = 'typed' | 'pasted' | 'suspect';

/** A line's mark. `null` means "was already in the file before tracking". */
export type Mark = Origin | null;

/** What kind of change happened. 'rewrite' = existing text was reshaped. */
export type ChangeKind = Origin | 'rewrite';

/** Inserts shorter than this are normal typing (brackets, snippets, tab). */
export const DEFAULT_LARGE_INSERT = 40;

/** Pastes shorter than this are not worth tracking (a single word). */
const MIN_PASTE_LENGTH = 8;

/**
 * Decides what kind of change this is.
 *
 * @param text           the new text that was inserted ("" for a deletion)
 * @param replacedLength how many characters the change replaced
 * @param recentClipboard the last few things you copied
 * @param largeInsert    inserts at least this long are suspicious
 * @param isUndoRedo     true if the change came from undo or redo
 */
export function classifyChange(
  text: string,
  replacedLength: number,
  recentClipboard: string[],
  largeInsert: number = DEFAULT_LARGE_INSERT,
  isUndoRedo = false,
): ChangeKind {
  // Undo/redo only moves old text around. It is not new writing.
  if (isUndoRedo) return 'rewrite';
  // A deletion adds nothing.
  if (text.length === 0) return 'typed';
  // Enter, indentation and spaces are always typing.
  if (/^\s*$/.test(text)) return 'typed';
  // Text that equals something you copied = a paste.
  if (text.length >= MIN_PASTE_LENGTH && recentClipboard.includes(text)) return 'pasted';
  // Replacing text with something similar in size = a formatter or rename.
  if (replacedLength > 0 && replacedLength >= text.length * 0.5) return 'rewrite';
  // A big chunk that appeared at once but is not from your clipboard
  // usually means an inline completion or an agent wrote it.
  if (text.length >= largeInsert) return 'suspect';
  return 'typed';
}

/**
 * Updates the per-line marks after one change.
 * `lines[i]` is the mark of line i (0-based). The change replaced lines
 * startLine..endLine (inclusive) with `text`.
 * The array is changed in place.
 */
export function applyChange(
  lines: Mark[],
  startLine: number,
  endLine: number,
  text: string,
  kind: ChangeKind,
): void {
  // Make sure the array is long enough (safety).
  while (lines.length <= endLine) lines.push(null);

  const removed = endLine - startLine + 1;
  const added = text.split('\n').length; // how many lines the new text covers
  const first: Mark = lines[startLine] ?? null;

  let replacement: Mark[];
  if (text.length === 0) {
    // Deletion: one line remains and keeps its mark.
    replacement = [first];
  } else if (kind === 'rewrite') {
    // Reshaped text keeps the old marks when the line count is the same.
    replacement = added === removed ? lines.slice(startLine, endLine + 1) : new Array<Mark>(added).fill(first);
  } else if (kind === 'typed') {
    // Typing in an existing line does not take it over; new lines are yours.
    replacement = new Array<Mark>(added).fill('typed');
    replacement[0] = first ?? 'typed';
  } else {
    // Pasted or suspect: every touched line gets that mark.
    replacement = new Array<Mark>(added).fill(kind);
  }

  lines.splice(startLine, removed, ...replacement);
}

/**
 * Handles a whole file being replaced from outside (for example another tool
 * or `git checkout` rewrote it). Lines that changed are marked 'suspect'.
 * Returns the new marks.
 */
export function markExternal(oldMarks: Mark[], oldText: string, newText: string): Mark[] {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');

  // Count lines that are equal at the top (prefix) and at the bottom (suffix).
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const changed = newLines.length - prefix - suffix;
  const top = oldMarks.slice(0, prefix);
  const bottom = oldMarks.slice(oldLines.length - suffix);
  const middle = new Array<Mark>(Math.max(changed, 0)).fill('suspect');
  return [...top, ...middle, ...bottom];
}

/** A run of lines with the same origin. Line numbers start at 1. */
export interface Segment {
  path: string;
  start: number;
  end: number;
  origin: Origin;
}

/**
 * Turns per-line marks into segments for the report.
 * Blank lines never count and never break a segment.
 */
export function segmentsFromLines(path: string, lines: Mark[], isBlank: (index: number) => boolean): Segment[] {
  const segments: Segment[] = [];
  let current: Segment | null = null;

  for (let i = 0; i < lines.length; i++) {
    if (isBlank(i)) continue;
    const mark = lines[i];
    if (mark === null) {
      current = null; // unmarked line ends the run
      continue;
    }
    if (current && current.origin === mark) {
      current.end = i + 1;
    } else {
      current = { path, start: i + 1, end: i + 1, origin: mark };
      segments.push(current);
    }
  }
  return segments;
}

/** Counts of non-blank lines per origin. */
export interface Totals {
  typed: number;
  pasted: number;
  suspect: number;
}

/** Adds up lines per origin (blank lines are ignored). */
export function countLines(lines: Mark[], isBlank: (index: number) => boolean): Totals {
  const totals: Totals = { typed: 0, pasted: 0, suspect: 0 };
  lines.forEach((mark, i) => {
    if (mark !== null && !isBlank(i)) totals[mark]++;
  });
  return totals;
}

/** Percent of marked lines you typed (100 when nothing is marked). */
export function typedPercent(t: Totals): number {
  const all = t.typed + t.pasted + t.suspect;
  return all === 0 ? 100 : Math.round((t.typed * 100) / all);
}
