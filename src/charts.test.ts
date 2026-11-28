/** charts.test.ts - tests for charts.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayBars, donut, esc, FileStat, splitBar, treeSvg } from './charts';
import { buildTree } from './tree';

test('esc makes text safe', () => {
  assert.equal(esc('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
});

test('donut shows the percent', () => {
  assert.ok(donut(75, true).includes('75%'));
  assert.ok(donut(100, false).includes('>-<'));
});

test('splitBar splits widths', () => {
  const html = splitBar(3, 1);
  assert.ok(html.includes('width:75.0%'));
  assert.ok(html.includes('width:25.0%'));
});

test('dayBars draws one bar per day', () => {
  const svg = dayBars([0, 10, 20], ['Mon', 'Tue', 'Wed']);
  assert.equal((svg.match(/<rect/g) ?? []).length, 3);
});

test('map colours files and makes them clickable', () => {
  const tree = buildTree(['src/a.py', 'src/b.py', 'c.py'], 'demo');
  const stats = new Map<string, FileStat>([
    ['src/a.py', { typed: 5, flagged: 0 }],
    ['src/b.py', { typed: 1, flagged: 4 }],
  ]);
  const svg = treeSvg(tree, stats);
  assert.ok(svg.includes('var(--ok)'));
  assert.ok(svg.includes('var(--bad)'));
  assert.ok(svg.includes('data-path="src/b.py"'));
});

test('map hides extra nodes', () => {
  const many = Array.from({ length: 50 }, (_, i) => `f${i}.txt`);
  assert.ok(treeSvg(buildTree(many), new Map(), 10).includes('more not shown'));
});
