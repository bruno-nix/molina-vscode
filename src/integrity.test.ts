/** integrity.test.ts - tests for integrity.ts. Run with: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, hmacHex, seal, sha256Hex, signText, verify, verifyText } from './integrity';

const KEY = Buffer.alloc(32, 0);

// The SAME vector is tested in the Molina app (src/integrity.rs): both programs must agree.
test('matches the vector shared with the Molina app', () => {
  const value = { workspace: 'demo', segments: [{ path: 'a.py', start: 1, end: 3, origin: 'typed' }], n: 5 };
  const text = canonical(value);
  assert.equal(text, '{"n":5,"segments":[{"end":3,"origin":"typed","path":"a.py","start":1}],"workspace":"demo"}');
  assert.equal(sha256Hex(text), '09226a02156927a672d8dc85b23cc6b536c84e5f4b04d153d5aac512f28d3947');
  assert.equal(hmacHex(text, KEY), 'a7952b823272e6fd08addfbb663430ca0ab63013164410f877cf48543674e6c4');
});

test('sealed reports verify; any edit is flagged', () => {
  const key = Buffer.alloc(32, 7);
  const sealed = seal({ minutes: 10, list: [1, 2] }, key, '2026-12-01', '');
  assert.equal(verify(sealed, key), 'genuine');
  assert.equal(verify({ ...sealed, minutes: 500 }, key), 'modified');
  assert.equal(verify(sealed, Buffer.alloc(32, 8)), 'modified');
  assert.equal(verify({ minutes: 10 }, key), 'unsigned');
});

test('signed text detects changes', () => {
  const key = Buffer.alloc(32, 3);
  const signed = signText('INSERT INTO t VALUES (1);', key);
  assert.equal(verifyText(signed, key), 'genuine');
  assert.equal(verifyText(signed.replace('(1)', '(2)'), key), 'modified');
  assert.equal(verifyText('plain', key), 'unsigned');
});
