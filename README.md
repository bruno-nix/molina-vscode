# Molina for VS Code

Companion extension for the **Molina** study app. It watches how you write code,
shows it in a dashboard inside VS Code, and tells Molina which lines you typed
and which were pasted or inserted.

- **Green** line: you typed it. **Red** line: pasted, or inserted all at once.
- A **Molina icon** in the Activity Bar (left side) opens the dashboard.
- Files get a small badge in the Explorer: red `!` or green check.

## AI Coach (free hosted AI, nothing runs on your laptop)

The **Coach** tab chats with free AI providers that use API keys (Groq, Google Gemini, Cerebras, OpenRouter free models, Mistral, Hugging Face, SambaNova, Cohere).
- Paste a free key with **Molina: Add AI Key**. Keys live in VS Code's secret storage and are never shown in the dashboard.
- It shows what is left today (from the provider's own limits when it sends them, otherwise an estimate). **No hosted AI is truly unlimited for free**; free tiers have daily limits that change.
- If an AI runs out, the conversation **continues with the next AI** that has a key.
- **Ask AI Coach About My Selection** and **AI Coach Reviews My File** send only the code you choose, only when you run them (you confirm once).
- The Coach explains mistakes in its own tab. **It never marks, underlines or edits your code.**

## Editor marks are off by default

Red lines in the editor can look like errors in your code, so Molina does **not** mark your code by default.
You can still see typed vs pasted in the dashboard (Files tab, with a button that jumps to the lines).
If you want marks, Settings > "How lines are marked" offers a small margin dot, a thin stripe or a very light tint in **teal and violet, never red**, and never on the words themselves.

## Projects: you decide when one starts and ends

Molina only records while a project is active, so old work is never mixed into new work.
- When you open a folder with no active project, Molina asks: **is this a new project?** (New, Continue the last one, or Not now).
- **Molina: Start New Project** starts a clean one. **Molina: End Project** finishes it: it saves signed reports (JSON, PDF, SQL) in `molina-reports/`, sends the final report to the app, and stops tracking.
- **Continue Earlier Project** picks an old one up again. Each project has its own marks, timeline and reports.

## Signed reports

Reports are signed (SHA-256 fingerprint + HMAC) with the same secret key the Molina app uses (`<data folder>/keys/report.key`).
Edit a report afterwards and **Molina: Verify Report** (or the app) shows MODIFIED. The PDF prints its Report ID and is saved with a signed JSON copy.
Honest limit: anyone with the key file can re-sign a changed report. This detects edits; it is not an unbreakable seal.

## Colours that keep your syntax colours

In the dashboard, green = typed by you and red = pasted or inserted at once (inside Molina's own panel only).

## First time: setup

After installing, the Molina side bar opens by itself with a short setup. Nothing is decided for you:

1. **Data folder**: where the Molina app keeps its data (empty = found automatically from the app's own choice).
2. **What to show**: green/red line colours, Explorer marks.
3. **Privacy**: compare pastes with your clipboard (needed to tell paste from typing, never saved or sent) and look for AI markers in git commits.
4. **Calendar** (optional): paste the ICS link of your Google or Outlook calendar.

Run it again any time: Ctrl+Shift+P, then **Molina: Welcome and Setup**.

## The dashboard

Click the Molina icon on the left. It works like a small phone app, with a tab bar at the bottom:

| Tab | What you see |
| --- | --- |
| **Home** | A ring with the % you typed, what the Molina app shares (streak, minutes, projects), coding time for 7 days as capsule bars, what is coming up, folders |
| **Files** | Every file with a green/red bar. Click one to open it at the first red line |
| **Map** | Your project as a clickable picture, coloured green or red. Copy as Mermaid, save as SVG, snapshots |
| **Plan** | A calendar: a week of columns when the panel is wide, coloured day cards when it is narrow. Add your own events, link Google/Outlook calendars (ICS link). Also shows tasks from the Molina app |
| **Story** | Days worked, active time, recent activity, and the `PROJECT_STORY.md` export |
| **Settings** | Colours, Explorer badges, privacy switches, data folder, the command that starts the app |
| **Help** | What every command does, with a Run button for each |

Press **Ctrl+Alt+M** for a big version in an editor tab. Everything is also in **Ctrl+Shift+P**: type "Molina".

## Talking to the Molina app

- The extension sends reports to the app (typed vs pasted lines per file).
- The app shares a summary (streak, minutes today, upcoming events) in `state.json`, shown on Home and Plan.
- **Open Molina app** starts the app. The start command is a setting (`molina.appCommand`); for Flatpak use `flatpak run io.github.brunonix.Molina`.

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
code --install-extension molina-vscode-0.5.0.vsix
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
| Molina: Refresh Calendars | Downloads linked calendars again |
| Molina: Open Molina App | Starts the app |
| Molina: Welcome and Setup | First-time setup again |
| Molina: Help | Opens the Help tab |
| Molina: Start New Project / End Project / Continue Earlier Project | Choose when a project starts and ends |
| Molina: Export Signed Report (JSON, PDF, SQL) | Saves signed reports in `molina-reports/` |
| Molina: Verify Report | Tells you if a report file was modified |
| Molina: Add AI Key / Ask AI Coach About My Selection / AI Coach Reviews My File | The AI Coach |
| Molina: Reset Tracking For This Workspace | Forgets all marks |

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `molina.dataFolder` | empty | Molina data folder (empty = the app's choice from `~/.config/molina/config`, else `~/.local/share/molina`) |
| `molina.appCommand` | `molina` | Command that starts the Molina app |
| `molina.watchClipboard` | true | Compare pastes with your clipboard (never saved or sent) |
| `molina.scanCommits` | true | Look for AI markers in recent git commits |
| `molina.highlights` | true | Mark typed and pasted lines |
| `molina.markStyle` | off | `off`, `gutter`, `border`, `both` or `background` (teal/violet, never red) |
| `molina.aiFallback` | true | Continue with another AI when one runs out |
| `molina.aiFallbackOrder` | empty | Provider ids to try next, e.g. `groq,cerebras,google` |
| `molina.explorerBadges` | false | Small badge on files in the Explorer |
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
npm run package     # builds molina-vscode-0.5.0.vsix
```

Read the files in this order:
1. `src/origin.ts` - the rules (typed, pasted, suspect). No VS Code code.
2. `src/tree.ts` - folder tree, text and Mermaid, drift.
3. `src/story.ts` - writes the project story.
4. `src/dates.ts`, `src/ics.ts`, `src/calendar.ts` - calendar maths, the .ics reader, event merging.
5. `src/charts.ts`, `src/calview.ts`, `src/icons.ts` - charts, calendar HTML, line icons.
6. `src/dashboard.ts` - the screen.
7. `src/appconfig.ts` - finding the app's data folder and reading `state.json`.
8. `src/extension.ts` - connects everything to VS Code.

## License

MIT

