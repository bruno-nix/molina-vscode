# Molina for VS Code

Companion extension for the **Molina** study app. It watches how you write code
and tells Molina which lines you typed and which were pasted or inserted.

- **Green** line: you typed it.
- **Red** line: pasted, or inserted all at once (AI completion, an agent, another tool).
- Status bar: `Molina 87% typed`. Click it for a summary.

## Install

```bash
code --install-extension molina-vscode-0.1.0.vsix
```

Then open your `molina-practice` folder in VS Code and write code as usual.

## How it reports to Molina

Every 30 seconds (and when you save), the extension writes
`~/.local/share/molina/inbox/<workspace>.json`. Molina reads it and shows the totals
in its **Reports** tab. Each project review also gets a note when its folder has
red lines.

The report contains file paths and line numbers only. **Your code is never stored or sent.**

## Commands (Ctrl+Shift+P)

| Command | What it does |
| --- | --- |
| Molina: Show Summary | Typed, pasted and inserted line counts |
| Molina: Send Report Now | Writes the report immediately |
| Molina: Toggle Highlights | Turns green and red colours on or off |
| Molina: Reset Tracking For This Workspace | Forgets all marks |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `molina.dataFolder` | empty | Molina data folder (empty = `~/.local/share/molina`) |
| `molina.highlights` | true | Show green and red lines |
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
npm run package     # builds molina-vscode-0.1.0.vsix
```

Start with `src/origin.ts`: it holds the rules and has no VS Code code.
`src/extension.ts` connects those rules to VS Code.

## License

MIT
