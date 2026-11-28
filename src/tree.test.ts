/** tree.test.ts - tests for tree.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, countFiles, drift, treeToMermaid, treeToText } from './tree';

const files = ['src/app.py', 'src/util/helpers.py', 'README.md', 'tests/test_app.py'];

test('builds a tree with folders first', () => {
  const root = buildTree(files, 'demo');
  assert.deepEqual(root.children.map((c) => c.name), ['src', 'tests', 'README.md']);
  assert.equal(countFiles(root), 4);
});

test('draws text with branches', () => {
  const text = treeToText(buildTree(files, 'demo'));
  assert.ok(text.startsWith('demo/'));
  assert.ok(text.includes('├── src/'));
  assert.ok(text.includes('└── README.md'));
});

test('makes a Mermaid flowchart', () => {
  const m = treeToMermaid(buildTree(files, 'demo'));
  assert.ok(m.startsWith('flowchart LR'));
  assert.ok(m.includes('["app.py"]'));
  assert.ok(m.includes('-->'));
});

test('Mermaid limits the number of boxes', () => {
  const many = Array.from({ length: 200 }, (_, i) => `f${i}.txt`);
  const m = treeToMermaid(buildTree(many), 10);
  assert.ok(m.includes('more files'));
});

test('drift finds added and removed files', () => {
  assert.deepEqual(drift(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'] });
});
