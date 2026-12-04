/**
 * ai.ts - the AI Coach engine (hosted providers with API keys, nothing runs locally).
 *
 * Same idea as the Molina app: every provider speaks the OpenAI chat format;
 * usage is counted per day; when one AI runs out the chat continues with the
 * next one. Keys live in VS Code's SecretStorage, are only used in the HTTPS
 * request header, and are never shown in the dashboard or put in a message.
 *
 * HONEST NOTE: no hosted AI API is unlimited for free. Free tiers have limits.
 */

import { PROVIDERS, ProviderInfo } from './providers';

export interface Target { provider: string; model: string }

/** What we know about one provider today. */
export interface UsageRec { day: string; requests: number; tokens: number; remRequests: number | null; remTokens: number | null }
export type Usage = Record<string, UsageRec>;

export interface ChatMessage { role: 'user' | 'assistant' | 'system'; content: string }

export type ErrKind = 'rate' | 'auth' | 'other';

export class ChatError extends Error {
  constructor(public kind: ErrKind, message: string) {
    super(message);
  }
}

export interface Reply { text: string; tokens: number; remRequests: number | null; remTokens: number | null }

/** Keys only travel over https (plain http is allowed only to your own computer). */
export function addressIsSafe(url: string): boolean {
  return /^https:\/\//.test(url) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url);
}

function empty(day: string): UsageRec {
  return { day, requests: 0, tokens: 0, remRequests: null, remTokens: null };
}

/** Today's numbers for a provider (a new day starts at zero). */
export function todayUsage(usage: Usage, provider: string, today: string): UsageRec {
  const rec = usage[provider];
  return rec && rec.day === today ? rec : empty(today);
}

/** Counts one request (returns a new object). */
export function record(usage: Usage, provider: string, tokens: number, remRequests: number | null, remTokens: number | null, today: string): Usage {
  const now = todayUsage(usage, provider, today);
  return {
    ...usage,
    [provider]: {
      day: today,
      requests: now.requests + 1,
      tokens: now.tokens + tokens,
      remRequests: remRequests ?? now.remRequests,
      remTokens: remTokens ?? now.remTokens,
    },
  };
}

/** Marks a provider as used up for today. */
export function markExhausted(usage: Usage, provider: string, today: string): Usage {
  return { ...usage, [provider]: { ...todayUsage(usage, provider, today), remRequests: 0 } };
}

/** A short sentence about what is left. */
export function usageLabel(p: ProviderInfo, rec: UsageRec): string {
  const tokens = rec.tokens > 0 ? ` · ${rec.tokens} tokens used today` : '';
  if (rec.remRequests !== null) {
    const tok = rec.remTokens !== null ? `, ${rec.remTokens} tokens left` : '';
    return `${rec.remRequests} requests left today${tok}${tokens}`;
  }
  if (p.dailyRequests !== null) return `${rec.requests} of about ${p.dailyRequests} requests used today (estimate)${tokens}`;
  return `${rec.requests} requests today · limit not published${tokens}`;
}

/** True if the provider has no calls left today. */
export function exhausted(p: ProviderInfo, rec: UsageRec): boolean {
  return rec.remRequests === 0 || (p.dailyRequests !== null && rec.requests >= p.dailyRequests);
}

/** The order to try: your pick, then your list, then the rest; only providers with a key and calls left. */
export function fallbackOrder(first: Target, haveKey: Set<string>, usage: Usage, today: string, saved: string[]): Target[] {
  const ids = [first.provider, ...saved, ...PROVIDERS.map((p) => p.id)].filter((id, i, all) => all.indexOf(id) === i);
  const out: Target[] = [];
  for (const id of ids) {
    const p = PROVIDERS.find((x) => x.id === id);
    if (!p || !haveKey.has(id) || exhausted(p, todayUsage(usage, id, today))) continue;
    const model = id === first.provider ? first.model : p.models[0]?.id;
    if (model) out.push({ provider: id, model });
  }
  return out;
}

export function classify(status: number): ErrKind {
  if (status === 429 || status === 402) return 'rate';
  if (status === 401 || status === 403) return 'auth';
  return 'other';
}

/** Sends the messages to one provider. */
export async function chat(baseUrl: string, key: string, model: string, messages: ChatMessage[], fetchImpl: typeof fetch = fetch): Promise<Reply> {
  if (!addressIsSafe(baseUrl)) throw new ChatError('other', 'Refusing to send a key over an unencrypted connection.');
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new ChatError('other', 'Could not reach the provider. Check your internet connection.');
  }
  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: { message?: string }; message?: string };
      detail = String(body.error?.message ?? body.message ?? '').slice(0, 200);
    } catch {
      // No readable body: fine.
    }
    throw new ChatError(classify(response.status), `Provider answered ${response.status}. ${detail}`.trim());
  }
  const num = (name: string): number | null => {
    const v = parseInt(response.headers.get(name) ?? '', 10);
    return Number.isNaN(v) ? null : v;
  };
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[]; usage?: { total_tokens?: number } };
  const text = String(data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new ChatError('other', 'The provider sent an empty answer.');
  return { text, tokens: data.usage?.total_tokens ?? Math.ceil(text.length / 4), remRequests: num('x-ratelimit-remaining-requests'), remTokens: num('x-ratelimit-remaining-tokens') };
}
