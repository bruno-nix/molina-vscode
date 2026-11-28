/**
 * tree.ts - turns a list of file paths into a folder tree.
 *
 * Idea taken from OpenFlowKit ("paste a repo, see its map"): a project is
 * easier to understand as a picture. From one tree we make three views:
 *   - plain text (like the `tree` command)
 *   - Mermaid text (GitHub draws it inside README files)
 *   - the SVG map shown in the dashboard (see charts.ts)
 *
 * No VS Code code here, so it is easy to test.
 */

/** One folder or file in the tree. */
export interface TreeNode {
  name: string;
  path: string; // path from the project root, e.g. "src/app.py"
  isDir: boolean;
  children: TreeNode[];
}

/** Builds a tree from paths like ["src/a.py", "README.md"]. */
export function buildTree(paths: string[], rootName = 'project'): TreeNode {
  const root: TreeNode = { name: rootName, path: '', isDir: true, children: [] };

  for (const full of paths) {
    const parts = full.split('/').filter((p) => p !== '');
    let node = root;
    parts.forEach((part, i) => {
      const isLast = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join('/');
      let child = node.children.find((c) => c.name === part);
      if (!child) {
        child = { name: part, path, isDir: !isLast, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  sortTree(root);
  return root;
}

/** Folders first, then files, each in alphabetical order. */
function sortTree(node: TreeNode): void {
  node.children.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  node.children.forEach(sortTree);
}

/** How many files (not folders) are inside. */
export function countFiles(node: TreeNode): number {
  if (!node.isDir) return 1;
  return node.children.reduce((sum, c) => sum + countFiles(c), 0);
}

/** Draws the tree as text with lines, like the `tree` command. */
export function treeToText(root: TreeNode, maxLines = 200): string {
  const lines: string[] = [`${root.name}/`];

  const walk = (node: TreeNode, prefix: string): void => {
    node.children.forEach((child, i) => {
      if (lines.length >= maxLines) return;
      const last = i === node.children.length - 1;
      lines.push(`${prefix}${last ? '└── ' : '├── '}${child.name}${child.isDir ? '/' : ''}`);
      if (child.isDir) walk(child, prefix + (last ? '    ' : '│   '));
    });
  };
  walk(root, '');

  if (lines.length >= maxLines) lines.push('... (more files not shown)');
  return lines.join('\n');
}

/** Makes a Mermaid flowchart. At most `maxNodes` boxes so it stays readable. */
export function treeToMermaid(root: TreeNode, maxNodes = 80): string {
  const out: string[] = ['flowchart LR'];
  let counter = 0;
  let hidden = 0;

  // Mermaid labels cannot contain quotes, so remove them.
  const label = (text: string): string => text.replace(/["\[\]()]/g, '');

  const walk = (node: TreeNode, id: string): void => {
    for (const child of node.children) {
      if (counter >= maxNodes) {
        hidden += child.isDir ? countFiles(child) : 1;
        continue;
      }
      const childId = `n${++counter}`;
      // Folders get rounded boxes, files get square boxes.
      out.push(child.isDir ? `  ${childId}("${label(child.name)}/")` : `  ${childId}["${label(child.name)}"]`);
      out.push(`  ${id} --> ${childId}`);
      if (child.isDir) walk(child, childId);
    }
  };

  out.splice(1, 0, `  n0(("${label(root.name)}"))`);
  walk(root, 'n0');
  if (hidden > 0) {
    out.push(`  more["... ${hidden} more files"]`);
    out.push('  n0 -.-> more');
  }
  return out.join('\n');
}

/** What changed between two snapshots of the file list. */
export interface Drift {
  added: string[];
  removed: string[];
}

/** Compares an old file list with the current one. */
export function drift(oldFiles: string[], newFiles: string[]): Drift {
  const before = new Set(oldFiles);
  const after = new Set(newFiles);
  return {
    added: newFiles.filter((f) => !before.has(f)).sort(),
    removed: oldFiles.filter((f) => !after.has(f)).sort(),
  };
}
