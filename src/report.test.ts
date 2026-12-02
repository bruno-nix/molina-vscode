/** report.test.ts - tests for report.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, Project, simplePdf, toPdfLines, toSql } from './report';
import { seal, signText, verify, verifyText } from './integrity';

const project: Project = { id: 'p1', name: "Todo app's backend", started: '2026-12-01T09:00:00', ended: null, kind: 'new' };
const report = buildReport({
  workspace: 'demo', project, commitMarkers: 1,
  segments: [{ path: 'a.py', start: 1, end: 4, origin: 'typed' }, { path: 'a.py', start: 5, end: 9, origin: 'pasted' }],
  totals: { typed: 4, pasted: 5, suspect: 0 }, activeSeconds: 5400, days: 2, filesCreated: 3,
  perFile: [{ path: 'a.py', typed: 4, pasted: 5, suspect: 0 }],
});

test('report has the fields the Molina app reads', () => {
  assert.equal(report.workspace, 'demo');
  assert.equal((report.project as Project).id, 'p1');
  assert.equal((report.summary as Record<string, number>).percentTyped, 44);
  assert.equal((report.segments as unknown[]).length, 2);
});

test('a signed report verifies and an edit is flagged', () => {
  const key = Buffer.alloc(32, 5);
  const sealed = seal(report, key, '2026-12-01 10:00', '');
  assert.equal(verify(sealed, key), 'genuine');
  const edited = JSON.parse(JSON.stringify(sealed));
  edited.summary.typed = 400;
  assert.equal(verify(edited, key), 'modified');
});

test('SQL escapes quotes and is signed text', () => {
  const sql = toSql(report);
  assert.ok(sql.includes("'Todo app''s backend'"));
  const key = Buffer.alloc(32, 5);
  assert.equal(verifyText(signText(sql, key), key), 'genuine');
});

test('PDF shows the fingerprint and the manipulation rule', () => {
  const sealed = seal(report, Buffer.alloc(32, 5), '2026-12-01 10:00', '');
  const lines = toPdfLines(sealed);
  assert.ok(lines.some((l) => l.startsWith('Report ID (SHA-256): ')));
  assert.ok(lines.some((l) => l.includes('MANIPULATED')));
  const pdf = simplePdf(lines).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));
});
