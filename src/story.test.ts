/** story.test.ts - tests for story.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStory, formatTime, StoryInput } from './story';

const t0 = new Date('2026-11-28T09:00:00').getTime();

const input: StoryInput = {
  project: 'demo',
  generated: new Date('2026-11-29T10:00:00'),
  events: [
    { t: t0, kind: 'created', path: 'main.py' },
    { t: t0 + 60_000, kind: 'saved', path: 'main.py' },
    { t: t0 + 120_000, kind: 'deleted', path: 'old.py' },
  ],
  focusByFile: { 'main.py': 1800 },
  focusByDay: { '2026-11-28': 2700 },
  authorship: [{ path: 'main.py', typed: 30, pasted: 5, suspect: 5 }],
  treeText: 'demo/\n└── main.py',
  mermaid: 'flowchart LR\n  n0((demo))',
};

test('formats time', () => {
  assert.equal(formatTime(2700), '45 min');
  assert.equal(formatTime(7500), '2 h 5 min');
});

test('story has the main sections', () => {
  const md = buildStory(input);
  for (const part of ['# How demo was built', '## At a glance', '## Structure diagram', '```mermaid', '## Timeline', '## Where the time went', '## Authorship per file']) {
    assert.ok(md.includes(part), part);
  }
});

test('story lists events by day', () => {
  const md = buildStory(input);
  assert.ok(md.includes('### 2026-11-28 (45 min active)'));
  assert.ok(md.includes('created `main.py`'));
  assert.ok(md.includes('deleted `old.py`'));
  assert.ok(md.includes('Lines typed by hand: 30 (75%)'));
});

test('empty story says nothing recorded', () => {
  const md = buildStory({ ...input, events: [], authorship: [], focusByFile: {}, focusByDay: {} });
  assert.ok(md.includes('Nothing recorded yet'));
});
