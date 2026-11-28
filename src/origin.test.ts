/**
 * origin.test.ts - tests for origin.ts.
 * Run them with: npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyChange, classifyChange, countLines, markExternal, segmentsFromLines, typedPercent, Mark,
} from './origin';

const never = () => false;

test('typing a letter is typed', () => {
  assert.equal(classifyChange('a', 0, []), 'typed');
});

test('Enter and indentation are typed', () => {
  assert.equal(classifyChange('\n    ', 0, []), 'typed');
});

test('text equal to the clipboard is pasted', () => {
  const copied = 'def add(a, b):\n    return a + b';
  assert.equal(classifyChange(copied, 0, [copied]), 'pasted');
});

test('a big insert not from the clipboard is suspect', () => {
  assert.equal(classifyChange('x'.repeat(80), 0, []), 'suspect');
});

test('a formatter-like rewrite is not suspect', () => {
  assert.equal(classifyChange('x'.repeat(80), 78, []), 'rewrite');
});

test('undo is a rewrite', () => {
  assert.equal(classifyChange('x'.repeat(80), 0, [], 40, true), 'rewrite');
});

test('a pasted block marks every line it covers', () => {
  const lines: Mark[] = [null, null, null];
  applyChange(lines, 1, 1, 'a\nb\nc', 'pasted');
  assert.deepEqual(lines, [null, 'pasted', 'pasted', 'pasted', null]);
});

test('typing a new line keeps the old mark on the first line', () => {
  const lines: Mark[] = ['pasted'];
  applyChange(lines, 0, 0, '\n', 'typed');
  assert.deepEqual(lines, ['pasted', 'typed']);
});

test('typing on an untouched line marks it typed', () => {
  const lines: Mark[] = [null];
  applyChange(lines, 0, 0, 'x', 'typed');
  assert.deepEqual(lines, ['typed']);
});

test('deleting lines keeps one line with its mark', () => {
  const lines: Mark[] = ['typed', 'pasted', 'pasted', null];
  applyChange(lines, 1, 2, '', 'typed');
  assert.deepEqual(lines, ['typed', 'pasted', null]);
});

test('a rewrite with the same line count keeps all marks', () => {
  const lines: Mark[] = ['typed', 'pasted'];
  applyChange(lines, 0, 1, 'one\ntwo', 'rewrite');
  assert.deepEqual(lines, ['typed', 'pasted']);
});

test('external change marks only the changed lines', () => {
  const marks: Mark[] = [null, 'typed', null];
  const result = markExternal(marks, 'a\nb\nc', 'a\nX\nY\nc');
  assert.deepEqual(result, [null, 'suspect', 'suspect', null]);
});

test('segments group lines and skip blank ones', () => {
  const lines: Mark[] = ['typed', 'typed', 'pasted', 'pasted', null];
  const blank = (i: number) => i === 1;
  assert.deepEqual(segmentsFromLines('a.py', lines, blank), [
    { path: 'a.py', start: 1, end: 1, origin: 'typed' },
    { path: 'a.py', start: 3, end: 4, origin: 'pasted' },
  ]);
});

test('totals and percent', () => {
  const t = countLines(['typed', 'typed', 'typed', 'suspect'], never);
  assert.deepEqual(t, { typed: 3, pasted: 0, suspect: 1 });
  assert.equal(typedPercent(t), 75);
  assert.equal(typedPercent({ typed: 0, pasted: 0, suspect: 0 }), 100);
});
