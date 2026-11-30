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
import { execFile, spawn } from 'child_process';
import {
  applyChange, classifyChange, countLines, markExternal, segmentsFromLines,
  typedPercent, DEFAULT_LARGE_INSERT, Mark, Segment, Totals,
} from './origin';
import { buildTree, countFiles, drift as diffFiles, treeToMermaid, treeToText } from './tree';
import { ActivityEvent, buildStory, dayKey } from './story';
import { treeSvg, FileStat } from './charts';
import { Controller, Dashboard, DashboardData, FileRow } from './dashboard';
import { between, CalEvent, expandIcs, fromApp, fromLocal, LocalEvent } from './calendar';
import { parseIcs } from './ics';
import { addDays, isDate, isTime, todayLocal } from './dates';
import { readAppState, resolveDataFolder } from './appconfig';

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

// --- Extra things we record for the dashboard and the project story ---
let workspaceFiles: string[] = [];                       // every file in the workspace
let events: ActivityEvent[] = [];                        // created / saved / deleted ...
let focusByFile: Record<string, number> = {};            // seconds per file
let focusByDay: Record<string, number> = {};             // seconds per day
let snapshot: { time: string; files: string[] } | null = null;
let lastActivity = 0;                                    // last time you did something
let dashboard: Dashboard;
let extContext: vscode.ExtensionContext;
let markProvider: MarkProvider;
const lastSaveLogged = new Map<string, number>();       // avoids logging every save

// --- Calendar, setup and app link ---
let localEvents: LocalEvent[] = [];                      // events you added here
let linkedCalendars: { id: string; name: string; url: string }[] = [];
const calendarCache = new Map<string, CalEvent[]>();     // events read from each linked calendar
let calendarStatus = '';
let calendarWeeks = 0;                                   // how many weeks the calendar is moved from today
let setupDone = true;                                    // false until the first-run setup is finished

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
  lastActivity = Date.now();
  scheduleRefresh();
}

/** Redraw colours and the status bar a moment after the last edit. */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    for (const editor of vscode.window.visibleTextEditors) paint(editor);
    updateStatusBar();
    dashboard.push();
    markProvider.refresh();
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
  // Your setting wins; otherwise the folder the Molina app chose; otherwise the default.
  return resolveDataFolder(vscode.workspace.getConfiguration('molina').get<string>('dataFolder', ''));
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
  if (!folder || !vscode.workspace.getConfiguration('molina').get<boolean>('scanCommits', true)) return;
  execFile('git', ['log', '-n', '30', '--format=%B'], { cwd: folder.uri.fsPath }, (err, stdout) => {
    if (err) return;
    const matches = stdout.match(/co-authored-by:.*(claude|copilot|cursor|chatgpt|gemini)|generated with/gi);
    commitMarkers = matches ? matches.length : 0;
  });
}

/** Keeps a short list of recently copied text. */
async function pollClipboard(): Promise<void> {
  if (!vscode.workspace.getConfiguration('molina').get<boolean>('watchClipboard', true)) return;
  try {
    const text = await vscode.env.clipboard.readText();
    if (text && !recentClipboard.includes(text)) {
      recentClipboard = [text, ...recentClipboard].slice(0, 6);
    }
  } catch {
    // Clipboard not available: ignore.
  }
}


// ---------------------------------------------------------------------------
// Explorer marks: a small badge next to files (red "!" or green check)
// ---------------------------------------------------------------------------

/** Adds badges to files in the Explorer. */
class MarkProvider implements vscode.FileDecorationProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.emitter.event;

  /** Tells VS Code to ask again for every badge. */
  refresh(): void {
    this.emitter.fire(undefined);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!vscode.workspace.getConfiguration('molina').get<boolean>('explorerBadges', true)) return undefined;
    const key = relOfUri(uri);
    const t = key ? tracked.get(key) : undefined;
    if (!t) return undefined;
    const c = countLines(t.marks, blankChecker(t.lastText));
    const flagged = c.pasted + c.suspect;
    if (flagged > 0) {
      return new vscode.FileDecoration('!', `Molina: ${flagged} pasted or inserted lines`, new vscode.ThemeColor('charts.red'));
    }
    if (c.typed > 0) {
      return new vscode.FileDecoration('✓', 'Molina: typed by you', new vscode.ThemeColor('charts.green'));
    }
    return undefined;
  }
}

/** Path of a file relative to the workspace ("" if outside it or ignored). */
function relOfUri(uri: vscode.Uri): string {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return '';
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep);
  if (rel.some((p) => IGNORED.includes(p))) return '';
  return rel.join('/');
}

// ---------------------------------------------------------------------------
// Recording what you do (for the dashboard and the project story)
// ---------------------------------------------------------------------------

/** Files we never list. */
const EXCLUDE = '{**/node_modules/**,**/.git/**,**/target/**,**/out/**,**/dist/**,**/build/**,**/.venv/**,**/venv/**,**/__pycache__/**}';

/** Files Molina creates itself should not appear in the story. */
const OWN_FILES = ['PROJECT_STORY.md', 'project-map.svg'];

/** Reads every file in the workspace. */
async function refreshFileList(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    workspaceFiles = [];
    return;
  }
  const uris = await vscode.workspace.findFiles('**/*', EXCLUDE, 3000);
  workspaceFiles = uris.map((u) => relOfUri(u)).filter((p) => p !== '').sort();
  // The first time we see a workspace, take a snapshot to compare against later.
  if (!snapshot && workspaceFiles.length > 0) {
    snapshot = { time: dayKey(Date.now()), files: [...workspaceFiles] };
  }
}

/** Adds one event to the story (keeps the last 2000). */
function logEvent(kind: ActivityEvent['kind'], file: string, to?: string): void {
  if (file === '' || OWN_FILES.includes(path.basename(file))) return;
  events.push({ t: Date.now(), kind, path: file, ...(to ? { to } : {}) });
  if (events.length > 2000) events = events.slice(-2000);
}

/** Every 15 seconds: if you are really working, add 15 seconds to the clock. */
function tickFocus(): void {
  if (!vscode.window.state.focused) return;
  if (Date.now() - lastActivity > 120_000) return; // idle for 2 minutes = not working
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isTrackable(editor.document)) return;
  const key = relPath(editor.document);
  focusByFile[key] = (focusByFile[key] ?? 0) + 15;
  const day = dayKey(Date.now());
  focusByDay[day] = (focusByDay[day] ?? 0) + 15;
  scheduleRefresh();
}

/** Saves the recorded story data so it survives closing VS Code. */
function saveState(): void {
  void extContext.workspaceState.update('molina.events', events);
  void extContext.workspaceState.update('molina.focusByFile', focusByFile);
  void extContext.workspaceState.update('molina.focusByDay', focusByDay);
  void extContext.workspaceState.update('molina.snapshot', snapshot);
}

// ---------------------------------------------------------------------------
// Data for the dashboard
// ---------------------------------------------------------------------------

/** Collects every number the dashboard shows. */
function getData(): DashboardData {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const totals = allTotals();
  const files: FileRow[] = [];
  const folders = new Map<string, { typed: number; flagged: number }>();
  const stats = new Map<string, FileStat>();

  for (const [key, t] of tracked) {
    const isBlank = blankChecker(t.lastText);
    const c = countLines(t.marks, isBlank);
    if (c.typed + c.pasted + c.suspect === 0) continue;

    // Find the first red line, so a click can jump there.
    let first = 0;
    for (let i = 0; i < t.marks.length; i++) {
      if ((t.marks[i] === 'pasted' || t.marks[i] === 'suspect') && !isBlank(i)) {
        first = i + 1;
        break;
      }
    }
    files.push({ path: key, typed: c.typed, pasted: c.pasted, suspect: c.suspect, firstFlaggedLine: first });
    stats.set(key, { typed: c.typed, flagged: c.pasted + c.suspect });

    const top = key.includes('/') ? key.split('/')[0] : '.';
    const f = folders.get(top) ?? { typed: 0, flagged: 0 };
    f.typed += c.typed;
    f.flagged += c.pasted + c.suspect;
    folders.set(top, f);
  }

  // Minutes coded on each of the last 7 days.
  const labels: string[] = [];
  const minutes: number[] = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86_400_000);
    labels.push(day.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 2));
    minutes.push(Math.round((focusByDay[dayKey(day.getTime())] ?? 0) / 60));
  }

  const cfg = vscode.workspace.getConfiguration('molina');
  const today = todayLocal();
  const anchor = addDays(today, calendarWeeks * 7);
  const app = readAppState(dataFolder());
  const days = new Set([...Object.keys(focusByDay), ...events.map((e) => dayKey(e.t))]);
  return {
    workspace: folder?.name ?? '',
    hasWorkspace: folder !== undefined,
    typed: totals.typed,
    pasted: totals.pasted,
    suspect: totals.suspect,
    percentTyped: typedPercent(totals),
    files,
    folders: [...folders.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.flagged - a.flagged),
    untouchedFiles: Math.max(0, workspaceFiles.length - files.length),
    commitMarkers,
    week: { labels, minutes },
    tree: buildTree(workspaceFiles, folder?.name ?? 'project'),
    treeStats: stats,
    fileCount: workspaceFiles.length,
    drift: snapshot ? { since: snapshot.time, ...diffFiles(snapshot.files, workspaceFiles) } : null,
    recentEvents: events.slice(-12).reverse(),
    activeMinutesTotal: Math.round(Object.values(focusByDay).reduce((a, b) => a + b, 0) / 60),
    daysWorked: days.size,
    settings: {
      highlights: highlightsOn,
      explorerBadges: cfg.get<boolean>('explorerBadges', true),
      largeInsertChars: cfg.get<number>('largeInsertChars', DEFAULT_LARGE_INSERT),
      dataFolder: cfg.get<string>('dataFolder', ''),
      resolvedFolder: dataFolder(),
      appCommand: cfg.get<string>('appCommand', 'molina'),
      watchClipboard: cfg.get<boolean>('watchClipboard', true),
      scanCommits: cfg.get<boolean>('scanCommits', true),
    },
    setupDone,
    app,
    calendarAnchor: anchor,
    today,
    events: between(allEvents(app), addDays(anchor, -7), addDays(anchor, 28)),
    calendars: linkedCalendars.map((c) => ({ ...c, count: calendarCache.get(c.id)?.length ?? 0 })),
    calendarStatus,
  };
}

// ---------------------------------------------------------------------------
// Actions (buttons in the dashboard and commands in Ctrl+Shift+P)
// ---------------------------------------------------------------------------

/** Opens a file and selects the given line. */
async function openFile(relative: string, line: number): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || relative === '') return;
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, relative));
  const row = Math.max(0, Math.min(line - 1, doc.lineCount - 1));
  const range = new vscode.Range(row, 0, row, doc.lineAt(row).text.length);
  await vscode.window.showTextDocument(doc, { selection: range });
}

/** Writes PROJECT_STORY.md in the workspace root and opens it. */
async function exportStory(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return;
  const tree = buildTree(workspaceFiles, folder.name);
  const authorship = getData().files.map((f) => ({ path: f.path, typed: f.typed, pasted: f.pasted, suspect: f.suspect }));
  const markdown = buildStory({
    project: folder.name,
    generated: new Date(),
    events,
    focusByFile,
    focusByDay,
    authorship,
    treeText: treeToText(tree),
    mermaid: treeToMermaid(tree),
  });
  const target = vscode.Uri.joinPath(folder.uri, 'PROJECT_STORY.md');
  await vscode.workspace.fs.writeFile(target, Buffer.from(markdown, 'utf8'));
  await vscode.window.showTextDocument(target);
  vscode.window.showInformationMessage('Molina: PROJECT_STORY.md saved in your project folder.');
}

/** Turns the map's theme colours into real colours so the SVG works anywhere. */
function standaloneSvg(svg: string): string {
  const colours: Record<string, string> = {
    '--ok-soft': '#dff3e3', '--bad-soft': '#fde0de', '--ok': '#2ea043', '--bad': '#f85149', '--muted': '#8b949e',
  };
  let out = svg;
  for (const [name, value] of Object.entries(colours)) out = out.split(`var(${name})`).join(value);
  out = out.split('currentColor').join('#24292f');
  // White background so it is readable on any page.
  return out.replace(/(<svg[^>]*>)/, '$1<rect width="100%" height="100%" fill="#ffffff"/>');
}

/** Saves the map as project-map.svg in the workspace root. */
async function saveMapSvg(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return;
  const data = getData();
  const svg = standaloneSvg(treeSvg(data.tree, data.treeStats));
  const target = vscode.Uri.joinPath(folder.uri, 'project-map.svg');
  await vscode.workspace.fs.writeFile(target, Buffer.from(svg, 'utf8'));
  vscode.window.showInformationMessage('Molina: project-map.svg saved in your project folder.');
}

/** Copies the structure as Mermaid text (paste it into a README). */
async function copyMermaid(): Promise<void> {
  const tree = buildTree(workspaceFiles, vscode.workspace.workspaceFolders?.[0]?.name ?? 'project');
  await vscode.env.clipboard.writeText('```mermaid\n' + treeToMermaid(tree) + '\n```');
  vscode.window.showInformationMessage('Molina: Mermaid diagram copied. Paste it into your README.');
}

/** Remembers the current file list so later changes can be compared. */
function takeSnapshot(): void {
  snapshot = { time: dayKey(Date.now()), files: [...workspaceFiles] };
  saveState();
  scheduleRefresh();
  vscode.window.showInformationMessage('Molina: snapshot saved. New and removed files will be listed from now on.');
}

/** Turns the editor colours on or off. */
function toggleHighlights(): void {
  const next = !highlightsOn;
  // Saving the setting triggers onDidChangeConfiguration, which updates everything.
  void vscode.workspace.getConfiguration('molina').update('highlights', next, vscode.ConfigurationTarget.Global);
}


// ---------------------------------------------------------------------------
// Calendar, Molina app link and first-run setup
// ---------------------------------------------------------------------------

/** A short random id for your own events and calendars. */
function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Every event from every source (duplicates removed). */
function allEvents(app: ReturnType<typeof readAppState>): CalEvent[] {
  const list: CalEvent[] = [...fromLocal(localEvents), ...[...calendarCache.values()].flat(), ...(app ? fromApp(app.upcoming) : [])];
  const seen = new Set<string>();
  return list.filter((e) => {
    const key = `${e.day}|${e.start}|${e.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Saves your events and linked calendars. */
function saveCalendarState(): void {
  void extContext.globalState.update('molina.localEvents', localEvents);
  void extContext.globalState.update('molina.calendars', linkedCalendars);
}

/** Downloads one linked calendar and keeps its events in memory. */
async function syncCalendar(cal: { id: string; name: string; url: string }): Promise<string> {
  try {
    const url = cal.url.trim().replace(/^webcal:\/\//i, 'https://');
    if (!/^https?:\/\//i.test(url)) return `${cal.name}: the link must start with https:// or webcal://`;
    const response = await fetch(url);
    if (!response.ok) return `${cal.name}: could not download (${response.status}).`;
    const text = await response.text();
    if (!text.includes('BEGIN:VCALENDAR')) return `${cal.name}: that link did not return a calendar file.`;
    const events = expandIcs(parseIcs(text), todayLocal());
    calendarCache.set(cal.id, events);
    return `${cal.name}: ${events.length} events.`;
  } catch (err) {
    return `${cal.name}: ${String(err)}`;
  }
}

/** Downloads every linked calendar. */
async function syncCalendars(): Promise<void> {
  if (linkedCalendars.length === 0) {
    calendarStatus = 'No calendars linked yet.';
  } else {
    calendarStatus = 'Syncing...';
    scheduleRefresh();
    const results = await Promise.all(linkedCalendars.map(syncCalendar));
    calendarStatus = results.join(' ');
  }
  scheduleRefresh();
}

/** Starts the Molina desktop app. */
function openApp(): void {
  const command = vscode.workspace.getConfiguration('molina').get<string>('appCommand', 'molina').trim() || 'molina';
  const child = spawn(command, { shell: true, detached: true, stdio: 'ignore' });
  child.on('error', () => {
    vscode.window.showWarningMessage('Molina: could not start the app. Set the start command in the Molina settings (for Flatpak: flatpak run io.github.brunonix.Molina).');
  });
  child.unref();
}

/** Adds an event you typed in the Plan page. */
function addEvent(fields: Record<string, unknown> | undefined): void {
  const title = String(fields?.title ?? '').trim();
  const day = String(fields?.day ?? '').trim();
  const start = String(fields?.start ?? '').trim();
  const end = String(fields?.end ?? '').trim();
  if (title === '') return void vscode.window.showWarningMessage('Molina: please type a title.');
  if (!isDate(day)) return void vscode.window.showWarningMessage('Molina: the date must look like 2026-12-31.');
  if (!isTime(start) || !isTime(end)) return void vscode.window.showWarningMessage('Molina: times must look like 09:30.');
  localEvents.push({ id: newId(), title, day, start, end });
  saveCalendarState();
  scheduleRefresh();
}

/** Links a calendar by its ICS link. */
async function addCalendar(fields: Record<string, unknown> | undefined): Promise<void> {
  const url = String(fields?.url ?? '').trim();
  if (url === '') return void vscode.window.showWarningMessage('Molina: paste an ICS link first.');
  const name = String(fields?.name ?? '').trim() || 'My calendar';
  const cal = { id: newId(), name, url };
  linkedCalendars.push(cal);
  saveCalendarState();
  calendarStatus = await syncCalendar(cal);
  scheduleRefresh();
}

/** Applies the first-run setup form. */
async function finishSetup(fields: Record<string, unknown> | undefined): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('molina');
  const target = vscode.ConfigurationTarget.Global;
  if (fields) {
    await cfg.update('dataFolder', String(fields.dataFolder ?? '').trim(), target);
    for (const key of ['highlights', 'explorerBadges', 'watchClipboard', 'scanCommits']) {
      if (typeof fields[key] === 'boolean') await cfg.update(key, fields[key], target);
    }
    if (String(fields.url ?? '').trim() !== '') await addCalendar(fields);
  }
  setupDone = true;
  await extContext.globalState.update('molina.setupDone', true);
  scheduleRefresh();
  vscode.window.showInformationMessage('Molina is ready. Start coding, and open the Molina icon any time.');
}

/** Shows the Molina side bar, optionally on a given tab. */
async function showDashboard(tab?: string): Promise<void> {
  await vscode.commands.executeCommand('workbench.view.extension.molina');
  if (tab) dashboard.goto(tab);
}

/** Handles every message that comes from the dashboard buttons. */
async function handleMessage(m: { type: string; [key: string]: unknown }): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('molina');
  switch (m.type) {
    case 'openFile': return openFile(String(m.path ?? ''), Number(m.line ?? 1));
    case 'sendReport': {
      const file = writeReport(extContext);
      if (file) vscode.window.showInformationMessage(`Molina: report sent to ${file}`);
      return;
    }
    case 'toggleHighlights': return toggleHighlights();
    case 'resetTracking': return void vscode.commands.executeCommand('molina.resetTracking');
    case 'exportStory': return exportStory();
    case 'copyMermaid': return copyMermaid();
    case 'saveSvg': return saveMapSvg();
    case 'snapshot': return takeSnapshot();
    case 'openPanel': return dashboard.openPanel();
    case 'openSettings': return void vscode.commands.executeCommand('workbench.action.openSettings', 'molina');
    case 'refresh':
      await refreshFileList();
      scheduleRefresh();
      return;
    case 'setSetting':
      await cfg.update(String(m.key), m.value, vscode.ConfigurationTarget.Global);
      return;
    case 'chooseFolder': {
      const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
      if (picked?.[0]) await cfg.update('dataFolder', picked[0].fsPath, vscode.ConfigurationTarget.Global);
      return;
    }
    case 'resetFolder':
      await cfg.update('dataFolder', '', vscode.ConfigurationTarget.Global);
      return;
    case 'calPrev': calendarWeeks -= 1; return scheduleRefresh();
    case 'calNext': calendarWeeks += 1; return scheduleRefresh();
    case 'calToday': calendarWeeks = 0; return scheduleRefresh();
    case 'addEvent': return addEvent(m.fields as Record<string, unknown> | undefined);
    case 'deleteEvent':
      localEvents = localEvents.filter((e) => e.id !== String(m.id ?? ''));
      saveCalendarState();
      return scheduleRefresh();
    case 'addCalendar': return addCalendar(m.fields as Record<string, unknown> | undefined);
    case 'removeCalendar':
      linkedCalendars = linkedCalendars.filter((c) => c.id !== String(m.id ?? ''));
      calendarCache.delete(String(m.id ?? ''));
      saveCalendarState();
      return scheduleRefresh();
    case 'syncCalendars': return syncCalendars();
    case 'openApp': return openApp();
    case 'finishSetup': return finishSetup(m.fields as Record<string, unknown> | undefined);
    case 'runSetup':
      setupDone = false;
      await extContext.globalState.update('molina.setupDone', false);
      return scheduleRefresh();
    case 'runCommand': return void vscode.commands.executeCommand(String(m.command ?? ''));
  }
}

/** Runs once when VS Code starts the extension. */
export function activate(context: vscode.ExtensionContext): void {
  extContext = context;
  const config = () => vscode.workspace.getConfiguration('molina');
  highlightsOn = config().get<boolean>('highlights', true);

  // Load what we recorded last time.
  events = context.workspaceState.get<ActivityEvent[]>('molina.events', []);
  focusByFile = context.workspaceState.get<Record<string, number>>('molina.focusByFile', {});
  focusByDay = context.workspaceState.get<Record<string, number>>('molina.focusByDay', {});
  snapshot = context.workspaceState.get<{ time: string; files: string[] } | null>('molina.snapshot', null);
  localEvents = context.globalState.get<LocalEvent[]>('molina.localEvents', []);
  linkedCalendars = context.globalState.get<{ id: string; name: string; url: string }[]>('molina.calendars', []);
  setupDone = context.globalState.get<boolean>('molina.setupDone', false);

  // The dashboard screen (side bar and big view) and the Explorer badges.
  dashboard = new Dashboard({ getData, handle: (m) => void handleMessage(m) });
  markProvider = new MarkProvider();

  // Status bar: click it to open the Molina side bar.
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = 'workbench.view.extension.molina';
  context.subscriptions.push(statusBar);

  // Start tracking files that are already open.
  for (const doc of vscode.workspace.textDocuments) if (isTrackable(doc)) getTracked(context, doc);

  // Watch the file system so the map and the story stay current.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const fileChanged = (kind: 'created' | 'deleted') => (uri: vscode.Uri) => {
    const rel = relOfUri(uri);
    if (rel === '') return;
    logEvent(kind, rel);
    void refreshFileList().then(scheduleRefresh);
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(Dashboard.viewType, dashboard),
    vscode.window.registerFileDecorationProvider(markProvider),
    watcher,
    watcher.onDidCreate(fileChanged('created')),
    watcher.onDidDelete(fileChanged('deleted')),
    vscode.workspace.onDidRenameFiles((e) => {
      e.files.forEach((f) => logEvent('renamed', relOfUri(f.oldUri), relOfUri(f.newUri)));
    }),
    vscode.workspace.onDidChangeTextDocument((e) => onChange(context, e)),
    vscode.workspace.onDidOpenTextDocument((doc) => { if (isTrackable(doc)) getTracked(context, doc); }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (isTrackable(doc)) {
        const rel = relPath(doc);
        // Log a save at most once every 10 minutes per file.
        if (Date.now() - (lastSaveLogged.get(rel) ?? 0) > 600_000) {
          lastSaveLogged.set(rel, Date.now());
          logEvent('saved', rel);
        }
      }
      lastActivity = Date.now();
      if (dirty) writeReport(context);
      saveState();
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => scheduleRefresh()),
    vscode.window.onDidChangeActiveTextEditor(() => scheduleRefresh()),
    vscode.window.onDidChangeTextEditorSelection(() => { lastActivity = Date.now(); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('molina')) {
        highlightsOn = config().get<boolean>('highlights', true);
        scheduleRefresh();
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('molina.openDashboard', () => dashboard.openPanel()),
    vscode.commands.registerCommand('molina.refreshCalendars', () => syncCalendars()),
    vscode.commands.registerCommand('molina.openApp', () => openApp()),
    vscode.commands.registerCommand('molina.setup', async () => {
      setupDone = false;
      await context.globalState.update('molina.setupDone', false);
      scheduleRefresh();
      await showDashboard();
    }),
    vscode.commands.registerCommand('molina.help', () => showDashboard('help')),
    vscode.commands.registerCommand('molina.exportStory', () => exportStory()),
    vscode.commands.registerCommand('molina.saveMapSvg', () => saveMapSvg()),
    vscode.commands.registerCommand('molina.copyMermaid', () => copyMermaid()),
    vscode.commands.registerCommand('molina.takeSnapshot', () => takeSnapshot()),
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
    vscode.commands.registerCommand('molina.toggleHighlights', () => toggleHighlights()),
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

  // Background jobs: clipboard every 0.5 s, work timer every 15 s,
  // report and saved state every 30 s, git commits every 5 min.
  const clipboardTimer = setInterval(() => void pollClipboard(), 500);
  const focusTimer = setInterval(tickFocus, 15_000);
  const reportTimer = setInterval(() => { if (dirty) writeReport(context); saveState(); }, 30_000);
  const commitTimer = setInterval(scanCommits, 300_000);
  context.subscriptions.push({
    dispose: () => { clearInterval(clipboardTimer); clearInterval(focusTimer); clearInterval(reportTimer); clearInterval(commitTimer); },
  });

  const calendarTimer = setInterval(() => void syncCalendars(), 1_800_000);
  context.subscriptions.push({ dispose: () => clearInterval(calendarTimer) });
  void syncCalendars();

  // First install: open the Molina side bar so the user can set things up.
  if (!setupDone) {
    setTimeout(() => void showDashboard(), 1500);
    void vscode.window.showInformationMessage('Welcome to Molina! Finish the quick setup in the Molina side bar.', 'Open setup').then((choice) => {
      if (choice) void showDashboard();
    });
  }

  scanCommits();
  void refreshFileList().then(scheduleRefresh);
  scheduleRefresh();
}

/** Runs when VS Code closes: save what we recorded. */
export function deactivate(): void {
  saveState();
}
