/**
 * charts.ts - small chart helpers that return HTML or SVG text.
 *
 * Only two colours carry meaning: green = typed by you, red = pasted or
 * inserted. Everything else uses the VS Code theme colours.
 * No chart library is needed: these are a few lines of SVG each.
 */

import { TreeNode } from './tree';

/** Makes text safe to put inside HTML. */
export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A ring: the green part is the share you typed. */
export function donut(percentTyped: number, hasData: boolean): string {
  const radius = 42;
  const circle = 2 * Math.PI * radius;
  const green = (circle * percentTyped) / 100;
  const base = hasData ? 'var(--bad)' : 'var(--muted)';
  const arc = hasData
    ? `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="var(--ok)" stroke-width="14"
         stroke-dasharray="${green.toFixed(2)} ${(circle - green).toFixed(2)}" transform="rotate(-90 60 60)"/>`
    : '';
  const label = hasData ? `${percentTyped}%` : '-';
  return `<svg viewBox="0 0 120 120" width="112" height="112" role="img" aria-label="${percentTyped}% typed">
    <circle cx="60" cy="60" r="${radius}" fill="none" stroke="${base}" stroke-width="14" opacity="${hasData ? 1 : 0.3}"/>
    ${arc}
    <text x="60" y="67" text-anchor="middle" font-size="22" fill="currentColor">${label}</text>
  </svg>`;
}

/** A thin bar split into green (typed) and red (flagged). */
export function splitBar(typed: number, flagged: number): string {
  const total = typed + flagged;
  const green = total === 0 ? 0 : (typed * 100) / total;
  const red = total === 0 ? 0 : 100 - green;
  return `<div class="bar" title="${typed} typed, ${flagged} flagged">
    <span class="g" style="width:${green.toFixed(1)}%"></span><span class="r" style="width:${red.toFixed(1)}%"></span>
  </div>`;
}

/** Bars for the last days. `values` are minutes. */
export function dayBars(values: number[], labels: string[]): string {
  const width = 300;
  const height = 90;
  const max = Math.max(1, ...values);
  const slot = width / values.length;
  const bars = values
    .map((v, i) => {
      const h = Math.round((v / max) * (height - 30));
      const x = i * slot + slot * 0.2;
      return `<g><title>${labels[i]}: ${v} min</title>
        <rect x="${x.toFixed(1)}" y="${height - 18 - h}" width="${(slot * 0.6).toFixed(1)}" height="${Math.max(h, v > 0 ? 2 : 0)}" rx="3" fill="var(--accent)"/>
        <text x="${(x + slot * 0.3).toFixed(1)}" y="${height - 4}" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(labels[i])}</text></g>`;
    })
    .join('');
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Minutes coded per day">${bars}</svg>`;
}

/** How much typed/flagged a file has (used to colour the map). */
export interface FileStat {
  typed: number;
  flagged: number;
}

// Layout numbers for the map.
const COL = 168;   // distance between levels
const ROW = 26;    // height of one row
const BOX_W = 150;
const BOX_H = 20;

/** Cuts long names so they fit in a box. */
function shorten(name: string, max = 22): string {
  return name.length <= max ? name : `${name.slice(0, max - 1)}…`;
}

/**
 * Draws the project as a left-to-right map (an idea from OpenFlowKit's repo map).
 * Folders are outlined boxes. Files are filled: green = typed by you,
 * red = has pasted/inserted lines, grey = not tracked. Click a file to open it.
 */
export function treeSvg(root: TreeNode, stats: Map<string, FileStat>, maxNodes = 150): string {
  type Placed = { node: TreeNode; depth: number; y: number; kids: Placed[] };
  let row = 0;
  let count = 0;
  let hidden = 0;
  let maxDepth = 0;

  // Place every node: leaves take the next row, parents sit in the middle of their children.
  const place = (node: TreeNode, depth: number): Placed => {
    maxDepth = Math.max(maxDepth, depth);
    const kids: Placed[] = [];
    for (const child of node.children) {
      if (count >= maxNodes) {
        hidden++;
        continue;
      }
      count++;
      kids.push(place(child, depth + 1));
    }
    const y = kids.length === 0 ? row++ : (kids[0].y + kids[kids.length - 1].y) / 2;
    return { node, depth, y, kids };
  };
  const tree = place(root, 0);
  if (hidden > 0) row++;

  const edges: string[] = [];
  const boxes: string[] = [];

  const draw = (p: Placed): void => {
    const x = p.depth * COL + 6;
    const y = p.y * ROW + 6;
    const { node } = p;

    let fill = 'none';
    let stroke = 'var(--muted)';
    if (!node.isDir) {
      const s = stats.get(node.path);
      if (s && s.flagged > 0) {
        fill = 'var(--bad-soft)';
        stroke = 'var(--bad)';
      } else if (s && s.typed > 0) {
        fill = 'var(--ok-soft)';
        stroke = 'var(--ok)';
      }
    }
    const label = shorten(node.name + (node.isDir && node.path !== '' ? '/' : ''));
    const rect = `<rect x="${x}" y="${y}" width="${BOX_W}" height="${BOX_H}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>
      <text x="${x + 8}" y="${y + 14}" font-size="11" fill="currentColor">${esc(label)}</text>`;
    boxes.push(
      node.isDir
        ? `<g><title>${esc(node.path || node.name)}</title>${rect}</g>`
        : `<g class="file" data-action="openFile" data-path="${esc(node.path)}"><title>${esc(node.path)}</title>${rect}</g>`,
    );

    for (const kid of p.kids) {
      const x2 = kid.depth * COL + 6;
      const y2 = kid.y * ROW + 6 + BOX_H / 2;
      const x1 = x + BOX_W;
      const y1 = y + BOX_H / 2;
      const mid = (x1 + x2) / 2;
      edges.push(`<path d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}" fill="none" stroke="var(--muted)" stroke-width="1" opacity="0.6"/>`);
      draw(kid);
    }
  };
  draw(tree);

  if (hidden > 0) {
    boxes.push(`<text x="${COL + 6}" y="${(row - 1) * ROW + 20}" font-size="11" fill="var(--muted)">… ${hidden} more not shown</text>`);
  }

  const width = (maxDepth + 1) * COL + 20;
  const height = Math.max(row, 1) * ROW + 12;
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Project map">${edges.join('')}${boxes.join('')}</svg>`;
}

/**
 * Capsule bars for the last days (rounded bars like the design reference).
 * `values` are minutes; the last bar is "today" and is drawn darker.
 */
export function capsuleBars(values: number[], labels: string[]): string {
  const max = Math.max(1, ...values);
  const bars = values
    .map((v, i) => {
      const height = v === 0 ? 0 : Math.max(14, Math.round((v / max) * 100));
      const today = i === values.length - 1 ? ' today' : '';
      return `<div class="cap-col" title="${esc(labels[i])}: ${v} min">
        <div class="cap-track"><div class="cap-fill${today}" style="height:${height}%"></div></div>
        <span>${esc(labels[i])}</span></div>`;
    })
    .join('');
  return `<div class="caps">${bars}</div>`;
}
