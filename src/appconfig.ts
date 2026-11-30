/**
 * appconfig.ts - finds the Molina app's data folder and reads what it shares.
 *
 * The app remembers the folder the user chose in ~/.config/molina/config
 * (a line like  data_dir=/some/folder ). The extension reads the same file,
 * so both always agree. The app also writes state.json there.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Reads `data_dir=...` from the config text. */
export function parseDataDir(text: string): string | null {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    if (line.startsWith('data_dir=')) {
      const value = line.slice('data_dir='.length).trim();
      return value === '' ? null : value;
    }
  }
  return null;
}

/** ~/.config/molina/config */
export function configFile(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'molina', 'config');
}

/** The data folder: your setting, else the app's choice, else the default. */
export function resolveDataFolder(setting: string): string {
  if (setting.trim() !== '') return setting.trim();
  try {
    const chosen = parseDataDir(fs.readFileSync(configFile(), 'utf8'));
    if (chosen) return chosen;
  } catch {
    // No config file yet: use the default.
  }
  return path.join(os.homedir(), '.local', 'share', 'molina');
}

/** What the Molina app shares (see the app's state.rs). */
export interface AppState {
  today: string;
  streak: number;
  minutesToday: number;
  goalMinutes: number;
  projects: { passed: number; failed: number };
  linesTyped: number;
  linesFlagged: number;
  weakTopics: { topic: string; failed: number; passed: number }[];
  upcoming: { title: string; day: string; start: string; end: string; kind: string }[];
}

/** Reads state.json, or null if the app has not written it. */
export function readAppState(folder: string): AppState | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(folder, 'state.json'), 'utf8'));
    if (typeof data.streak !== 'number') return null;
    return data as AppState;
  } catch {
    return null;
  }
}
