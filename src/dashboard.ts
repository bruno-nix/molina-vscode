/**
 * dashboard.ts - the Molina screen inside VS Code.
 *
 * It looks like a small phone app: pages (Overview, Files, Map, Story,
 * Settings) with a tab bar at the bottom. It lives in the side bar (click the
 * Molina icon in the Activity Bar) and can also open as a big editor tab.
 *
 * How it works:
 *   - extension.ts collects the numbers into a `DashboardData` object.
 *   - renderBody() turns that object into HTML text.
 *   - The webview shows it. Button clicks come back as messages.
 */

import * as vscode from 'vscode';
import { capsuleBars, donut, esc, splitBar, treeSvg, FileStat } from './charts';
import { calendarHtml } from './calview';
import { CalEvent } from './calendar';
import { AppState } from './appconfig';
import { prettyDay } from './dates';
import { icon } from './icons';
import { TreeNode } from './tree';
import { ActivityEvent } from './story';

/** One tracked file. */
export interface FileRow {
  path: string;
  typed: number;
  pasted: number;
  suspect: number;
  firstFlaggedLine: number; // 0 = none
}

/** Everything the screen shows. */
/** The AI Coach tab. */
export interface CoachData {
  targets: { value: string; label: string }[];
  selected: string;
  messages: { role: string; content: string; provider: string; model: string }[];
  keyRows: { id: string; name: string; hasKey: boolean; usage: string; signup: string }[];
  status: string;
  busy: boolean;
  fallback: boolean;
}

export interface DashboardData {
  workspace: string;
  hasWorkspace: boolean;
  typed: number;
  pasted: number;
  suspect: number;
  percentTyped: number;
  files: FileRow[];
  folders: { name: string; typed: number; flagged: number }[];
  untouchedFiles: number;
  commitMarkers: number;
  week: { labels: string[]; minutes: number[] };
  tree: TreeNode;
  treeStats: Map<string, FileStat>;
  fileCount: number;
  drift: { since: string; added: string[]; removed: string[] } | null;
  recentEvents: ActivityEvent[];
  activeMinutesTotal: number;
  daysWorked: number;
  settings: {
    highlights: boolean;
    explorerBadges: boolean;
    largeInsertChars: number;
    dataFolder: string;   // what the user typed (may be empty = automatic)
    resolvedFolder: string; // the folder actually used
    appCommand: string;
    watchClipboard: boolean;
    scanCommits: boolean;
    markStyle: string;
  };
  project: { id: string; name: string; started: string } | null;
  history: { id: string; name: string; started: string; ended: string | null }[];
  coach: CoachData;
  setupDone: boolean;
  app: AppState | null;
  calendarAnchor: string;
  today: string;
  events: CalEvent[];
  calendars: { id: string; name: string; url: string; count: number }[];
  calendarStatus: string;
}

/** Lets the dashboard ask the extension for data and report clicks. */
export interface Controller {
  getData(): DashboardData;
  handle(message: { type: string; [key: string]: unknown }): void;
}

/** Every command, with a plain explanation (shown on the Help page). */
export const COMMANDS: { id: string; title: string; text: string }[] = [
  { id: 'molina.openDashboard', title: 'Open Dashboard (big view)', text: 'Opens this screen in a large editor tab. Shortcut: Ctrl+Alt+M.' },
  { id: 'molina.showSummary', title: 'Show Summary', text: 'A quick popup: how many lines you typed, pasted or inserted at once.' },
  { id: 'molina.sendReport', title: 'Send Report Now', text: 'Sends the typed/pasted report to the Molina app right now. It also happens automatically every 30 seconds and when you save.' },
  { id: 'molina.toggleHighlights', title: 'Toggle Highlights', text: 'Turns the green (typed) and red (pasted or inserted) line colours on or off.' },
  { id: 'molina.startProject', title: 'Start New Project', text: 'Tells Molina a new project begins. Earlier work is never mixed in. Molina also asks this when you open a folder with no active project.' },
  { id: 'molina.endProject', title: 'End Project', text: 'Finishes the project: saves signed reports (JSON, PDF, SQL) in molina-reports, sends the final report to the app, and stops tracking.' },
  { id: 'molina.continueProject', title: 'Continue Earlier Project', text: 'Picks an earlier project up again and keeps adding to it.' },
  { id: 'molina.exportReport', title: 'Export Report', text: 'Saves a signed report as JSON, PDF or SQL. Any later edit to the file can be detected.' },
  { id: 'molina.verifyReport', title: 'Verify Report', text: 'Checks a Molina report file. Tells you if it is genuine or was modified.' },
  { id: 'molina.setAiKey', title: 'Add AI Key', text: 'Saves a free API key for an AI provider in VS Code\'s secret storage. The key is never shown again.' },
  { id: 'molina.askAi', title: 'Ask AI Coach About My Selection', text: 'Asks the coach about the code you selected. Only that text is sent, only when you run this.' },
  { id: 'molina.reviewFile', title: 'AI Coach Reviews My File', text: 'The coach reads the current file and explains mistakes in the Coach tab. It never marks or changes your code.' },
  { id: 'molina.exportStory', title: 'Export Project Story', text: 'Writes PROJECT_STORY.md in your project: structure, diagram, timeline and authorship. Share it so others can follow your work.' },
  { id: 'molina.saveMapSvg', title: 'Save Project Map as SVG', text: 'Saves the Map as a picture file (project-map.svg) you can put in a README.' },
  { id: 'molina.copyMermaid', title: 'Copy Structure as Mermaid', text: 'Copies the folder structure as text that GitHub draws as a diagram.' },
  { id: 'molina.takeSnapshot', title: 'Take Structure Snapshot', text: 'Remembers the current file list. The Map then shows which files were added or removed after it.' },
  { id: 'molina.refreshCalendars', title: 'Refresh Calendars', text: 'Downloads your linked calendars again (Google, Outlook ...).' },
  { id: 'molina.openApp', title: 'Open Molina App', text: 'Starts the Molina desktop app. Set the start command in Settings if needed.' },
  { id: 'molina.setup', title: 'Welcome and Setup', text: 'Shows the first-time setup again.' },
  { id: 'molina.help', title: 'Help', text: 'Opens this Help page.' },
  { id: 'molina.resetTracking', title: 'Reset Tracking For This Workspace', text: 'Forgets all green/red line marks for this project. Asks you to confirm.' },
];

/** A card with an icon, a title and some HTML inside. */
function card(title: string, ico: string, body: string, css = ''): string {
  return `<section class="card ${css}"><h3>${icon(ico, 18)}<span>${esc(title)}</span></h3>${body}</section>`;
}

/** The card that shows what the Molina app shares (or how to connect it). */
function appCard(d: DashboardData): string {
  if (!d.app) {
    return card(
      'Molina app',
      'link',
      `<p class="small muted">Not connected yet. Open the Molina app once. It shares your streak and plan here, and this extension sends it your typed vs pasted report.</p>
       <p class="small muted">Both must use the same data folder: <code>${esc(d.settings.resolvedFolder)}</code></p>
       <button class="btn primary" data-action="openApp">${icon('external', 16)} Open Molina app</button>`,
    );
  }
  const a = d.app;
  const goal = Math.max(1, a.goalMinutes);
  const percent = Math.min(100, Math.round((a.minutesToday * 100) / goal));
  return `<section class="card dark">
    <h3>${icon('flame', 18)}<span>From the Molina app</span></h3>
    <div class="stats3"><div><b>${a.streak}</b><span>day streak</span></div><div><b>${a.minutesToday}</b><span>min today</span></div><div><b>${a.projects.passed}/${a.projects.passed + a.projects.failed}</b><span>projects passed</span></div></div>
    <div class="meter"><i style="width:${percent}%"></i></div>
    <p class="small">${percent}% of your ${a.goalMinutes} minute goal</p>
    <button class="btn soft" data-action="openApp">${icon('external', 16)} Open Molina app</button>
  </section>`;
}

/** The card that shows the active project (or asks you to start one). */
function projectCard(d: DashboardData): string {
  if (d.project) {
    return card(
      'Project',
      'target',
      `<p><b>${esc(d.project.name)}</b></p>
       <p class="small muted">Started ${esc(prettyDay(d.project.started.slice(0, 10)))}. Molina records only this project.</p>
       <div class="actions tight">
         <button class="btn danger" data-action="endProject">End project</button>
         <button class="btn" data-action="startProject">New project</button>
         <button class="btn" data-action="exportReport">Export report</button>
         <button class="btn" data-action="verifyReport">Verify a report</button>
       </div>`,
    );
  }
  const earlier = d.history.map((h) => `<button class="btn small" data-action="continueProject" data-id="${esc(h.id)}">Continue ${esc(h.name)}</button>`).join(' ');
  return card(
    'No active project',
    'target',
    `<p class="small muted">Molina is not recording. Is this a new project? Start one so earlier work is never mixed in. When you finish, press End project: it saves signed reports.</p>
     <div class="actions tight"><button class="btn primary" data-action="startProject">Start a new project</button><button class="btn" data-action="verifyReport">Verify a report</button></div>
     ${earlier ? `<p class="small muted">Or continue an earlier one:</p>${earlier}` : ''}`,
    'warn',
  );
}

/** Page: Home. */
function overview(d: DashboardData): string {
  const flagged = d.pasted + d.suspect;
  const hasData = d.typed + flagged > 0;
  const next = d.events.filter((e) => e.day >= d.today).slice(0, 3);
  const comingUp = next.length
    ? next.map((e) => `<div class="event"><span class="muted small">${esc(prettyDay(e.day))}${e.start ? ' ' + esc(e.start) : ''}</span><span>${esc(e.title)}</span></div>`).join('')
    : '<p class="muted small">Nothing planned. Open Plan to add events or link a calendar.</p>';
  return `
  ${projectCard(d)}
  <section class="card hero">
    ${donut(d.percentTyped, hasData)}
    <div class="legend-col">
      <div><span class="dot g"></span><b>${d.typed}</b> typed by you</div>
      <div><span class="dot r"></span><b>${d.pasted}</b> pasted</div>
      <div><span class="dot r"></span><b>${d.suspect}</b> inserted at once</div>
      <div class="small">${hasData ? 'Lines you wrote in this workspace.' : 'Start coding. Your lines will appear here.'}</div>
    </div>
  </section>
  <section class="actions">
    <button class="btn primary" data-action="sendReport">${icon('check', 16)} Send report</button>
    <button class="btn" data-action="toggleHighlights">${icon('search', 16)} ${d.settings.highlights ? 'Hide' : 'Show'} colours</button>
    <button class="btn" data-action="exportStory">${icon('story', 16)} Export story</button>
    <button class="btn" data-action="openPanel">${icon('external', 16)} Big view</button>
  </section>
  ${appCard(d)}
  ${card('Coding time, last 7 days', 'progress', capsuleBars(d.week.minutes, d.week.labels))}
  ${card('Coming up', 'calendar', comingUp + '<button class="btn small" data-tab="calendar">Open plan</button>')}
  ${card('Folders', 'folder', d.folders.length === 0
      ? '<p class="muted">No edits yet.</p>'
      : d.folders.map((f) => `<div class="row"><div class="name">${esc(f.name)}</div>${splitBar(f.typed, f.flagged)}<div class="small muted">${f.typed} / ${f.flagged}</div></div>`).join('') + '<p class="small muted">Green = typed, red = pasted or inserted.</p>')}
  ${d.commitMarkers > 0 ? `<section class="card warn">${d.commitMarkers} recent git commit${d.commitMarkers === 1 ? '' : 's'} mention an AI tool.</section>` : ''}`;
}

/** Page: Files. */
function files(d: DashboardData): string {
  if (d.files.length === 0) {
    return card('Files', 'folder', '<p class="muted">No files tracked yet. Edit a file and it appears here.</p>');
  }
  const rows = [...d.files]
    .sort((a, b) => b.pasted + b.suspect - (a.pasted + a.suspect) || a.path.localeCompare(b.path))
    .map((f) => {
      const flagged = f.pasted + f.suspect;
      const line = f.firstFlaggedLine > 0 ? f.firstFlaggedLine : 1;
      return `<button class="file-row ${flagged > 0 ? 'has-red' : ''}" data-action="openFile" data-path="${esc(f.path)}" data-line="${line}">
        <div class="name">${esc(f.path)}</div>${splitBar(f.typed, flagged)}
        <div class="small muted">${f.typed} typed · ${flagged} flagged${flagged > 0 ? ` · first at line ${line}` : ''}</div></button>`;
    })
    .join('');
  return `${card('Files', 'folder', `<label class="switch"><input type="checkbox" id="onlyRed"> <span>Only files with red lines</span></label>
    <p class="small muted">Click a file to open it at the first red line.${d.untouchedFiles > 0 ? ` ${d.untouchedFiles} other files have no edits yet.` : ''}</p>`)}
    <section class="list">${rows}</section>`;
}

/** Page: Map. */
function map(d: DashboardData): string {
  const drift = d.drift
    ? `<p class="small">Since ${esc(d.drift.since)}: <b>${d.drift.added.length}</b> new, <b>${d.drift.removed.length}</b> removed.</p>
       ${d.drift.added.slice(0, 8).map((f) => `<div class="small">+ ${esc(f)}</div>`).join('')}${d.drift.removed.slice(0, 8).map((f) => `<div class="small">- ${esc(f)}</div>`).join('')}`
    : '<p class="small muted">No snapshot yet. Press "Take snapshot" to start tracking changes.</p>';
  return `${card('Project map', 'map', `<p class="small muted">${d.fileCount} files. Click a file to open it. Green = typed, red = has pasted lines.</p>
    <div class="actions tight"><button class="btn" data-action="copyMermaid">Copy Mermaid</button><button class="btn" data-action="saveSvg">Save as SVG</button><button class="btn" data-action="snapshot">Take snapshot</button></div>${drift}`)}
    <section class="map">${d.fileCount === 0 ? '<p class="muted">Open a folder with files to see its map.</p>' : treeSvg(d.tree, d.treeStats)}</section>`;
}

/** Page: Plan (calendar). */
function plan(d: DashboardData): string {
  const calendars = d.calendars.length
    ? d.calendars.map((c) => `<div class="row2"><div><b>${esc(c.name)}</b><div class="small muted">${c.count} events</div></div>
        <button class="icon-btn" title="Remove" data-action="removeCalendar" data-id="${esc(c.id)}">${icon('trash', 16)}</button></div>`).join('')
    : '<p class="small muted">No calendars linked yet.</p>';
  return `${calendarHtml(d.calendarAnchor, d.events, d.today)}
  ${card('Add an event', 'plus', `<div class="form">
      <input data-field="title" placeholder="Title">
      <div class="two"><input data-field="day" value="${esc(d.calendarAnchor)}" title="Date YYYY-MM-DD"><input data-field="start" placeholder="Start 09:00"></div>
      <input data-field="end" placeholder="End 10:00 (optional)">
      <button class="btn primary" data-action="addEvent" data-collect>Add event</button></div>`)}
  ${card('Linked calendars', 'link', `${calendars}<div class="form">
      <input data-field="name" placeholder="Name (for example School)">
      <input data-field="url" placeholder="ICS link (https:// or webcal://)">
      <div class="two"><button class="btn primary" data-action="addCalendar" data-collect>Add and sync</button><button class="btn" data-action="syncCalendars">${icon('refresh', 16)} Sync</button></div></div>
      <p class="small muted">${esc(d.calendarStatus)}</p>
      <p class="small muted">Google: Settings > your calendar > Integrate calendar > Secret address in iCal format. Outlook: Settings > Calendar > Shared calendars > Publish a calendar > ICS link.</p>`)}`;
}

/** Page: Story. */
function story(d: DashboardData): string {
  const hours = Math.floor(d.activeMinutesTotal / 60);
  const mins = d.activeMinutesTotal % 60;
  const events = d.recentEvents
    .map((e) => {
      const when = new Date(e.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      const what = e.kind === 'renamed' ? `renamed ${esc(e.path)} to ${esc(e.to ?? '')}` : `${e.kind} ${esc(e.path)}`;
      return `<div class="event"><span class="muted small">${when}</span><span>${what}</span></div>`;
    })
    .join('');
  return `${card('How you built this', 'story', `<p class="small muted">Molina records what you do. Export it as a story so others can follow your work.</p>
    <div class="stats3"><div><b>${d.daysWorked}</b><span>days</span></div><div><b>${hours}h ${mins}m</b><span>active</span></div><div><b>${d.fileCount}</b><span>files</span></div></div>
    <button class="btn primary" data-action="exportStory">Export PROJECT_STORY.md</button>`)}
  ${card('Recent activity', 'clock', events || '<p class="muted">Nothing recorded yet.</p>')}`;
}

/** A checkbox row that saves a setting right away. */
function toggle(key: string, label: string, on: boolean, hint = ''): string {
  return `<label class="switch"><input type="checkbox" data-setting="${key}" ${on ? 'checked' : ''}> <span>${esc(label)}${hint ? `<small class="muted block">${esc(hint)}</small>` : ''}</span></label>`;
}

/** Page: Coach (AI). */
function coach(d: DashboardData): string {
  const c = d.coach;
  const bubbles = c.messages.length
    ? c.messages.map((m) => `<div class="bubble ${m.role === 'user' ? 'me' : 'ai'}">${esc(m.content).replace(/\n/g, '<br>')}${m.role === 'user' ? '' : `<small class="muted block">via ${esc(m.provider)} · ${esc(m.model)}</small>`}</div>`).join('')
    : '<p class="muted small">Ask about your code or what you are learning. Nothing is sent until you press Send, and only the text you choose.</p>';
  const options = c.targets.length
    ? c.targets.map((t) => `<option value="${esc(t.value)}" ${t.value === c.selected ? 'selected' : ''}>${esc(t.label)}</option>`).join('')
    : '<option value="">Add a free key below first</option>';
  const keys = c.keyRows.map((k) => `<div class="row2"><div><b>${esc(k.name)}</b><div class="small muted">${k.hasKey ? 'Key saved' : 'No key'} · ${esc(k.usage)}</div></div>
      <div class="two-btn">${k.hasKey ? `<button class="btn small" data-action="aiRemoveKey" data-id="${esc(k.id)}">Remove</button>` : `<button class="btn small primary" data-action="aiSetKey" data-id="${esc(k.id)}">Add key</button><button class="btn small" data-action="openLink" data-path="${esc(k.signup)}">Get one</button>`}</div></div>`).join('');
  return `${card('AI Coach', 'chat', `<div class="chat">${bubbles}</div>
      <div class="form">
        <select data-field="target">${options}</select>
        <textarea data-field="text" rows="3" placeholder="Ask your coach..."></textarea>
        <label class="switch"><input type="checkbox" data-field="withSelection"> <span>Include the code I selected</span></label>
        <label class="switch"><input type="checkbox" data-field="fallback" ${c.fallback ? 'checked' : ''}> <span>Continue with another AI if this one runs out</span></label>
        <div class="two"><button class="btn primary" data-action="aiSend" data-collect ${c.busy ? 'disabled' : ''}>${c.busy ? 'Thinking...' : 'Send'}</button><button class="btn" data-action="aiReviewFile" data-collect>Review my file</button></div>
      </div>
      <p class="small muted">${esc(c.status)}</p>
      <div class="actions tight"><button class="btn small" data-action="aiClear">New conversation</button></div>`)}
  ${card('AI keys', 'shield', `<p class="small muted">Free AI services that run on their servers, not on your computer. Keys are kept in VS Code's secret storage and are never shown here. Free tiers have limits that change: Molina shows an estimate and moves to the next AI when one runs out. The Coach never marks or changes your code.</p>${keys}`)}`;
}

/** Page: Settings. */
function settings(d: DashboardData): string {
  const s = d.settings;
  return `${card('Display', 'settings', toggle('highlights', 'Allow marks in the editor', s.highlights) + toggle('explorerBadges', 'Show a small badge on files in the Explorer', s.explorerBadges)
      + `<label class="field">How lines are marked
        <select data-setting="markStyle">${[['off', 'No marks in the editor (default)'], ['gutter', 'Small dot in the margin only'], ['border', 'Thin stripe at the line start'], ['both', 'Margin dot + thin stripe'], ['background', 'Very light tint']].map(([v, l]) => `<option value="${v}" ${s.markStyle === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <small class="muted">Off by default: marks must never be confused with errors in your code. If you turn them on they use teal (typed) and violet (pasted), never red, and never touch the words.</small></label>`)}
  ${card('Privacy and detection', 'shield', toggle('watchClipboard', 'Compare pastes with my clipboard', s.watchClipboard, 'Needed to tell a paste from typing. The text is compared in memory and never saved or sent.')
      + toggle('scanCommits', 'Look for AI markers in git commits', s.scanCommits, 'Reads commit messages in this folder only.')
      + `<label class="field">Mark an insert as suspect from this many characters<input type="number" min="10" max="500" data-setting="largeInsertChars" value="${s.largeInsertChars}"></label>`)}
  ${card('Molina app', 'link', `<label class="field">Data folder (empty = automatic)<input type="text" data-setting="dataFolder" value="${esc(s.dataFolder)}" placeholder="${esc(s.resolvedFolder)}"></label>
      <p class="small muted">Using: <code>${esc(s.resolvedFolder)}</code></p>
      <label class="field">Command that starts the app<input type="text" data-setting="appCommand" value="${esc(s.appCommand)}"></label>
      <div class="actions tight"><button class="btn" data-action="chooseFolder">Choose folder</button><button class="btn" data-action="resetFolder">Automatic</button><button class="btn" data-action="openApp">${icon('external', 16)} Open app</button></div>`)}
  ${card('Actions', 'refresh', `<div class="actions tight"><button class="btn" data-action="refresh">Refresh</button><button class="btn" data-action="openSettings">All settings</button><button class="btn" data-action="runSetup">Setup again</button><button class="btn danger" data-action="resetTracking">Reset tracking</button></div>`)}`;
}

/** Page: Help. */
function help(): string {
  const commands = COMMANDS.map((c) => `<div class="cmd"><div><b>${esc(c.title)}</b><div class="small muted">${esc(c.text)}</div></div>
      <button class="btn small" data-action="runCommand" data-command="${esc(c.id)}">Run</button></div>`).join('');
  return `${card('Start here', 'help', `<ol class="steps small"><li>Open a project folder and write code as usual.</li><li>Your lines turn <b class="okc">green</b> when you type them and <b class="badc">red</b> when they are pasted or inserted at once.</li><li>Open <b>Files</b> to see which files have red lines, and <b>Map</b> to see the project.</li><li>The extension sends a report to the Molina app automatically.</li></ol>`)}
  ${card('Commands', 'search', `<p class="small muted">Press <b>Ctrl+Shift+P</b> and type <b>Molina</b> to see every command. Here is what each one does. Press Run to try it.</p>${commands}`)}
  ${card('Privacy', 'shield', '<p class="small">Reports contain file paths and line numbers only. Your code text is never saved or sent. Story data stays in VS Code storage on your computer. You can turn the clipboard check off in Settings.</p>')}
  ${card('Honest limits', 'target', '<p class="small">This shows evidence, not proof. Someone can retype AI code by hand and it will look typed. A very short paste can be missed. Use it to keep yourself honest and to show your work.</p>')}`;
}

/** First-run setup (shown instead of everything else until you finish). */
function setup(d: DashboardData): string {
  const s = d.settings;
  return `<div class="welcome"><h2>Welcome to Molina</h2><p class="muted">Three quick choices. You can change all of them later in Settings.</p></div>
  <div class="form">
  ${card('1. Where does the Molina app keep its data?', 'folder', `<p class="small muted">Reports for the app go here. Leave it empty to use the same folder the Molina app uses (found automatically).</p>
    <input data-field="dataFolder" placeholder="${esc(s.resolvedFolder)}" value="${esc(s.dataFolder)}">
    <button class="btn small" data-action="chooseFolder">Choose a folder</button>`)}
  ${card('2. What should Molina show?', 'settings', `<label class="switch"><input type="checkbox" data-field="highlights" ${s.highlights ? 'checked' : ''}> <span>Colour lines green (typed) and red (pasted or inserted)</span></label>
    <label class="switch"><input type="checkbox" data-field="explorerBadges" ${s.explorerBadges ? 'checked' : ''}> <span>Mark files in the Explorer</span></label>`)}
  ${card('3. Privacy', 'shield', `<label class="switch"><input type="checkbox" data-field="watchClipboard" ${s.watchClipboard ? 'checked' : ''}> <span>Compare pastes with my clipboard<small class="muted block">Needed to tell a paste from typing. Never saved or sent.</small></span></label>
    <label class="switch"><input type="checkbox" data-field="scanCommits" ${s.scanCommits ? 'checked' : ''}> <span>Look for AI markers in git commits</span></label>`)}
  ${card('Calendar (optional)', 'calendar', `<p class="small muted">Paste the ICS link of your Google or Outlook calendar. You can do this later in Plan.</p>
    <input data-field="name" placeholder="Name (for example School)"><input data-field="url" placeholder="ICS link">`)}
  <button class="btn primary big" data-action="finishSetup" data-collect>Finish setup</button>
  </div>`;
}

/** The HTML for all pages (the tab bar is in the shell). */
export function renderBody(d: DashboardData): string {
  if (!d.hasWorkspace) {
    return `<div class="page on" data-page="overview">${card('Open a folder', 'folder', '<p class="muted">Molina tracks the files in your workspace. Open a folder (File > Open Folder) to begin.</p>')}</div>`;
  }
  if (!d.setupDone) {
    return `<div class="page on" data-page="setup">${setup(d)}</div>`;
  }
  return [
    ['overview', overview(d)],
    ['files', files(d)],
    ['map', map(d)],
    ['calendar', plan(d)],
    ['coach', coach(d)],
    ['story', story(d)],
    ['settings', settings(d)],
    ['help', help()],
  ]
    .map(([id, html]) => `<div class="page" data-page="${id}">${html}</div>`)
    .join('');
}

/** The bottom tab bar entries: [page id, label, icon]. */
const TABS: [string, string, string][] = [
  ['overview', 'Home', 'dashboard'], ['files', 'Files', 'folder'], ['map', 'Map', 'map'], ['calendar', 'Plan', 'calendar'],
  ['coach', 'Coach', 'chat'], ['story', 'Story', 'story'], ['settings', 'Settings', 'settings'], ['help', 'Help', 'help'],
];

/** The fixed frame: styles, tab bar and the script that connects clicks. */
export function shell(nonce: string, cspSource: string): string {
  const nav = TABS.map(([id, label, ico]) => `<button data-tab="${id}" title="${label}">${icon(ico, 18)}<span>${label}</span></button>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --g1:#14532d; --g2:#1f7a4a; --g3:#2e9e62; --ok:#2ea043; --bad:#f85149; --ok-soft:rgba(46,160,67,.18); --bad-soft:rgba(248,81,73,.20);
          --muted:var(--vscode-descriptionForeground); --line:var(--vscode-widget-border, rgba(128,128,128,.28)); --accent:var(--g3);
          --card:var(--vscode-editorWidget-background, rgba(128,128,128,.07)); }
  * { box-sizing:border-box; }
  body { margin:0; padding:0 0 62px; color:var(--vscode-foreground); background:var(--vscode-sideBar-background, var(--vscode-editor-background)); font-family:var(--vscode-font-family); font-size:var(--vscode-font-size); }
  #app { padding:12px; max-width:980px; margin:0 auto; }
  .page { display:none; } .page.on { display:block; }
  .ico { vertical-align:middle; flex:none; }
  .card { border:1px solid var(--line); background:var(--card); border-radius:18px; padding:14px; margin-bottom:12px; }
  .card h3 { margin:0 0 10px; font-size:1em; display:flex; gap:8px; align-items:center; } .card h3 .ico { color:var(--g3); }
  .card.hero { display:flex; gap:16px; align-items:center; background:linear-gradient(135deg,var(--g1),var(--g3)); color:#fff; border:0; }
  .card.dark { background:linear-gradient(160deg,#0b2e1b,var(--g1)); color:#fff; border:0; } .card.dark h3 .ico, .card.hero .ico { color:#fff; }
  .card.warn { border-color:var(--bad); }
  .muted { color:var(--muted); } .card.dark .muted, .card.hero .muted { color:rgba(255,255,255,.75); } .small { font-size:.85em; } .block { display:block; }
  .legend-col > div { margin:3px 0; } .dot { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; } .dot.g{background:var(--ok);} .dot.r{background:var(--bad);}
  .card.hero svg text { fill:#fff; } .card.hero circle[stroke="var(--bad)"] { stroke:rgba(255,255,255,.28); }
  .actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; } .actions.tight { margin:8px 0 0; grid-template-columns:repeat(auto-fit,minmax(110px,1fr)); }
  .btn { min-width:0; text-align:center; padding:8px 12px; border-radius:999px; border:1px solid var(--line); cursor:pointer; color:var(--vscode-foreground); background:transparent; font:inherit; display:inline-flex; gap:6px; align-items:center; justify-content:center; }
  .btn:hover { background:var(--vscode-list-hoverBackground); } .btn.small { padding:5px 12px; font-size:.9em; }
  .btn.primary { background:var(--g2); color:#fff; border-color:transparent; } .btn.primary:hover { background:var(--g3); }
  .btn.soft { background:rgba(255,255,255,.18); color:#fff; border-color:transparent; } .btn.danger { border-color:var(--bad); color:var(--bad); } .btn.big { width:100%; padding:12px; }
  .icon-btn { width:30px; height:30px; border-radius:50%; border:1px solid var(--line); background:transparent; color:var(--vscode-foreground); cursor:pointer; display:inline-flex; align-items:center; justify-content:center; }
  .icon-btn:hover { background:var(--vscode-list-hoverBackground); }
  .row { display:grid; grid-template-columns:minmax(60px,110px) 1fr auto; gap:8px; align-items:center; margin:6px 0; } .row2 { display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--line); }
  .name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bar { display:flex; height:8px; border-radius:4px; overflow:hidden; background:var(--line); } .bar .g{background:var(--ok);} .bar .r{background:var(--bad);}
  .list { display:flex; flex-direction:column; gap:8px; margin-bottom:12px; }
  .file-row { text-align:left; width:100%; padding:10px; border-radius:14px; border:1px solid var(--line); background:var(--card); color:inherit; cursor:pointer; font:inherit; display:grid; gap:6px; }
  .file-row:hover { background:var(--vscode-list-hoverBackground); } .file-row.has-red { border-left:3px solid var(--bad); }
  .map { overflow:auto; border:1px solid var(--line); border-radius:18px; padding:8px; margin-bottom:12px; } .map svg .file { cursor:pointer; } .map svg .file:hover rect { stroke-width:2.4; }
  .stats3 { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin:6px 0 10px; text-align:center; } .stats3 b { display:block; font-size:1.5em; } .stats3 span { opacity:.75; font-size:.8em; }
  .meter { height:8px; border-radius:999px; background:rgba(255,255,255,.2); overflow:hidden; margin:6px 0; } .meter i { display:block; height:100%; background:#fff; border-radius:999px; }
  .event { display:flex; gap:10px; padding:4px 0; border-bottom:1px solid var(--line); } .event span:last-child { overflow:hidden; text-overflow:ellipsis; }
  .switch { display:flex; gap:8px; align-items:flex-start; margin:8px 0; } .field { display:grid; gap:6px; margin:8px 0; }
  input[type=text], input[type=number], input:not([type]) { padding:8px 10px; border-radius:10px; border:1px solid var(--line); color:inherit; background:var(--vscode-input-background); width:100%; font:inherit; }
  input[type=number] { width:130px; } select { padding:8px 10px; border-radius:10px; border:1px solid var(--line); color:inherit; background:var(--vscode-dropdown-background, var(--vscode-input-background)); width:100%; font:inherit; } .form { display:grid; gap:8px; } .two { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  code { word-break:break-all; font-family:var(--vscode-editor-font-family); font-size:.9em; }
  .cmd { display:flex; justify-content:space-between; gap:10px; align-items:center; padding:8px 0; border-bottom:1px solid var(--line); } .steps { padding-left:18px; margin:0; } .steps li { margin:4px 0; }
  .okc { color:var(--ok); } .badc { color:var(--bad); } .welcome h2 { margin:6px 0; }
  /* capsule chart */
  .caps { display:flex; gap:8px; align-items:flex-end; height:130px; } .cap-col { flex:1; display:flex; flex-direction:column; align-items:center; gap:4px; height:100%; }
  .cap-track { flex:1; width:100%; max-width:34px; background:var(--line); border-radius:999px; display:flex; align-items:flex-end; overflow:hidden; } .cap-fill { width:100%; background:var(--g3); border-radius:999px; } .cap-fill.today { background:var(--g1); }
  .cap-col span { font-size:.75em; color:var(--muted); }
  /* calendar */
  .cal-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; } .cal-head h3 { margin:0; font-size:1.2em; } .cal-nav { display:flex; gap:6px; align-items:center; }
  .chip { display:flex; justify-content:space-between; gap:4px; border-radius:12px; padding:6px 8px; margin:4px 0; color:#1c2b22; } .chip b { font-size:.85em; display:block; } .chip small { display:block; opacity:.75; font-size:.75em; }
  .chip-x { border:0; background:transparent; color:#1c2b22; cursor:pointer; padding:0; height:16px; }
  .chip-event,.dot.chip-event { background:#fde9b8; } .chip-imported,.dot.chip-imported { background:#cfe3f7; } .chip-task,.dot.chip-task { background:#d9d2f3; } .chip-study,.dot.chip-study { background:#cfeedd; }
  .wk-head,.wk-cols { display:grid; grid-template-columns:repeat(7,1fr); gap:6px; } .dayhead { text-align:center; border-radius:12px; padding:6px 2px; background:var(--line); } .dayhead.now { background:var(--g1); color:#fff; } .dayhead b { display:block; font-size:1.3em; } .dayhead small { opacity:.8; }
  .daycol { min-height:80px; }
  .daycard { display:flex; gap:12px; border-radius:18px; padding:12px; margin-bottom:10px; color:#1c2b22; } .day-a{background:#d9d2f3;} .day-b{background:#f2cfd6;} .day-c{background:#bfe6df;} .day-d{background:#e8edb8;}
  .dc-date { width:70px; flex:none; } .dc-date b { display:block; font-size:2.2em; line-height:1; } .dc-date span { font-weight:700; } .dc-items { flex:1; min-width:0; } .daycard .muted { color:rgba(28,43,34,.6); }
  .legend { display:flex; flex-wrap:wrap; gap:12px; margin-top:8px; font-size:.8em; color:var(--muted); } .legend .dot { margin-right:4px; vertical-align:middle; }
  @media (max-width:560px) { .cal-wide { display:none; } } @media (min-width:561px) { .cal-narrow { display:none; } }
  nav { position:fixed; bottom:0; left:0; right:0; display:flex; border-top:1px solid var(--line); background:var(--vscode-sideBar-background, var(--vscode-editor-background)); }
  nav button { flex:1; padding:8px 0 6px; border:0; background:transparent; color:var(--muted); cursor:pointer; font:inherit; font-size:.68em; display:flex; flex-direction:column; align-items:center; gap:2px; border-top:2px solid transparent; }
  nav button.on { color:var(--g3); border-top-color:var(--g3); } nav.hidden { display:none; }
  .chat { max-height:320px; overflow:auto; display:flex; flex-direction:column; gap:8px; margin-bottom:10px; }
  .bubble { padding:8px 10px; border-radius:14px; max-width:92%; word-break:break-word; } .bubble.me { align-self:flex-end; background:var(--g2); color:#fff; } .bubble.ai { align-self:flex-start; background:var(--line); }
  textarea { padding:8px 10px; border-radius:10px; border:1px solid var(--line); color:inherit; background:var(--vscode-input-background); width:100%; font:inherit; resize:vertical; }
  .two-btn { display:flex; gap:6px; } .btn:disabled { opacity:.5; cursor:default; }
  .only-red .file-row:not(.has-red) { display:none; }
</style></head>
<body>
<div id="app"><div class="card muted">Loading...</div></div>
<nav id="nav">${nav}</nav>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let tab = (vscode.getState() || {}).tab || 'overview';
  let onlyRed = (vscode.getState() || {}).onlyRed || false;

  // Show only the chosen page. During first-run setup there is just one page and no tab bar.
  function show() {
    const setupOnly = !!document.querySelector('.page[data-page=setup]');
    document.getElementById('nav').classList.toggle('hidden', setupOnly);
    document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', setupOnly ? p.dataset.page === 'setup' : p.dataset.page === tab));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const box = document.getElementById('onlyRed'); if (box) { box.checked = onlyRed; }
    document.body.classList.toggle('only-red', onlyRed);
  }

  // The extension sends fresh HTML whenever numbers change. Keep typed text in forms.
  window.addEventListener('message', e => {
    if (e.data.type === 'goto') { tab = e.data.tab; vscode.setState({ tab, onlyRed }); show(); return; }
    if (e.data.type !== 'render') return;
    const typing = document.activeElement && document.activeElement.matches && document.activeElement.matches('[data-field]');
    if (typing) return; // do not wipe what the user is typing
    document.getElementById('app').innerHTML = e.data.html; show();
  });

  // Gather the form fields next to a button.
  function collect(el) {
    const form = el.closest('.form') || document;
    const out = {};
    form.querySelectorAll('[data-field]').forEach(f => { out[f.dataset.field] = f.type === 'checkbox' ? f.checked : f.value; });
    return out;
  }

  // One click listener for every button.
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; vscode.setState({ tab, onlyRed }); show(); return; }
    const a = e.target.closest('[data-action]');
    if (a) {
      vscode.postMessage({ type: a.dataset.action, path: a.dataset.path, line: Number(a.dataset.line || 1), id: a.dataset.id, command: a.dataset.command,
        fields: a.hasAttribute('data-collect') ? collect(a) : undefined });
    }
  });

  // Checkboxes and inputs that save a setting right away.
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'onlyRed') { onlyRed = el.checked; vscode.setState({ tab, onlyRed }); show(); return; }
    if (el.dataset && el.dataset.setting) {
      const value = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? Number(el.value) : el.value);
      vscode.postMessage({ type: 'setSetting', key: el.dataset.setting, value });
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body></html>`;
}

/** Makes a random code that lets only our script run. */
function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

/**
 * Owns every open Molina screen (the side bar one and the big editor tab)
 * and keeps them all up to date.
 */
export class Dashboard implements vscode.WebviewViewProvider {
  static readonly viewType = 'molina.dashboard';
  private readonly webviews = new Set<vscode.Webview>();
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly controller: Controller) {}

  /** Called by VS Code when the side bar view opens. */
  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view.webview);
    view.onDidDispose(() => this.webviews.delete(view.webview));
    view.onDidChangeVisibility(() => view.visible && this.push());
  }

  /** Opens the big view as an editor tab (or focuses it). */
  openPanel(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel('molina.panel', 'Molina', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    this.panel = panel;
    this.attach(panel.webview);
    panel.onDidDispose(() => {
      this.webviews.delete(panel.webview);
      this.panel = undefined;
    });
  }

  /** Sets up one webview: scripts allowed, HTML, and message handling. */
  private attach(webview: vscode.Webview): void {
    webview.options = { enableScripts: true };
    webview.html = shell(makeNonce(), webview.cspSource);
    webview.onDidReceiveMessage((m) => {
      if (m.type === 'ready') {
        this.push();
      } else {
        this.controller.handle(m);
      }
    });
    this.webviews.add(webview);
  }

  /** Switches every open screen to a tab (for example "help"). */
  goto(tab: string): void {
    for (const w of this.webviews) void w.postMessage({ type: 'goto', tab });
  }

  /** Sends fresh numbers to every open screen. */
  push(): void {
    if (this.webviews.size === 0) return;
    const html = renderBody(this.controller.getData());
    for (const w of this.webviews) void w.postMessage({ type: 'render', html });
  }
}
