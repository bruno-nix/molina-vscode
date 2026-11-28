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
import { donut, dayBars, esc, splitBar, treeSvg, FileStat } from './charts';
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
  settings: { highlights: boolean; explorerBadges: boolean; largeInsertChars: number; dataFolder: string };
}

/** Lets the dashboard ask the extension for data and report clicks. */
export interface Controller {
  getData(): DashboardData;
  handle(message: { type: string; [key: string]: unknown }): void;
}

/** Page: Overview. */
function overview(d: DashboardData): string {
  const flagged = d.pasted + d.suspect;
  const hasData = d.typed + flagged > 0;
  return `
  <section class="card hero">
    ${donut(d.percentTyped, hasData)}
    <div class="legend">
      <div><span class="dot g"></span><b>${d.typed}</b> typed by you</div>
      <div><span class="dot r"></span><b>${d.pasted}</b> pasted</div>
      <div><span class="dot r"></span><b>${d.suspect}</b> inserted at once</div>
      <div class="muted small">${hasData ? 'Lines you wrote in this workspace.' : 'Start coding. Your lines will appear here.'}</div>
    </div>
  </section>

  <section class="actions">
    <button class="btn primary" data-action="sendReport">Send report</button>
    <button class="btn" data-action="toggleHighlights">${d.settings.highlights ? 'Hide' : 'Show'} colours</button>
    <button class="btn" data-action="exportStory">Export story</button>
    <button class="btn" data-action="openPanel">Open big view</button>
  </section>

  <section class="card">
    <h3>Coding time, last 7 days</h3>
    ${dayBars(d.week.minutes, d.week.labels)}
  </section>

  <section class="card">
    <h3>Folders</h3>
    ${
      d.folders.length === 0
        ? '<p class="muted">No edits yet.</p>'
        : d.folders
            .map((f) => `<div class="row"><div class="name">${esc(f.name)}</div>${splitBar(f.typed, f.flagged)}<div class="small muted">${f.typed} / ${f.flagged}</div></div>`)
            .join('')
    }
    <p class="small muted">Green = typed, red = pasted or inserted.</p>
  </section>

  ${d.commitMarkers > 0 ? `<section class="card warn">${d.commitMarkers} recent git commit${d.commitMarkers === 1 ? '' : 's'} mention an AI tool.</section>` : ''}
  `;
}

/** Page: Files. */
function files(d: DashboardData): string {
  if (d.files.length === 0) {
    return '<section class="card"><p class="muted">No files tracked yet. Edit a file and it appears here.</p></section>';
  }
  const rows = [...d.files]
    .sort((a, b) => b.pasted + b.suspect - (a.pasted + a.suspect) || a.path.localeCompare(b.path))
    .map((f) => {
      const flagged = f.pasted + f.suspect;
      const line = f.firstFlaggedLine > 0 ? f.firstFlaggedLine : 1;
      return `<button class="file-row ${flagged > 0 ? 'has-red' : ''}" data-action="openFile" data-path="${esc(f.path)}" data-line="${line}">
        <div class="name">${esc(f.path)}</div>
        ${splitBar(f.typed, flagged)}
        <div class="small muted">${f.typed} typed · ${flagged} flagged${flagged > 0 ? ` · first at line ${line}` : ''}</div>
      </button>`;
    })
    .join('');
  return `
  <section class="card">
    <label class="switch"><input type="checkbox" id="onlyRed"> <span>Only files with red lines</span></label>
    <p class="small muted">Click a file to open it at the first red line.${d.untouchedFiles > 0 ? ` ${d.untouchedFiles} other files have no edits yet.` : ''}</p>
  </section>
  <section class="list">${rows}</section>`;
}

/** Page: Map. */
function map(d: DashboardData): string {
  const drift = d.drift
    ? `<p class="small">Since ${esc(d.drift.since)}: <b>${d.drift.added.length}</b> new file${d.drift.added.length === 1 ? '' : 's'}, <b>${d.drift.removed.length}</b> removed.</p>
       ${d.drift.added.slice(0, 8).map((f) => `<div class="small">+ ${esc(f)}</div>`).join('')}
       ${d.drift.removed.slice(0, 8).map((f) => `<div class="small">- ${esc(f)}</div>`).join('')}`
    : '<p class="small muted">No snapshot yet. Press "Take snapshot" to start tracking what changes.</p>';
  return `
  <section class="card">
    <h3>Project map</h3>
    <p class="small muted">${d.fileCount} files. Click a file to open it. Green = typed, red = has pasted lines.</p>
    <div class="actions tight">
      <button class="btn" data-action="copyMermaid">Copy Mermaid</button>
      <button class="btn" data-action="saveSvg">Save as SVG</button>
      <button class="btn" data-action="snapshot">Take snapshot</button>
    </div>
    ${drift}
  </section>
  <section class="map">${d.fileCount === 0 ? '<p class="muted">Open a folder with files to see its map.</p>' : treeSvg(d.tree, d.treeStats)}</section>`;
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
  return `
  <section class="card">
    <h3>How you built this</h3>
    <p class="small muted">Molina records what you do. Export it as a story so others can follow your work.</p>
    <div class="stats">
      <div><b>${d.daysWorked}</b><span>days</span></div>
      <div><b>${hours}h ${mins}m</b><span>active</span></div>
      <div><b>${d.fileCount}</b><span>files</span></div>
    </div>
    <button class="btn primary" data-action="exportStory">Export PROJECT_STORY.md</button>
  </section>
  <section class="card">
    <h3>Recent activity</h3>
    ${events || '<p class="muted">Nothing recorded yet.</p>'}
  </section>`;
}

/** Page: Settings. */
function settings(d: DashboardData): string {
  return `
  <section class="card">
    <h3>Display</h3>
    <label class="switch"><input type="checkbox" data-setting="highlights" ${d.settings.highlights ? 'checked' : ''}> <span>Colour lines in the editor</span></label>
    <label class="switch"><input type="checkbox" data-setting="explorerBadges" ${d.settings.explorerBadges ? 'checked' : ''}> <span>Mark files in the Explorer</span></label>
  </section>
  <section class="card">
    <h3>Detection</h3>
    <label class="field">Mark an insert as suspect from this many characters
      <input type="number" min="10" max="500" data-setting="largeInsertChars" value="${d.settings.largeInsertChars}">
    </label>
  </section>
  <section class="card">
    <h3>Molina app folder</h3>
    <p class="small muted">Reports are saved here for the Molina app.</p>
    <div class="path">${esc(d.settings.dataFolder)}</div>
    <div class="actions tight">
      <button class="btn" data-action="chooseFolder">Choose folder</button>
      <button class="btn" data-action="resetFolder">Use default</button>
    </div>
  </section>
  <section class="card">
    <h3>Actions</h3>
    <div class="actions tight">
      <button class="btn" data-action="refresh">Refresh</button>
      <button class="btn" data-action="openSettings">All settings</button>
      <button class="btn danger" data-action="resetTracking">Reset tracking</button>
    </div>
  </section>
  <section class="card">
    <h3>Shortcuts</h3>
    <div class="small">Ctrl+Alt+M &nbsp; open the big view</div>
    <div class="small">Ctrl+Shift+P &nbsp; type "Molina" for every command</div>
  </section>`;
}

/** The HTML for all pages (the tab bar is in the shell). */
export function renderBody(d: DashboardData): string {
  if (!d.hasWorkspace) {
    return '<section class="card"><h3>Open a folder</h3><p class="muted">Molina tracks the files in your workspace. Open a folder (File > Open Folder) to begin.</p></section>';
  }
  return [
    ['overview', overview(d)],
    ['files', files(d)],
    ['map', map(d)],
    ['story', story(d)],
    ['settings', settings(d)],
  ]
    .map(([id, html]) => `<div class="page" data-page="${id}">${html}</div>`)
    .join('');
}

/** The fixed frame: styles, tab bar and the script that connects clicks. */
export function shell(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --ok:#2ea043; --bad:#f85149; --ok-soft:rgba(46,160,67,.18); --bad-soft:rgba(248,81,73,.20);
          --accent:var(--vscode-focusBorder, #3584e4); --muted:var(--vscode-descriptionForeground); --line:var(--vscode-widget-border, rgba(128,128,128,.3)); }
  * { box-sizing: border-box; }
  body { margin:0; padding:0 0 64px; color:var(--vscode-foreground); background:var(--vscode-sideBar-background, var(--vscode-editor-background));
         font-family:var(--vscode-font-family); font-size:var(--vscode-font-size); }
  #app { padding:12px; max-width:760px; margin:0 auto; }
  .page { display:none; } .page.on { display:block; }
  .card { border:1px solid var(--line); border-radius:10px; padding:12px; margin-bottom:12px; }
  .card.warn { border-color:var(--bad); }
  h3 { margin:0 0 8px; font-size:1em; }
  .muted { color:var(--muted); } .small { font-size:.85em; }
  .hero { display:flex; gap:16px; align-items:center; }
  .legend > div { margin:3px 0; }
  .dot { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; } .dot.g{background:var(--ok);} .dot.r{background:var(--bad);}
  .actions { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; } .actions.tight { margin:8px 0 0; grid-template-columns:repeat(auto-fit,minmax(110px,1fr)); }
  .btn { padding:8px 10px; border-radius:8px; border:1px solid var(--line); cursor:pointer; color:var(--vscode-button-secondaryForeground, inherit); background:var(--vscode-button-secondaryBackground, transparent); font:inherit; }
  .btn:hover { filter:brightness(1.15); }
  .btn.primary { background:var(--vscode-button-background); color:var(--vscode-button-foreground); border-color:transparent; }
  .btn.danger { border-color:var(--bad); color:var(--bad); }
  .row { display:grid; grid-template-columns:minmax(60px,110px) 1fr auto; gap:8px; align-items:center; margin:6px 0; }
  .name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bar { display:flex; height:8px; border-radius:4px; overflow:hidden; background:var(--line); } .bar .g{background:var(--ok);} .bar .r{background:var(--bad);}
  .list { display:flex; flex-direction:column; gap:8px; }
  .file-row { text-align:left; width:100%; padding:10px; border-radius:10px; border:1px solid var(--line); background:transparent; color:inherit; cursor:pointer; font:inherit; display:grid; gap:6px; }
  .file-row:hover { background:var(--vscode-list-hoverBackground); } .file-row.has-red { border-left:3px solid var(--bad); }
  .map { overflow:auto; border:1px solid var(--line); border-radius:10px; padding:8px; } .map svg .file { cursor:pointer; } .map svg .file:hover rect { stroke-width:2.4; }
  .stats { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin:10px 0; text-align:center; } .stats b { display:block; font-size:1.3em; } .stats span { color:var(--muted); font-size:.8em; }
  .event { display:flex; gap:10px; padding:3px 0; border-bottom:1px solid var(--line); } .event span:last-child { overflow:hidden; text-overflow:ellipsis; }
  .switch { display:flex; gap:8px; align-items:center; margin:6px 0; }
  .field { display:grid; gap:6px; } input[type=number] { padding:6px; border-radius:6px; border:1px solid var(--line); color:inherit; background:var(--vscode-input-background); width:120px; }
  .path { word-break:break-all; padding:6px 8px; border:1px solid var(--line); border-radius:6px; font-family:var(--vscode-editor-font-family); font-size:.85em; }
  nav { position:fixed; bottom:0; left:0; right:0; display:flex; border-top:1px solid var(--line); background:var(--vscode-sideBar-background, var(--vscode-editor-background)); }
  nav button { flex:1; padding:10px 2px; border:0; background:transparent; color:var(--muted); cursor:pointer; font:inherit; font-size:.85em; border-top:2px solid transparent; }
  nav button.on { color:var(--vscode-foreground); border-top-color:var(--accent); }
  .only-red .file-row:not(.has-red) { display:none; }
</style></head>
<body>
<div id="app"><div class="card muted">Loading...</div></div>
<nav>
  <button data-tab="overview">Overview</button><button data-tab="files">Files</button><button data-tab="map">Map</button>
  <button data-tab="story">Story</button><button data-tab="settings">Settings</button>
</nav>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let tab = (vscode.getState() || {}).tab || 'overview';
  let onlyRed = (vscode.getState() || {}).onlyRed || false;

  // Show only the chosen page and highlight its tab.
  function show() {
    document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.dataset.page === tab));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const box = document.getElementById('onlyRed');
    if (box) { box.checked = onlyRed; }
    document.body.classList.toggle('only-red', onlyRed);
  }

  // The extension sends fresh HTML whenever numbers change.
  window.addEventListener('message', e => {
    if (e.data.type === 'render') { document.getElementById('app').innerHTML = e.data.html; show(); }
  });

  // One click listener for every button.
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; vscode.setState({ tab, onlyRed }); show(); return; }
    const a = e.target.closest('[data-action]');
    if (a) {
      vscode.postMessage({ type: a.dataset.action, path: a.dataset.path, line: Number(a.dataset.line || 1) });
    }
  });

  // Checkboxes and numbers.
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'onlyRed') { onlyRed = el.checked; vscode.setState({ tab, onlyRed }); show(); return; }
    if (el.dataset && el.dataset.setting) {
      vscode.postMessage({ type: 'setSetting', key: el.dataset.setting, value: el.type === 'checkbox' ? el.checked : Number(el.value) });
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

  /** Sends fresh numbers to every open screen. */
  push(): void {
    if (this.webviews.size === 0) return;
    const html = renderBody(this.controller.getData());
    for (const w of this.webviews) void w.postMessage({ type: 'render', html });
  }
}
