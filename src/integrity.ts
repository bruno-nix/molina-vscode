/**
 * integrity.ts - makes reports tamper-evident (same method as the Molina app).
 *
 * A report becomes exact text ("canonical JSON": keys sorted, no spaces).
 * We compute its SHA-256 fingerprint and an HMAC signature with a secret key
 * stored in <data folder>/keys/report.key (shared with the Molina app).
 * Change one letter and both stop matching, so the report is flagged.
 *
 * Honest limit: someone who has the key (anyone with access to your computer)
 * can re-sign a changed report. This is evidence, not an unbreakable seal.
 * Each report also stores the previous report's hash (a chain), and you can
 * publish a hash (for example in a GitHub commit) to give it a date.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type Verdict = 'genuine' | 'modified' | 'unsigned';

/** The exact text that is fingerprinted: sorted keys, no spaces. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function hmacHex(text: string, key: Buffer): string {
  return crypto.createHmac('sha256', key).update(text, 'utf8').digest('hex');
}

/** Loads the shared secret key, creating it the first time. */
export function loadKey(dataDir: string): Buffer {
  const file = path.join(dataDir, 'keys', 'report.key');
  try {
    const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (key.length === 32) return key;
  } catch {
    // No key yet: make one below.
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 });
  return key;
}

/** Compares two texts in constant time. */
function same(a: string, b: string): boolean {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Adds the "integrity" block (and "created"/"previous") to a report. */
export function seal(report: Record<string, unknown>, key: Buffer, created: string, previous: string): Record<string, unknown> {
  const body: Record<string, unknown> = { ...report, created, previous };
  delete body.integrity;
  const text = canonical(body);
  return { ...body, integrity: { algorithm: 'SHA-256 + HMAC-SHA256', hash: sha256Hex(text), signature: hmacHex(text, key) } };
}

/** Checks a sealed report. */
export function verify(sealed: unknown, key: Buffer): Verdict {
  if (sealed === null || typeof sealed !== 'object') return 'unsigned';
  const { integrity, ...body } = sealed as Record<string, unknown>;
  const block = integrity as { hash?: unknown; signature?: unknown } | undefined;
  if (!block || typeof block.hash !== 'string' || typeof block.signature !== 'string') return 'unsigned';
  const text = canonical(body);
  return same(sha256Hex(text), block.hash) && same(hmacHex(text, key), block.signature) ? 'genuine' : 'modified';
}

/** The marker line used for signed text files (SQL). */
const TEXT_MARK = '\n-- molina-signature: ';

/** Signs plain text: the last line holds the fingerprint and signature. */
export function signText(body: string, key: Buffer): string {
  return `${body}${TEXT_MARK}${sha256Hex(body)} ${hmacHex(body, key)}\n`;
}

/** Checks text made by signText. */
export function verifyText(signed: string, key: Buffer): Verdict {
  const at = signed.lastIndexOf(TEXT_MARK);
  if (at < 0) return 'unsigned';
  const body = signed.slice(0, at);
  const [hash, signature] = signed.slice(at + TEXT_MARK.length).trim().split(/\s+/);
  if (!hash || !signature) return 'unsigned';
  return same(sha256Hex(body), hash) && same(hmacHex(body, key), signature) ? 'genuine' : 'modified';
}
