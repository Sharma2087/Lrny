// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// JSON extraction from model text, zod re-checks, and the retry-once-with-errors loop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { extractJson, retryPrompt, runStructured, schemaInPromptText, validateValue } from '../src/core/llm/structured.ts';
import { EngineError, type GenerateRequest } from '../src/core/llm/types.ts';
import { CancelledError } from '../src/core/util/abort.ts';

test('extractJson reads plain JSON, fenced JSON and the outermost object inside prose', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('  [1,2] '), [1, 2]);
  assert.deepEqual(extractJson('Here:\n```json\n{"a": {"b": [1, 2]}}\n```\nDone.'), { a: { b: [1, 2] } });
  assert.deepEqual(extractJson('```\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('Sure! The answer is {"text": "a } brace and a \\" quote", "n": {"m": 1}} — hope that helps {not json}'), { text: 'a } brace and a " quote', n: { m: 1 } });
  // Several top-level objects: the largest one is the answer.
  assert.deepEqual(extractJson('noise {"small":1} then {"bigger": {"x": 1}, "y": 2}'), { bigger: { x: 1 }, y: 2 });
  assert.throws(() => extractJson(''), /empty/);
  assert.throws(() => extractJson('no json here'), /did not contain/);
  assert.throws(() => extractJson('{"broken": '), /did not contain/);
});

test('validateValue drops nulls the model sent for optional keys before reporting errors', () => {
  const S = z.object({ a: z.string(), b: z.string().optional(), c: z.object({ d: z.number().optional() }) });
  const ok = validateValue(S, { a: 'x', b: null, c: { d: null } });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value, { a: 'x', c: {} });
  const bad = validateValue(S, { a: 1, c: {} });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.errors[0]!, /^a: /);
});

const Answer = z.object({ title: z.string(), count: z.number() });
const req = (extra: Partial<GenerateRequest<{ title: string; count: number }>> = {}): GenerateRequest<{ title: string; count: number }> => ({
  system: 'sys',
  prompt: 'Tell me.',
  images: [],
  schema: Answer,
  schemaName: 'Answer',
  ...extra,
});

test('runStructured retries once with the zod errors and sums usage', async () => {
  const prompts: string[] = [];
  const r = await runStructured(req(), { label: 'Test' }, async (prompt, n) => {
    prompts.push(prompt);
    return n === 0 ? { text: '{"title": 5}', usage: { inputTokens: 10, outputTokens: 2 }, model: 'm' } : { json: { title: 'ok', count: 3 }, usage: { inputTokens: 11, outputTokens: 3 }, model: 'm2' };
  });
  assert.deepEqual(r, { value: { title: 'ok', count: 3 }, usage: { inputTokens: 21, outputTokens: 5 }, model: 'm2', cached: false, attempts: 2 });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], 'Tell me.');
  assert.ok(prompts[1]!.startsWith('Tell me.'));
  assert.match(prompts[1]!, /title: /);
  assert.match(prompts[1]!, /count: /);
  assert.match(prompts[1]!, /Previous answer:\n\{"title":5\}/);
});

test('runStructured also retries when there is no JSON at all, then gives up with a fixable error', async () => {
  let calls = 0;
  await assert.rejects(
    runStructured(req(), { label: 'Test' }, async () => {
      calls++;
      return { text: 'I cannot do that', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' };
    }),
    (err: unknown) => err instanceof EngineError && /Answer schema/.test(err.message) && /Settings/.test(err.fix),
  );
  assert.equal(calls, 2);
});

test('runStructured honours a signal that fired before it started, and the image cap', async () => {
  const ac = new AbortController();
  ac.abort();
  let called = false;
  await assert.rejects(
    runStructured(req({ signal: ac.signal }), { label: 'Test' }, async () => {
      called = true;
      return { json: { title: 'x', count: 1 }, usage: { inputTokens: 0, outputTokens: 0 }, model: 'm' };
    }),
    CancelledError,
  );
  assert.equal(called, false);
  const images = Array.from({ length: 3 }, (_, i) => ({ id: `f${i}`, path: `/nope/${i}.png`, mediaType: 'image/png' as const }));
  await assert.rejects(
    runStructured(req({ images }), { label: 'Test', maxImages: 2 }, async () => ({ json: {}, usage: { inputTokens: 0, outputTokens: 0 }, model: 'm' })),
    (err: unknown) => err instanceof EngineError && /at most 2 images/.test(err.message),
  );
});

test('schema-in-prompt and retry texts carry the schema and the errors', () => {
  const t = schemaInPromptText({ type: 'object', properties: { a: { type: 'string' } } });
  assert.match(t, /JSON Schema:\n\{"type":"object"/);
  assert.match(t, /null/);
  const r = retryPrompt('P', ['a: Invalid input'], 'x'.repeat(20_000));
  assert.match(r, /- a: Invalid input/);
  assert.match(r, /…\(truncated\)/);
});
