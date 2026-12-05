# Security

What Molina does to keep your data safe, and what it cannot do.

## What is protected
- **API keys** are saved in VS Code's SecretStorage, used only in an HTTPS `Authorization` header, never shown in the dashboard, never written to files, reports, logs or error messages. Keys are only sent over `https://` (plain `http://` only to your own computer).
- **Your code** is never uploaded automatically. The AI Coach sends only the text you choose, only when you press the button (you confirm once).
- **Reports** hold file paths and line numbers only, never code. They are signed so edits are detected.
- **The dashboard** escapes every piece of text it shows, has a strict content security policy (only its own script runs), and accepts only a fixed list of commands, settings and file paths from the page.
- **File opening** only works for files inside the open project (no absolute paths, no `..`).

## What it cannot do
- Anyone who can read your computer's files and VS Code storage can also read your keys and the report-signing key. Use a screen lock and disk encryption.
- A signed report proves it was not edited **without the key**. Someone holding the key can re-sign it.
- Free AI providers see the text you send them. Do not send secrets (passwords, tokens) in code you ask about.

## Good habits
- Never commit `.env`, keys or `report.key` (the `.gitignore` already blocks them).
- If a key leaks, remove it here and create a new one on the provider's site.

## Reporting a problem
Open a private security advisory on the GitHub repository, or a normal issue without details if you cannot.
