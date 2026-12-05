/**
 * dashboard.test.ts - checks the HTML the dashboard builds.
 * (vscode itself is not available in tests, so we only test renderBody/shell.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

// The dashboard file imports 'vscode', which only exists inside VS Code.
// Give the test a tiny fake so the import works.
const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'vscode') return {};
  return originalLoad.call(this, request, ...rest);
};

import type { DashboardData } from './dashboard';
import { buildTree } from './tree';

const { renderBody, shell } = require('./dashboard') as typeof import('./dashboard');

function sample(): DashboardData {
  return {
    workspace: 'demo', hasWorkspace: true, typed: 30, pasted: 5, suspect: 5, percentTyped: 75,
    files: [
      { path: 'a.py', typed: 20, pasted: 0, suspect: 0, firstFlaggedLine: 0 },
      { path: 'b <x>.py', typed: 10, pasted: 5, suspect: 5, firstFlaggedLine: 12 },
    ],
    folders: [{ name: '.', typed: 30, flagged: 10 }],
    untouchedFiles: 2, commitMarkers: 1,
    week: { labels: ['M', 'T', 'W', 'T', 'F', 'S', 'S'], minutes: [0, 10, 20, 0, 5, 0, 0] },
    tree: buildTree(['a.py', 'b <x>.py'], 'demo'), treeStats: new Map(), fileCount: 2,
    drift: { since: '2026-11-28', added: ['c.py'], removed: [] },
    recentEvents: [{ t: Date.now(), kind: 'created', path: 'a.py' }],
    activeMinutesTotal: 95, daysWorked: 2,
    settings: { highlights: true, explorerBadges: true, largeInsertChars: 40, dataFolder: '', resolvedFolder: '/home/me/.local/share/molina', appCommand: 'molina', watchClipboard: true, scanCommits: true, markStyle: 'both' },
    project: { id: 'p1', name: 'Todo app', started: '2026-12-01T09:00:00' }, history: [],
    coach: { targets: [{ value: 'groq/llama-3.3-70b-versatile', label: 'Groq · Llama 3.3 70B' }], selected: 'groq/llama-3.3-70b-versatile', messages: [{ role: 'user', content: 'What is <ownership>?', provider: '', model: '' }, { role: 'assistant', content: 'One owner.', provider: 'groq', model: 'llama' }], keyRows: [{ id: 'groq', name: 'Groq', hasKey: true, usage: '0 of about 1000 requests used today (estimate)', signup: 'https://console.groq.com/keys' }, { id: 'google', name: 'Google', hasKey: false, usage: 'x', signup: 'https://aistudio.google.com/apikey' }], status: '', busy: false, fallback: true },
    setupDone: true, app: null, calendarAnchor: '2026-11-30', today: '2026-11-30',
    events: [{ title: 'Rust class', day: '2026-12-01', start: '09:00', end: '', kind: 'imported', id: '' }],
    calendars: [{ id: 'c1', name: 'School', url: 'https://x/a.ics', count: 3 }], calendarStatus: 'School: 3 events.',
  };
}

test('renders all eight pages', () => {
  const html = renderBody(sample());
  for (const id of ['overview', 'files', 'map', 'calendar', 'coach', 'story', 'settings', 'help']) assert.ok(html.includes(`data-page="${id}"`), id);
});

test('files page escapes names and links to the first red line', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('b &lt;x&gt;.py'));
  assert.ok(html.includes('data-line="12"'));
});

test('overview shows numbers and actions', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('<b>30</b> typed by you'));
  assert.ok(html.includes('data-action="sendReport"'));
  assert.ok(html.includes('mention an AI tool'));
});

test('story page shows active time', () => {
  assert.ok(renderBody(sample()).includes('1h 35m'));
});

test('no workspace shows a hint', () => {
  const html = renderBody({ ...sample(), hasWorkspace: false });
  assert.ok(html.includes('Open a folder'));
});

test('shell has a strict content security policy and a tab bar', () => {
  const html = shell('abc123', 'vscode-resource:');
  assert.ok(html.includes("script-src 'nonce-abc123'"));
  assert.ok(html.includes('data-tab="settings"'));
});

test('first run shows only the setup page', () => {
  const html = renderBody({ ...sample(), setupDone: false });
  assert.ok(html.includes('data-page="setup"'));
  assert.ok(!html.includes('data-page="files"'));
  assert.ok(html.includes('data-action="finishSetup"'));
});

test('help page lists every command with a Run button', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('data-command="molina.exportStory"'));
  assert.ok(html.includes('Ctrl+Shift+P'));
});

test('overview shows how to connect the app, or its numbers when connected', () => {
  assert.ok(renderBody(sample()).includes('Not connected yet'));
  const app = { today: 'x', streak: 5, minutesToday: 20, goalMinutes: 40, projects: { passed: 1, failed: 1 }, linesTyped: 0, linesFlagged: 0, weakTopics: [], upcoming: [] };
  const html = renderBody({ ...sample(), app });
  assert.ok(html.includes('From the Molina app') && html.includes('50% of your 40 minute goal'));
});

test('home shows the active project with End and Export buttons', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('Todo app'));
  assert.ok(html.includes('data-action="endProject"') && html.includes('data-action="exportReport"') && html.includes('data-action="verifyReport"'));
});

test('without a project it asks you to start one and offers earlier ones', () => {
  const html = renderBody({ ...sample(), project: null, history: [{ id: 'old', name: 'Old app', started: '2026-11-01T09:00:00', ended: '2026-11-20T09:00:00' }] });
  assert.ok(html.includes('No active project'));
  assert.ok(html.includes('data-action="startProject"'));
  assert.ok(html.includes('data-id="old"'));
});

test('settings lets you choose how lines are marked', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('data-setting="markStyle"') && html.includes('never red'));
});

test('coach shows messages safely, keys without secrets, and no code marking', () => {
  const html = renderBody(sample());
  assert.ok(html.includes('What is &lt;ownership&gt;?'));
  assert.ok(html.includes('via groq'));
  assert.ok(html.includes('data-action="aiSetKey" data-id="google"') && html.includes('data-action="aiRemoveKey" data-id="groq"'));
  assert.ok(html.includes('never marks or changes your code'));
  assert.ok(!html.includes('gsk_'));
});
