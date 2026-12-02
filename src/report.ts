/**
 * report.ts - builds the project report and its exports (JSON, SQL, PDF).
 *
 * Pure functions: they take plain data and return text, so they are easy to
 * test. Signing lives in integrity.ts.
 */

import { Segment, Totals, typedPercent } from './origin';
import { formatTime } from './story';

/** A project you started (the start/end the user chooses). */
export interface Project {
  id: string;
  name: string;
  started: string; // ISO date-time
  ended: string | null;
  kind: 'new' | 'continued';
}

/** What goes into a report. */
export interface ReportInput {
  workspace: string;
  project: Project;
  commitMarkers: number;
  segments: Segment[];
  totals: Totals;
  activeSeconds: number;
  days: number;
  filesCreated: number;
  perFile: { path: string; typed: number; pasted: number; suspect: number }[];
}

/** The report as data (before signing). Only whole numbers, so every program agrees on the text. */
export function buildReport(i: ReportInput): Record<string, unknown> {
  return {
    kind: 'molina-project-report',
    version: 2,
    workspace: i.workspace,
    project: { id: i.project.id, name: i.project.name, started: i.project.started, ended: i.project.ended, kind: i.project.kind },
    commitMarkers: i.commitMarkers,
    segments: i.segments,
    summary: {
      typed: i.totals.typed,
      pasted: i.totals.pasted,
      suspect: i.totals.suspect,
      percentTyped: typedPercent(i.totals),
      activeMinutes: Math.round(i.activeSeconds / 60),
      days: i.days,
      filesCreated: i.filesCreated,
    },
    files: i.perFile,
  };
}

/** Quotes text for SQL. */
function q(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/** SQL text (unsigned). Sign it with signText. */
export function toSql(report: Record<string, unknown>): string {
  const project = report.project as Project;
  const summary = report.summary as Record<string, number>;
  const segments = report.segments as Segment[];
  const files = report.files as { path: string; typed: number; pasted: number; suspect: number }[];
  const lines = [
    '-- Molina project report (SQL). Load it with: sqlite3 report.db < this-file.sql',
    '-- Any edit to this file breaks the signature on the last line.',
    'CREATE TABLE project (name TEXT, started TEXT, ended TEXT, typed INTEGER, pasted INTEGER, suspect INTEGER, percent_typed INTEGER, active_minutes INTEGER, days INTEGER);',
    'CREATE TABLE files (path TEXT, typed INTEGER, pasted INTEGER, suspect INTEGER);',
    'CREATE TABLE segments (path TEXT, start_line INTEGER, end_line INTEGER, origin TEXT);',
    `INSERT INTO project VALUES (${q(project.name)}, ${q(project.started)}, ${q(project.ended ?? '')}, ${summary.typed}, ${summary.pasted}, ${summary.suspect}, ${summary.percentTyped}, ${summary.activeMinutes}, ${summary.days});`,
    ...files.map((f) => `INSERT INTO files VALUES (${q(f.path)}, ${f.typed}, ${f.pasted}, ${f.suspect});`),
    ...segments.map((s) => `INSERT INTO segments VALUES (${q(s.path)}, ${s.start}, ${s.end}, ${q(s.origin)});`),
  ];
  return lines.join('\n');
}

/** The lines of the PDF, including the fingerprint and a manipulation notice. */
export function toPdfLines(sealed: Record<string, unknown>): string[] {
  const project = sealed.project as Project;
  const s = sealed.summary as Record<string, number>;
  const integrity = sealed.integrity as { hash: string } | undefined;
  const hash = integrity?.hash ?? '';
  const out = [
    `Molina project report: ${project.name}`,
    '',
    `Started: ${project.started}${project.ended ? `   Ended: ${project.ended}` : '   (still open)'}`,
    `Active coding time: ${formatTime(s.activeMinutes * 60)} over ${s.days} day(s)`,
    `Files created: ${s.filesCreated}`,
    '',
    'Authorship (lines)',
    `- Typed by hand: ${s.typed} (${s.percentTyped}%)`,
    `- Pasted: ${s.pasted}`,
    `- Inserted at once (AI completion, agent, other tool): ${s.suspect}`,
    `- AI markers in git commits: ${sealed.commitMarkers}`,
    '',
    'Files with the most flagged lines',
  ];
  const files = (sealed.files as { path: string; typed: number; pasted: number; suspect: number }[])
    .filter((f) => f.pasted + f.suspect > 0)
    .sort((a, b) => b.pasted + b.suspect - (a.pasted + a.suspect))
    .slice(0, 12);
  if (files.length === 0) out.push('- none');
  files.forEach((f) => out.push(`- ${f.path}: ${f.typed} typed, ${f.pasted + f.suspect} flagged`));
  out.push(
    '',
    'Integrity',
    `Report ID (SHA-256): ${hash.slice(0, 32)}`,
    `Signed with HMAC-SHA256. Created: ${sealed.created}`,
    `Previous report: ${String(sealed.previous || 'none (first report)').slice(0, 16)}`,
    'To verify: open the .json file saved next to this PDF with "Molina: Verify Report".',
    'The Report ID above must match the integrity hash in that file.',
    'If the JSON fails verification, this report was MANIPULATED and must not be trusted.',
  );
  return out.map((l) => l.slice(0, 95));
}

/** Escapes characters that mean something inside PDF text. */
function pdfEscape(line: string): string {
  return [...line].map((c) => (c === '(' || c === ')' || c === '\\' ? `\\${c}` : c.charCodeAt(0) >= 32 && c.charCodeAt(0) < 127 ? c : '?')).join('');
}

/** A tiny PDF writer: pages of text lines in Helvetica (same idea as the Molina app). */
export function simplePdf(lines: string[]): Buffer {
  const perPage = 50;
  const chunks: string[][] = [];
  for (let i = 0; i < Math.max(lines.length, 1); i += perPage) chunks.push(lines.slice(i, i + perPage));

  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${chunks.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${chunks.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  chunks.forEach((page, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`);
    const stream = `BT /F1 11 Tf 50 800 Td 15 TL\n${page.map((l) => `(${pdfEscape(l)}) Tj T*`).join('\n')}\nET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
