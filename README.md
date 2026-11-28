# Molina for VS Code

Companion extension for the **Molina** study app. It watches how you write code,
shows it in a dashboard inside VS Code, and tells Molina which lines you typed
and which were pasted or inserted.

- **Green** line: you typed it. **Red** line: pasted, or inserted all at once.
- A **Molina icon** in the Activity Bar (left side) opens the dashboard.
- Files get a small badge in the Explorer: red `!` or green check.

## The dashboard

Click the Molina icon on the left. It works like a small phone app, with tabs at the bottom:

| Tab | What you see |
| --- | --- |
| **Overview** | A ring with the % you typed, coding time for the last 7 days, bars per folder, buttons for the main actions |
| **Files** | Every file with a green/red bar. Click one to open it at the first red line. "Only files with red lines" filter |
| **Map** | Your project as a picture: folders and files, coloured green or red. Click a file to open it. Copy as Mermaid, save as SVG, take a snapshot to see what changed |
| **Story** | Days worked, active time and recent activity. One button writes `PROJECT_STORY.md` |
| **Settings** | Colours on or off, Explorer badges, detection threshold, Molina folder, reset |

Press **Ctrl+Alt+M** (or the button in the view title) for a big version in an editor tab.
Everything is also in **Ctrl+Shift+P**: type "Molina".

## Project map and story (ideas from OpenFlowKit)

[OpenFlowKit](https://github.com/openflowkit/openflowkit) turns a repository into a map and exports diagrams as Mermaid.
Molina borrows those ideas for your own project:

- **Map**: the folder structure as a clickable picture, coloured by who wrote each file.
- **Copy Mermaid**: paste the structure into a README and GitHub draws it.
- **Snapshot and drift**: save the file list, and later see which files were added or removed.
- **Project story**: Molina quietly records files you create, save, rename and delete, plus active coding time.
  "Export story" writes `PROJECT_STORY.md` with the structure, a diagram, a day-by-day timeline,
  where the time went and authorship per file. Anyone can read it to see how you built the project.

## Install

```bash
code --install-extension molina-vscode-0.2.0.vsix
```

Then open your `molina-practice` folder in VS Code and write code as usual.

## How it reports to Molina

Every 30 seconds (and when you save), the extension writes
`~/.local/share/molina/inbox/<workspace>.json`. Molina reads it and shows the totals
in its **Reports** tab. Each project review also gets a note when its folder has
red lines.

The report contains file paths and line numbers only. **Your code is never stored or sent.**
The story data (file names, times) stays in VS Code's workspace storage on your computer.

## Commands (Ctrl+Shift+P)

| Command | What it does |
| --- | --- |
| Molina: Open Dashboard | The big view |
| Molina: Show Summary | Typed, pasted and inserted line counts |
| Molina: Send Report Now | Writes the report immediately |
| Molina: Toggle Highlights | Turns green and red colours on or off |
| Molina: Export Project Story | Writes `PROJECT_STORY.md` |
| Molina: Save Project Map as SVG | Writes `project-map.svg` |
| Molina: Copy Structure as Mermaid | Copies a Mermaid diagram |
| Molina: Take Structure Snapshot | Remembers the file list |
| Molina: Reset Tracking For This Workspace | Forgets all marks |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `molina.dataFolder` | empty | Molina data folder (empty = `~/.local/share/molina`) |
| `molina.highlights` | true | Show green and red lines |
| `molina.explorerBadges` | true | Show `!` and check marks in the Explorer |
| `molina.largeInsertChars` | 40 | Inserts this long that are not from your clipboard are marked suspect |

## How it decides

- Text equal to something you copied: **pasted** (red).
- A large chunk (40+ characters) that appears at once without a copy: **suspect** (red).
- Whole file rewritten by something outside the editor: changed lines **suspect** (red).
- Normal typing, Enter, auto-closing brackets: **typed** (green).
- Undo, redo and formatting keep the old colours.
- It also counts AI co-author lines in your last 30 git commits.

## Honest limits

This is evidence, not proof.
- Someone can retype AI code by hand and it will look typed.
- A very short paste can be missed.
- Nothing can see what happens outside VS Code.

Use it to keep yourself honest and to show your work, not to accuse anyone.

## Develop

```bash
npm install
npm test            # compile and run the tests
npm run package     # builds molina-vscode-0.2.0.vsix
```

Read the files in this order:
1. `src/origin.ts` - the rules (typed, pasted, suspect). No VS Code code.
2. `src/tree.ts` - folder tree, text and Mermaid, drift.
3. `src/story.ts` - writes the project story.
4. `src/charts.ts` - donut, bars and the project map (SVG).
5. `src/dashboard.ts` - the screen.
6. `src/extension.ts` - connects everything to VS Code.

## License

MIT
