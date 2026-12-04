/** ai.test.ts - tests for ai.ts, including a fake provider on your own computer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { addressIsSafe, chat, ChatError, classify, exhausted, fallbackOrder, markExhausted, record, todayUsage, usageLabel } from './ai';
import { PROVIDERS } from './providers';

const today = '2026-12-04';
const groq = PROVIDERS.find((p) => p.id === 'groq')!;

test('keys only go over https or to your own computer', () => {
  assert.ok(addressIsSafe('https://api.groq.com/openai/v1'));
  assert.ok(addressIsSafe('http://localhost:11434/v1'));
  assert.ok(!addressIsSafe('http://evil.example.com/v1'));
});

test('usage is counted per day and labelled', () => {
  let usage = record({}, 'groq', 100, null, null, today);
  usage = record(usage, 'groq', 50, null, null, today);
  assert.ok(usageLabel(groq, todayUsage(usage, 'groq', today)).startsWith('2 of about 1000 requests used today'));
  usage = record(usage, 'groq', 10, 41, 5000, today);
  assert.ok(usageLabel(groq, todayUsage(usage, 'groq', today)).startsWith('41 requests left today, 5000 tokens left'));
  assert.equal(todayUsage(usage, 'groq', '2026-12-05').requests, 0); // a new day starts fresh
});

test('fallback skips providers without keys and ones that ran out', () => {
  const first = { provider: 'groq', model: 'llama-3.3-70b-versatile' };
  const keys = new Set(['groq', 'cerebras', 'google']);
  const order = fallbackOrder(first, keys, {}, today, []);
  assert.deepEqual(order[0], first);
  assert.ok(order.some((t) => t.provider === 'cerebras') && !order.some((t) => t.provider === 'mistral'));
  const used = markExhausted({}, 'groq', today);
  assert.ok(exhausted(groq, todayUsage(used, 'groq', today)));
  assert.equal(fallbackOrder(first, keys, used, today, [])[0].provider, 'google');
});

test('statuses map to actions', () => {
  assert.deepEqual([classify(429), classify(402), classify(401), classify(500)], ['rate', 'rate', 'auth', 'other']);
});

/** A fake provider that answers once. */
function fake(status: number, headers: Record<string, string>, body: unknown): Promise<string> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
      server.close();
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

test('a good answer is read with its limits', async () => {
  const base = await fake(200, { 'x-ratelimit-remaining-requests': '41', 'x-ratelimit-remaining-tokens': '5000' }, { choices: [{ message: { content: 'Hello!' } }], usage: { total_tokens: 33 } });
  const reply = await chat(base, 'key', 'm', [{ role: 'user', content: 'hi' }]);
  assert.deepEqual([reply.text, reply.tokens, reply.remRequests, reply.remTokens], ['Hello!', 33, 41, 5000]);
});

test('limits and bad keys are recognised and the key is never echoed', async () => {
  const base = await fake(429, {}, { error: { message: 'daily limit reached' } });
  await assert.rejects(chat(base, 'SUPERSECRETKEY', 'm', []), (e: unknown) => e instanceof ChatError && e.kind === 'rate' && e.message.includes('daily limit reached') && !e.message.includes('SUPERSECRETKEY'));
  const base2 = await fake(401, {}, { error: { message: 'bad key' } });
  await assert.rejects(chat(base2, 'k', 'm', []), (e: unknown) => e instanceof ChatError && e.kind === 'auth');
  await assert.rejects(chat('http://evil.example.com', 'secret', 'm', []), ChatError);
});
