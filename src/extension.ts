/**
 * extension.ts - connects the Molina brain (origin.ts) to VS Code.
 *
 * What it does:
 *   1. Watches every edit you make and marks each line: typed, pasted, suspect.
 *   2. Colours lines: green = typed by you, red = pasted or inserted.
 *   3. Shows a summary in the status bar.
 *   4. Writes a small JSON report into Molina's inbox folder.
 *
 * Privacy: reports contain file paths and line numbers only.
 * Your code text is never saved or sent anywhere.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import {
  applyChange, classifyChange, countLines, markExternal, segmentsFromLines,
  typedPercent, DEFAULT_LARGE_INSERT, Mark, Segment, Totals,
} from './origin';

/** What we remember about one open file. */
interface Tracked {
  marks: Mark[];     // one mark per line
  lastText: string;  // the file text after the previous change
}

/** Folders we never track (not your own code). */
const IGNORED = ['node_modules', '.git', 'target', 'dist', 'out', 'build', '.venv', 'venv', '__pycache__'];

/** All tracked files, keyed by path relative to the workspace. */
const tracked = new Map<string, Tracked>();

/** The last few things you copied, used to recognise pastes. */
let recentClipboard: string[] = [];

let highlightsOn = true;
let dirty = false;           // true when there is something new to report
let commitMarkers = 0;       // AI markers found in recent git commits
let statusBar: vscode.StatusBarItem;
let refreshTimer: NodeJS.Timeout | undefined;

// Two decoration styles: the only colours the extension uses.
const typedStyle = vscode.window.createTextEditorDecorationType({
  isWholeLine: true,
  backgroundColor: 'rgba(46, 160, 67, 0.16)',
  overviewRulerColor: 'rgba(46, 160, 67, 0.8)',
  overviewRulerLane: vscode.OverviewRulerLane.Left,
});
const flaggedStyle = vscode.window.createTextEditorDecorationType({
  isWholeLine: true,
  backgroundColor: 'rgba(248, 81, 73, 0.20)',
  overviewRulerColor: 'rgba(248, 81, 73, 0.9)',
  overviewRulerLane: vscode.OverviewRulerLane.Left,
});

/** Is this a normal file inside the workspace that we should track? */
function isTrackable(doc: vscode.TextDocument): boolean {
  if (doc.uri.scheme !== 'file') return false;
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  if (!folder) return false;
  const parts = path.relative(folder.uri.fsPath, doc.uri.fsPath).split(path.sep);
  return !parts.some((p) => IGNORED.includes(p));
}

/** Path of a file relative to the workspace, with forward slashes. */
function relPath(doc: vscode.TextDocument): string {
  return vscode.workspace.asRelativePath(doc.uri, false).split(path.sep).join('/');
}

/** Gets (or creates) the tracking record for a file. */
function getTracked(context: vscode.ExtensionContext, doc: vscode.TextDocument): Tracked {
  const key = relPath(doc);
  let t = tracked.get(key);
  if (!t) {
    // Try to restore marks saved last time. Only trust them if the line count matches.
    const saved = context.workspaceState.get<Record<string, Mark[]>>('molina.marks', {})[key];
    const marks: Mark[] = saved && saved.length === doc.lineCount ? saved : new Array<Mark>(doc.lineCount).fill(null);
    t = { marks, lastText: doc.getText() };
    tracked.set(key, t);
  }
  return t;
}

/** Called for every edit in every file. */
function onChange(context: vscode.ExtensionContext, e: vscode.TextDocumentChangeEvent): void {
  const doc = e.document;
  if (!isTrackable(doc) || e.contentChanges.length === 0) return;
  const t = getTracked(context, doc);

  const isUndoRedo = e.reason !== undefined;
  const largeInsert = vscode.workspace.getConfiguration('molina').get<number>('largeInsertChars', DEFAULT_LARGE_INSERT);

  // Was the WHOLE file replaced at once? Then something outside the editor rewrote it.
  const lastLineIndex = t.lastText.split('\n').length - 1;
  const only = e.contentChanges[0];
  const wholeFile =
    e.contentChanges.length === 1 && !isUndoRedo &&
    only.range.start.line === 0 && only.range.start.character === 0 &&
    only.range.end.line >= lastLineIndex && only.text.length > 0;

  if (wholeFile) {
    t.marks = markExternal(t.marks, t.lastText, doc.getText());
  } else {
    // Apply changes from the bottom up so earlier line numbers stay valid.
    const changes = [...e.contentChanges].sort((a, b) => b.range.start.line - a.range.start.line);
    for (const c of changes) {
      const kind = classifyChange(c.text, c.rangeLength, recentClipboard, largeInsert, isUndoRedo);
      applyChange(t.marks, c.range.start.line, c.range.end.line, c.text, kind);
    }
  }

  t.lastText = doc.getText();
  dirty = true;
  scheduleRefresh();
}

/** Redraw colours and the status bar a moment after the last edit. */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    for (const editor of vscode.window.visibleTextEditors) paint(editor);
    updateStatusBar();
  }, 150);
}

/** Is line `i` of this text empty? */
function blankChecker(text: string): (i: number) => boolean {
  const lines = text.split('\n');
  return (i) => (lines[i] ?? '').trim() === '';
}

/** Colours the lines of one editor. */
function paint(editor: vscode.TextEditor): void {
  const doc = editor.document;
  if (!isTrackable(doc) || !highlightsOn) {
    editor.setDecorations(typedStyle, []);
    editor.setDecorations(flaggedStyle, []);
    return;
  }
  const t = tracked.get(relPath(doc));
  if (!t) return;

  const isBlank = blankChecker(t.lastText);
  const green: vscode.Range[] = [];
  const red: vscode.Range[] = [];
  t.marks.forEach((mark, i) => {
    if (mark === null || isBlank(i) || i >= doc.lineCount) return;
    const range = new vscode.Range(i, 0, i, 0);
    (mark === 'typed' ? green : red).push(range);
  });
  editor.setDecorations(typedStyle, green);
  editor.setDecorations(flaggedStyle, red);
}

/** Adds up lines across every tracked file. */
function allTotals(): Totals {
  const sum: Totals = { typed: 0, pasted: 0, suspect: 0 };
  for (const t of tracked.values()) {
    const c = countLines(t.marks, blankChecker(t.lastText));
    sum.typed += c.typed;
    sum.pasted += c.pasted;
    sum.suspect += c.suspect;
  }
  return sum;
}

/** Text in the status bar, like "Molina 87% typed". */
function updateStatusBar(): void {
  const totals = allTotals();
  statusBar.text = `$(mortar-board) Molina ${typedPercent(totals)}% typed`;
  statusBar.tooltip = 'Click for the Molina summary';
  statusBar.show();
}

/** Where Molina keeps its data. */
function dataFolder(): string {
  const custom = vscode.workspace.getConfiguration('molina').get<string>('dataFolder', '').trim();
  return custom !== '' ? custom : path.join(os.homedir(), '.local', 'share', 'molina');
}

/** Writes the report into Molina's inbox. */
function writeReport(context: vscode.ExtensionContext): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;

  const segments: Segment[] = [];
  const saved: Record<string, Mark[]> = {};
  for (const [key, t] of tracked) {
    segments.push(...segmentsFromLines(key, t.marks, blankChecker(t.lastText)));
    saved[key] = t.marks;
  }

  const report = { version: 1, workspace: folder.name, commitMarkers, segments };
  const inbox = path.join(dataFolder(), 'inbox');
  try {
    fs.mkdirSync(inbox, { recursive: true });
    const file = path.join(inbox, `${folder.name}.json`);
    // Write to a temporary file first so Molina never reads half a file.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(report, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    void context.workspaceState.update('molina.marks', saved);
    dirty = false;
    return file;
  } catch (err) {
    vscode.window.showWarningMessage(`Molina: could not write the report (${String(err)})`);
    return undefined;
  }
}

/** Looks for AI "co-author" markers in the last git commits. */
function scanCommits(): void {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return;
  execFile('git', ['log', '-n', '30', '--format=%B'], { cwd: folder.uri.fsPath }, (err, stdout) => {
    if (err) return;
    const matches = stdout.match(/co-authored-by:.*(claude|copilot|cursor|chatgpt|gemini)|generated with/gi);
    commitMarkers = matches ? matches.length : 0;
  });
}

/** Keeps a short list of recently copied text. */
async function pollClipboard(): Promise<void> {
  try {
    const text = await vscode.env.clipboard.readText();
    if (text && !recentClipboard.includes(text)) {
      recentClipboard = [text, ...recentClipboard].slice(0, 6);
    }
  } catch {
    // Clipboard not available: ignore.
  }
}

/** Runs once when VS Code starts the extension. */
export function activate(context: vscode.ExtensionContext): void {
  highlightsOn = vscode.workspace.getConfiguration('molina').get<boolean>('highlights', true);

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = 'molina.showSummary';
  context.subscriptions.push(statusBar);

  // Start tracking files that are already open.
  for (const doc of vscode.workspace.textDocuments) if (isTrackable(doc)) getTracked(context, doc);

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((e) => onChange(context, e)),
    vscode.workspace.onDidOpenTextDocument((doc) => { if (isTrackable(doc)) getTracked(context, doc); }),
    vscode.workspace.onDidSaveTextDocument(() => { if (dirty) writeReport(context); }),
    vscode.window.onDidChangeVisibleTextEditors(() => scheduleRefresh()),
    vscode.window.onDidChangeActiveTextEditor(() => scheduleRefresh()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('molina.showSummary', () => {
      const t = allTotals();
      vscode.window.showInformationMessage(
        `Molina: ${t.typed} lines typed, ${t.pasted} pasted, ${t.suspect} inserted at once ` +
        `(${typedPercent(t)}% typed). AI markers in recent commits: ${commitMarkers}.`,
      );
    }),
    vscode.commands.registerCommand('molina.sendReport', () => {
      const file = writeReport(context);
      if (file) vscode.window.showInformationMessage(`Molina: report sent to ${file}`);
    }),
    vscode.commands.registerCommand('molina.toggleHighlights', () => {
      highlightsOn = !highlightsOn;
      scheduleRefresh();
      vscode.window.showInformationMessage(`Molina highlights ${highlightsOn ? 'on' : 'off'}`);
    }),
    vscode.commands.registerCommand('molina.resetTracking', async () => {
      const yes = await vscode.window.showWarningMessage('Forget all line marks for this workspace?', { modal: true }, 'Reset');
      if (yes !== 'Reset') return;
      tracked.clear();
      for (const doc of vscode.workspace.textDocuments) if (isTrackable(doc)) getTracked(context, doc);
      void context.workspaceState.update('molina.marks', {});
      dirty = true;
      scheduleRefresh();
    }),
  );

  // Background jobs: clipboard every 500 ms, report every 30 s, commits every 5 min.
  const clipboardTimer = setInterval(() => void pollClipboard(), 500);
  const reportTimer = setInterval(() => { if (dirty) writeReport(context); }, 30_000);
  const commitTimer = setInterval(scanCommits, 300_000);
  context.subscriptions.push({ dispose: () => { clearInterval(clipboardTimer); clearInterval(reportTimer); clearInterval(commitTimer); } });

  scanCommits();
  scheduleRefresh();
}

/** Runs when VS Code closes: send the last report. */
export function deactivate(): void {
  // Nothing to do here: reports are written on save and every 30 seconds.
}
