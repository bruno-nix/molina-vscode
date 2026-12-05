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
import { loadKey, seal, signText, verify, verifyText } from './integrity';
import { chat as aiChat, ChatError, fallbackOrder, markExhausted, record as recordUsage, Target, todayUsage, Usage, usageLabel, ChatMessage } from './ai';
import { PROVIDERS } from './providers';
import { buildReport, Project, simplePdf, toPdfLines, toSql } from './report';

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
// --- AI Coach ---
let coachMessages: { role: string; content: string; provider: string; model: string }[] = [];
let aiUsage: Usage = {};
let coachStatus = '';
let coachBusy = false;
let keySet = new Set<string>();                          // which providers have a saved key (never the keys themselves)
let projects: Project[] = [];                            // every project you started in this workspace
let activeProject: Project | null = null;                // null = not tracking
let setupDone = true;                                    // false until the first-run setup is finished

// Two decoration styles. They are made again when you change "molina.markStyle".
// Marks are drawn so the editor's own syntax colours stay readable:
//   gutter icon + thin left stripe (default), or a very light background.
let typedStyle: vscode.TextEditorDecorationType;
let flaggedStyle: vscode.TextEditorDecorationType;

function createStyles(): void {
  typedStyle?.dispose();
  flaggedStyle?.dispose();
  const mode = vscode.workspace.getConfiguration('molina').get<string>('markStyle', 'off');
  const make = (color: string, soft: string, icon: string): vscode.TextEditorDecorationType => {
    const options: vscode.DecorationRenderOptions = {
      isWholeLine: true,
      overviewRulerColor: color,
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    };
    if (mode === 'gutter' || mode === 'both') {
      options.gutterIconPath = extContext.asAbsolutePath(path.join('media', icon));
      options.gutterIconSize = 'contain';
    }
    if (mode === 'border' || mode === 'both') {
      options.borderWidth = '0 0 0 3px';
      options.borderStyle = 'solid';
      options.borderColor = color;
    }
    if (mode === 'background') options.backgroundColor = soft;
    return vscode.window.createTextEditorDecorationType(options);
  };
  typedStyle = make('rgba(20, 184, 166, 0.9)', 'rgba(20, 184, 166, 0.08)', 'gutter-typed.svg');
  flaggedStyle = make('rgba(137, 87, 229, 0.95)', 'rgba(137, 87, 229, 0.10)', 'gutter-flagged.svg');
}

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
    const saved = context.workspaceState.get<Record<string, Mark[]>>(pk('marks'), {})[key];
    const marks: Mark[] = saved && saved.length === doc.lineCount ? saved : new Array<Mark>(doc.lineCount).fill(null);
    t = { marks, lastText: doc.getText() };
    tracked.set(key, t);
  }
  return t;
}

/** Called for every edit in every file. */
function onChange(context: vscode.ExtensionContext, e: vscode.TextDocumentChangeEvent): void {
  const doc = e.document;
  if (!activeProject || !isTrackable(doc) || e.contentChanges.length === 0) return;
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
  const markStyle = vscode.workspace.getConfiguration('molina').get<string>('markStyle', 'off');
  if (!isTrackable(doc) || !highlightsOn || markStyle === 'off') {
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
  statusBar.text = activeProject ? `$(mortar-board) Molina ${typedPercent(totals)}% typed` : '$(mortar-board) Molina: no project';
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
  if (!folder || !activeProject) return undefined;

  const saved: Record<string, Mark[]> = {};
  for (const [key, t] of tracked) saved[key] = t.marks;

  const inbox = path.join(dataFolder(), 'inbox');
  try {
    fs.mkdirSync(inbox, { recursive: true });
    const sealed = sealedReport(false);
    const file = path.join(inbox, `${folder.name}-${activeProject.id}.json`);
    // Write to a temporary file first so Molina never reads half a file.
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(sealed, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    void context.workspaceState.update(pk('marks'), saved);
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
    if (!vscode.workspace.getConfiguration('molina').get<boolean>('explorerBadges', false)) return undefined;
    const key = relOfUri(uri);
    const t = key ? tracked.get(key) : undefined;
    if (!t) return undefined;
    const c = countLines(t.marks, blankChecker(t.lastText));
    const flagged = c.pasted + c.suspect;
    if (flagged > 0) {
      return new vscode.FileDecoration('!', `Molina: ${flagged} pasted or inserted lines`, new vscode.ThemeColor('charts.purple'));
    }
    if (c.typed > 0) {
      return new vscode.FileDecoration('✓', 'Molina: typed by you', new vscode.ThemeColor('charts.blue'));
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
  if (!activeProject) return;
  if (file === '' || OWN_FILES.includes(path.basename(file))) return;
  events.push({ t: Date.now(), kind, path: file, ...(to ? { to } : {}) });
  if (events.length > 2000) events = events.slice(-2000);
}

/** Every 15 seconds: if you are really working, add 15 seconds to the clock. */
function tickFocus(): void {
  if (!activeProject) return;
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
  void extContext.workspaceState.update('molina.coach', coachMessages.slice(-40));
  if (!activeProject) return;
  void extContext.workspaceState.update(pk('events'), events);
  void extContext.workspaceState.update(pk('focusByFile'), focusByFile);
  void extContext.workspaceState.update(pk('focusByDay'), focusByDay);
  void extContext.workspaceState.update(pk('snapshot'), snapshot);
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
      explorerBadges: cfg.get<boolean>('explorerBadges', false),
      largeInsertChars: cfg.get<number>('largeInsertChars', DEFAULT_LARGE_INSERT),
      dataFolder: cfg.get<string>('dataFolder', ''),
      resolvedFolder: dataFolder(),
      appCommand: cfg.get<string>('appCommand', 'molina'),
      watchClipboard: cfg.get<boolean>('watchClipboard', true),
      scanCommits: cfg.get<boolean>('scanCommits', true),
      markStyle: cfg.get<string>('markStyle', 'off'),
    },
    project: activeProject ? { id: activeProject.id, name: activeProject.name, started: activeProject.started } : null,
    history: projects.filter((p) => p !== activeProject).slice(-3).reverse().map((p) => ({ id: p.id, name: p.name, started: p.started, ended: p.ended })),
    coach: coachData(),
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
  // Only files inside the open project (no absolute paths, no "..").
  if (!folder || relative === '' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return;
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
  void askProject();
}

/** Shows the Molina side bar, optionally on a given tab. */
async function showDashboard(tab?: string): Promise<void> {
  await vscode.commands.executeCommand('workbench.view.extension.molina');
  if (tab) dashboard.goto(tab);
}


// ---------------------------------------------------------------------------
// Projects: you decide when a project starts and ends
// ---------------------------------------------------------------------------

/** Storage key for the data of the active project. */
function pk(name: string): string {
  return `molina.p.${activeProject?.id ?? 'none'}.${name}`;
}

/** Remembers the list of projects and which one is active. */
function saveProjects(): void {
  void extContext.workspaceState.update('molina.projects', projects);
  void extContext.workspaceState.update('molina.activeProject', activeProject?.id ?? null);
}

/** Loads the recorded data of the active project and starts tracking open files again. */
function loadProjectData(): void {
  events = extContext.workspaceState.get<ActivityEvent[]>(pk('events'), []);
  focusByFile = extContext.workspaceState.get<Record<string, number>>(pk('focusByFile'), {});
  focusByDay = extContext.workspaceState.get<Record<string, number>>(pk('focusByDay'), {});
  snapshot = extContext.workspaceState.get<{ time: string; files: string[] } | null>(pk('snapshot'), null);
  tracked.clear();
  for (const doc of vscode.workspace.textDocuments) if (isTrackable(doc)) getTracked(extContext, doc);
}

/** Starts a brand-new project: nothing from earlier work is mixed in. */
async function startProject(name: string): Promise<void> {
  const project: Project = { id: newId(), name, started: new Date().toISOString(), ended: null, kind: 'new' };
  projects.push(project);
  activeProject = project;
  events = [];
  focusByFile = {};
  focusByDay = {};
  snapshot = null;
  tracked.clear();
  await refreshFileList();
  for (const doc of vscode.workspace.textDocuments) if (isTrackable(doc)) getTracked(extContext, doc);
  dirty = true;
  saveProjects();
  saveState();
  scheduleRefresh();
  vscode.window.showInformationMessage(`Molina: tracking "${name}". Press End Project when you finish.`);
}

/** Goes back to an earlier project and keeps adding to it. */
function resumeProject(project: Project): void {
  project.ended = null;
  project.kind = 'continued';
  activeProject = project;
  loadProjectData();
  dirty = true;
  saveProjects();
  scheduleRefresh();
  vscode.window.showInformationMessage(`Molina: continuing "${project.name}".`);
}

/** Is this a new project, or a continuation? Asked when you open a folder with no active project. */
async function askProject(): Promise<void> {
  if (activeProject || !vscode.workspace.workspaceFolders?.[0]) return;
  const last = [...projects].reverse()[0];
  const choices = ['New project', ...(last ? [`Continue "${last.name}"`] : []), 'Not now'];
  const pick = await vscode.window.showInformationMessage('Molina: is this a NEW project you are starting?', ...choices);
  if (pick === 'New project') await vscode.commands.executeCommand('molina.startProject');
  else if (pick && last && pick.startsWith('Continue')) resumeProject(last);
}

/** Builds the report for the active project and seals it (signature + fingerprint). */
function sealedReport(chain: boolean): Record<string, unknown> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const project = activeProject as Project;
  const segments: Segment[] = [];
  const perFile: { path: string; typed: number; pasted: number; suspect: number }[] = [];
  for (const [key, t] of tracked) {
    const blank = blankChecker(t.lastText);
    segments.push(...segmentsFromLines(key, t.marks, blank));
    const c = countLines(t.marks, blank);
    if (c.typed + c.pasted + c.suspect > 0) perFile.push({ path: key, typed: c.typed, pasted: c.pasted, suspect: c.suspect });
  }
  const days = new Set([...Object.keys(focusByDay), ...events.map((e) => dayKey(e.t))]);
  const report = buildReport({
    workspace: folder?.name ?? 'workspace',
    project,
    commitMarkers,
    segments,
    totals: allTotals(),
    activeSeconds: Object.values(focusByDay).reduce((a, b) => a + b, 0),
    days: days.size,
    filesCreated: events.filter((e) => e.kind === 'created').length,
    perFile,
  });
  const previous = chain ? extContext.globalState.get<string>('molina.lastReportHash', '') : '';
  const sealed = seal(report, loadKey(dataFolder()), new Date().toISOString().slice(0, 19).replace('T', ' '), previous);
  if (chain) void extContext.globalState.update('molina.lastReportHash', (sealed.integrity as { hash: string }).hash);
  return sealed;
}

/** Writes the signed report as JSON, PDF and/or SQL into <project>/molina-reports. */
async function exportReport(format: 'json' | 'pdf' | 'sql' | 'all'): Promise<string[]> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder || !activeProject) {
    void vscode.window.showWarningMessage('Molina: start a project first.');
    return [];
  }
  const sealed = sealedReport(true);
  const key = loadKey(dataFolder());
  const dir = vscode.Uri.joinPath(folder.uri, 'molina-reports');
  await vscode.workspace.fs.createDirectory(dir);
  const base = `${activeProject.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'project'}-${new Date().toISOString().slice(0, 10)}`;
  const written: string[] = [];
  const write = async (ext: string, data: Buffer | string): Promise<void> => {
    const target = vscode.Uri.joinPath(dir, `${base}.${ext}`);
    await vscode.workspace.fs.writeFile(target, Buffer.from(data as string));
    written.push(target.fsPath);
  };
  // The JSON is always written: the PDF and SQL are checked against it.
  await write('json', JSON.stringify(sealed, null, 2));
  if (format === 'pdf' || format === 'all') await write('pdf', simplePdf(toPdfLines(sealed)));
  if (format === 'sql' || format === 'all') await write('sql', signText(toSql(sealed), key));
  const open = await vscode.window.showInformationMessage(`Molina: signed report saved in molina-reports (${written.map((w) => path.basename(w)).join(', ')}).`, 'Show folder');
  if (open) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(written[0]));
  return written;
}

/** Ends the active project: saves signed reports, sends the final one to the app, stops tracking. */
async function endProject(): Promise<void> {
  if (!activeProject) return void vscode.window.showInformationMessage('Molina: there is no active project.');
  const sure = await vscode.window.showWarningMessage(
    `End the project "${activeProject.name}"? Molina saves the final signed report and stops tracking until you start or continue a project.`,
    { modal: true },
    'End project',
  );
  if (sure !== 'End project') return;
  activeProject.ended = new Date().toISOString();
  saveState();
  writeReport(extContext);
  await exportReport('all');
  activeProject = null;
  tracked.clear();
  saveProjects();
  scheduleRefresh();
}

/** Checks a report file made by Molina. */
async function verifyReportFile(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Molina reports': ['json', 'sql'] } });
  if (!picked?.[0]) return;
  const key = loadKey(dataFolder());
  const text = Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8');
  let verdict: 'genuine' | 'modified' | 'unsigned';
  if (picked[0].fsPath.endsWith('.sql')) verdict = verifyText(text, key);
  else {
    try {
      verdict = verify(JSON.parse(text), key);
    } catch {
      return void vscode.window.showWarningMessage('Molina: that file is not a Molina report.');
    }
  }
  if (verdict === 'genuine') void vscode.window.showInformationMessage('Molina: GENUINE. This report is exactly as it was made.');
  else if (verdict === 'modified') void vscode.window.showErrorMessage('Molina: MODIFIED. This report was changed after it was made. Do not trust it.');
  else void vscode.window.showWarningMessage('Molina: UNSIGNED. This file has no Molina signature.');
}


// ---------------------------------------------------------------------------
// AI Coach (hosted AI with your own free API keys; it never marks your code)
// ---------------------------------------------------------------------------

const keyName = (id: string): string => `molina.key.${id}`;

/** Which providers have a key saved (only yes/no is kept in memory). */
async function refreshKeys(): Promise<void> {
  const found = new Set<string>();
  for (const p of PROVIDERS) if (await extContext.secrets.get(keyName(p.id))) found.add(p.id);
  keySet = found;
  scheduleRefresh();
}

/** Saves a key in VS Code's secret storage (it is never shown again). */
async function setAiKey(providerId?: string): Promise<void> {
  let id = providerId;
  if (!id) {
    const pick = await vscode.window.showQuickPick(PROVIDERS.map((p) => ({ label: p.name, description: p.note, id: p.id })), { placeHolder: 'Which provider is the key for?' });
    id = pick?.id;
  }
  const provider = PROVIDERS.find((p) => p.id === id);
  if (!provider) return;
  const key = await vscode.window.showInputBox({ prompt: `Paste your free ${provider.name} API key`, password: true, ignoreFocusOut: true });
  if (!key || key.trim() === '') return;
  await extContext.secrets.store(keyName(provider.id), key.trim());
  await refreshKeys();
  vscode.window.showInformationMessage(`Molina: ${provider.name} key saved. It is kept in VS Code's secret storage.`);
}

/** The data the Coach tab shows. */
function coachData(): DashboardData['coach'] {
  const today = todayLocal();
  const targets: { value: string; label: string }[] = [];
  for (const p of PROVIDERS) {
    if (!keySet.has(p.id)) continue;
    for (const m of p.models) targets.push({ value: `${p.id}/${m.id}`, label: `${p.name} · ${m.label}` });
  }
  const saved = extContext.globalState.get<string>('molina.aiTarget', '');
  return {
    targets,
    selected: targets.some((t) => t.value === saved) ? saved : targets[0]?.value ?? '',
    messages: coachMessages.slice(-30),
    keyRows: PROVIDERS.map((p) => ({ id: p.id, name: p.name, hasKey: keySet.has(p.id), usage: usageLabel(p, todayUsage(aiUsage, p.id, today)), signup: p.signup })),
    status: coachStatus,
    busy: coachBusy,
    fallback: vscode.workspace.getConfiguration('molina').get<boolean>('aiFallback', true),
  };
}

/** The code the user chose to share: their selection, or the whole current file. Nothing else is ever sent. */
function chosenCode(what: 'selection' | 'file'): string {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return '';
  const doc = editor.document;
  const text = what === 'selection' && !editor.selection.isEmpty ? doc.getText(editor.selection) : what === 'file' ? doc.getText() : '';
  return text ? `File: ${path.basename(doc.fileName)}\n\`\`\`\n${text.slice(0, 12_000)}\n\`\`\`` : '';
}

/** Sends a message to the Coach. Falls back to the next AI when one runs out. */
async function askCoach(question: string, attach: 'none' | 'selection' | 'file', target: string, fallback: boolean): Promise<void> {
  if (coachBusy || question.trim() === '') return;
  const consent = extContext.globalState.get<boolean>('molina.aiConsent', false);
  if (!consent) {
    const ok = await vscode.window.showWarningMessage('The AI Coach sends the message (and any code you choose to include) to the AI provider you picked. Nothing is sent automatically. Continue?', { modal: true }, 'I understand');
    if (ok !== 'I understand') return;
    await extContext.globalState.update('molina.aiConsent', true);
  }
  const first: Target | undefined = target.includes('/') ? { provider: target.split('/')[0], model: target.slice(target.indexOf('/') + 1) } : undefined;
  if (!first || !keySet.has(first.provider)) {
    coachStatus = 'Add a free key and pick an AI first (see "AI keys" below).';
    return scheduleRefresh();
  }
  await extContext.globalState.update('molina.aiTarget', target);
  const code = attach === 'none' ? '' : chosenCode(attach);
  const userText = code ? `${question}\n\n${code}` : question;
  const history: ChatMessage[] = coachMessages.slice(-12).map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  coachMessages.push({ role: 'user', content: code ? `${question}\n[sent: ${attach === 'file' ? 'current file' : 'selected code'}]` : question, provider: '', model: '' });
  coachBusy = true;
  coachStatus = 'Thinking...';
  scheduleRefresh();

  const today = todayLocal();
  const saved = (vscode.workspace.getConfiguration('molina').get<string>('aiFallbackOrder', '') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const order = fallback ? fallbackOrder(first, keySet, aiUsage, today, saved) : [first];
  const notes: string[] = [];
  const system = 'You are a patient coding coach for a student. Explain WHY, not only what. Be short. Point out mistakes kindly and show the fix. You only see what the student sends.';
  let answered = false;
  for (const t of order) {
    const provider = PROVIDERS.find((p) => p.id === t.provider);
    const key = await extContext.secrets.get(keyName(t.provider));
    if (!provider || !key) continue;
    try {
      const reply = await aiChat(provider.baseUrl, key, t.model, [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }]);
      aiUsage = recordUsage(aiUsage, provider.id, reply.tokens, reply.remRequests, reply.remTokens, today);
      coachMessages.push({ role: 'assistant', content: reply.text, provider: provider.name, model: t.model });
      answered = true;
      break;
    } catch (err) {
      const e = err as ChatError;
      if (e.kind === 'rate') {
        aiUsage = markExhausted(aiUsage, provider.id, today);
        notes.push(`${provider.name} ran out for now, continued with the next AI.`);
      } else if (e.kind === 'auth') notes.push(`${provider.name} rejected the key.`);
      else notes.push(`${provider.name}: ${e.message}`);
    }
  }
  void extContext.globalState.update('molina.aiUsage', aiUsage);
  coachBusy = false;
  coachStatus = answered ? notes.join(' ') : `No AI could answer. ${notes.join(' ')}`;
  scheduleRefresh();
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
    case 'setSetting': {
      // Only Molina's own settings can be changed from the dashboard.
      const allowed = ['highlights', 'explorerBadges', 'largeInsertChars', 'dataFolder', 'appCommand', 'watchClipboard', 'scanCommits', 'markStyle', 'aiFallback'];
      if (allowed.includes(String(m.key))) await cfg.update(String(m.key), m.value, vscode.ConfigurationTarget.Global);
      return;
    }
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
    case 'startProject': return void vscode.commands.executeCommand('molina.startProject');
    case 'endProject': return endProject();
    case 'continueProject': {
      const found = projects.find((p) => p.id === String(m.id ?? ''));
      if (found) resumeProject(found);
      return;
    }
    case 'exportReport': return void vscode.commands.executeCommand('molina.exportReport');
    case 'verifyReport': return verifyReportFile();
    case 'finishSetup': return finishSetup(m.fields as Record<string, unknown> | undefined);
    case 'runSetup':
      setupDone = false;
      await extContext.globalState.update('molina.setupDone', false);
      return scheduleRefresh();
    case 'runCommand': {
      // Only Molina's own commands can be run from the dashboard.
      const command = String(m.command ?? '');
      if (/^molina\.[A-Za-z]+$/.test(command)) await vscode.commands.executeCommand(command);
      return;
    }
    case 'aiSend': {
      const f = (m.fields ?? {}) as Record<string, unknown>;
      return askCoach(String(f.text ?? ''), f.withSelection ? 'selection' : 'none', String(f.target ?? ''), Boolean(f.fallback));
    }
    case 'aiReviewFile': {
      const f = (m.fields ?? {}) as Record<string, unknown>;
      return askCoach('Review this file for mistakes. Explain each problem simply and show how to fix it. Do not rewrite everything.', 'file', String(f.target ?? ''), Boolean(f.fallback));
    }
    case 'aiSetKey': return setAiKey(String(m.id ?? ''));
    case 'aiRemoveKey': {
      await extContext.secrets.delete(keyName(String(m.id ?? '')));
      return refreshKeys();
    }
    case 'aiClear': coachMessages = []; coachStatus = ''; return scheduleRefresh();
    case 'openLink': {
      const link = String(m.path ?? '');
      if (PROVIDERS.some((p) => p.signup === link)) await vscode.env.openExternal(vscode.Uri.parse(link));
      return;
    }
  }
}

/** Runs once when VS Code starts the extension. */
export function activate(context: vscode.ExtensionContext): void {
  extContext = context;
  const config = () => vscode.workspace.getConfiguration('molina');
  highlightsOn = config().get<boolean>('highlights', true);

  // Load what we recorded last time.
  localEvents = context.globalState.get<LocalEvent[]>('molina.localEvents', []);
  linkedCalendars = context.globalState.get<{ id: string; name: string; url: string }[]>('molina.calendars', []);
  setupDone = context.globalState.get<boolean>('molina.setupDone', false);

  // Projects: you choose when one starts and ends.
  projects = context.workspaceState.get<Project[]>('molina.projects', []);
  const activeId = context.workspaceState.get<string | null>('molina.activeProject', null);
  activeProject = projects.find((p) => p.id === activeId && !p.ended) ?? null;
  // Older versions had no projects: adopt that data as the first project.
  if (projects.length === 0 && context.workspaceState.get<unknown>('molina.events', undefined) !== undefined) {
    const legacy: Project = { id: 'first', name: 'First project', started: new Date().toISOString(), ended: null, kind: 'new' };
    projects.push(legacy);
    activeProject = legacy;
    for (const name of ['events', 'focusByFile', 'focusByDay', 'snapshot', 'marks']) {
      void context.workspaceState.update(`molina.p.first.${name}`, context.workspaceState.get<unknown>(`molina.${name}`, undefined));
    }
    saveProjects();
  }
  loadProjectData();
  createStyles();
  aiUsage = context.globalState.get<Usage>('molina.aiUsage', {});
  coachMessages = context.workspaceState.get('molina.coach', []);
  void refreshKeys();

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
        if (e.affectsConfiguration('molina.markStyle')) createStyles();
        scheduleRefresh();
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('molina.openDashboard', () => dashboard.openPanel()),
    vscode.commands.registerCommand('molina.setAiKey', () => setAiKey()),
    vscode.commands.registerCommand('molina.askAi', async () => {
      const q = await vscode.window.showInputBox({ prompt: 'Ask the AI Coach (your selected code is included)', ignoreFocusOut: true });
      if (!q) return;
      await showDashboard('coach');
      const target = extContext.globalState.get<string>('molina.aiTarget', '') || coachData().selected;
      await askCoach(q, 'selection', target, vscode.workspace.getConfiguration('molina').get<boolean>('aiFallback', true));
    }),
    vscode.commands.registerCommand('molina.reviewFile', async () => {
      await showDashboard('coach');
      const target = extContext.globalState.get<string>('molina.aiTarget', '') || coachData().selected;
      await askCoach('Review this file for mistakes. Explain each problem simply and show how to fix it. Do not rewrite everything.', 'file', target, vscode.workspace.getConfiguration('molina').get<boolean>('aiFallback', true));
    }),
    vscode.commands.registerCommand('molina.startProject', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return void vscode.window.showWarningMessage('Molina: open a folder first.');
      if (activeProject) {
        const end = await vscode.window.showWarningMessage(`"${activeProject.name}" is still active. End it and start a new project?`, { modal: true }, 'End it and start new');
        if (end !== 'End it and start new') return;
        await endProject();
        if (activeProject) return; // the user cancelled
      }
      const name = await vscode.window.showInputBox({ prompt: 'Name of the new project', value: folder.name, validateInput: (v) => (v.trim() ? undefined : 'Please type a name') });
      if (name) await startProject(name.trim());
    }),
    vscode.commands.registerCommand('molina.endProject', () => endProject()),
    vscode.commands.registerCommand('molina.continueProject', async () => {
      const ended = projects.filter((p) => p !== activeProject);
      if (ended.length === 0) return void vscode.window.showInformationMessage('Molina: there is no earlier project to continue.');
      const pick = await vscode.window.showQuickPick(ended.map((p) => ({ label: p.name, description: `started ${p.started.slice(0, 10)}`, project: p })), { placeHolder: 'Continue which project?' });
      if (pick) resumeProject(pick.project);
    }),
    vscode.commands.registerCommand('molina.exportReport', async () => {
      const pick = await vscode.window.showQuickPick(
        [{ label: 'All (JSON + PDF + SQL)', f: 'all' }, { label: 'JSON', f: 'json' }, { label: 'PDF (with a signed JSON copy)', f: 'pdf' }, { label: 'SQL', f: 'sql' }],
        { placeHolder: 'Export the signed report as...' },
      );
      if (pick) await exportReport(pick.f as 'json' | 'pdf' | 'sql' | 'all');
    }),
    vscode.commands.registerCommand('molina.verifyReport', () => verifyReportFile()),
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
      void context.workspaceState.update(pk('marks'), {});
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

  // Not tracking yet? Ask: is this a new project?
  if (setupDone && !activeProject) setTimeout(() => void askProject(), 2500);

  scanCommits();
  void refreshFileList().then(scheduleRefresh);
  scheduleRefresh();
}

/** Runs when VS Code closes: save what we recorded. */
export function deactivate(): void {
  saveState();
}
