// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Hand-off folder engine: request files, answer files, one correction round, and cancel within 200 ms.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { HandoffProvider, waitForFile, type HandoffRequestFile } from '../src/core/llm/handoff.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { CancelledError, sleep } from '../src/core/util/abort.ts';
import { blankEngine, tempDir, writePng } from './fixtures/llm/helpers.ts';

const Answer = z.object({ label: z.string(), count: z.number() });

async function waitForRequest(dir: string): Promise<HandoffRequestFile> {
  for (let i = 0; i < 200; i++) {
    const files = existsSync(join(dir, 'requests')) ? readdirSync(join(dir, 'requests')).filter((f) => f.endsWith('.json')) : [];
    if (files[0]) return JSON.parse(readFileSync(join(dir, 'requests', files[0]), 'utf8'));
    await sleep(10);
  }
  throw new Error('no request appeared');
}

/** Writes like a careful agent: temp file, then rename. */
function answer(file: string, value: unknown): void {
  writeFileSync(file + '.tmp', typeof value === 'string' ? value : JSON.stringify(value));
  renameSync(file + '.tmp', file);
}

test('round trip: request files out, invalid answer rejected with errors, corrected answer accepted', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'frames', 'f1.png'));
  const p = new HandoffProvider(blankEngine('handoff', { handoffDir: dir }), { pollMs: 50 });
  assert.deepEqual(p.capabilities, { vision: true, maxImages: 50, concurrency: 1, local: true });
  const pending = p.generate({ system: 'sys', prompt: 'Count the buttons on f1.', images: [{ id: 'f1', path: img, mediaType: 'image/png' }], schema: Answer, schemaName: 'Answer' });

  const req = await waitForRequest(dir);
  assert.equal(req.schema, 'visuallearner/handoff-request@1');
  assert.equal(req.prompt, 'Count the buttons on f1.');
  assert.deepEqual(req.images, [{ id: 'f1', path: img, mediaType: 'image/png' }]);
  assert.equal(req.answerFile, join(dir, 'answers', `${req.id}.json`));
  assert.deepEqual(req.jsonSchema.required, ['label', 'count']);
  const md = readFileSync(join(dir, 'requests', `${req.id}.md`), 'utf8');
  assert.match(md, /Count the buttons on f1\./);
  assert.ok(md.includes(img));

  answer(req.answerFile, { label: 'Save', count: 'two' });
  const errorsFile = join(dir, 'answers', `${req.id}.errors.json`);
  for (let i = 0; i < 200 && !existsSync(errorsFile); i++) await sleep(10);
  const errs = JSON.parse(readFileSync(errorsFile, 'utf8'));
  assert.match(errs.errors[0], /^count: /);
  assert.ok(existsSync(join(dir, 'answers', `${req.id}.rejected-1.json`)));
  assert.ok(!existsSync(req.answerFile), 'the rejected answer is moved aside');

  answer(req.answerFile, '```json\n{"label": "Save", "count": 2}\n```');
  const r = await pending;
  assert.deepEqual(r, { value: { label: 'Save', count: 2 }, usage: { inputTokens: 0, outputTokens: 0 }, model: 'handoff', cached: false });
  await sleep(20);
  assert.ok(!existsSync(join(dir, 'requests', `${req.id}.json`)), 'finished requests are removed');
  assert.ok(!existsSync(errorsFile));
});

test('a second invalid answer fails with a fixable error', async () => {
  const dir = tempDir();
  const p = new HandoffProvider(blankEngine('handoff', { handoffDir: dir }), { pollMs: 50, settleMs: 100 });
  const pending = p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'Answer' });
  const outcome = pending.then(
    () => null,
    (e: unknown) => e,
  );
  const req = await waitForRequest(dir);
  answer(req.answerFile, { label: 1, count: 1 });
  for (let i = 0; i < 200 && !existsSync(join(dir, 'answers', `${req.id}.errors.json`)); i++) await sleep(10);
  answer(req.answerFile, 'still not json'); // settles after settleMs and counts as invalid
  const err = await outcome;
  assert.ok(err instanceof EngineError);
  assert.match(err.fix, /errors\.json/);
});

test('cancel stops the wait within 200 ms, even with a slow poll', async () => {
  const dir = tempDir();
  const p = new HandoffProvider(blankEngine('handoff', { handoffDir: dir }), { pollMs: 60_000 });
  const ac = new AbortController();
  const pending = p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'Answer', signal: ac.signal });
  const outcome = pending.then(
    () => null,
    (e: unknown) => e,
  );
  const req = await waitForRequest(dir);
  const started = Date.now();
  ac.abort();
  const err = await outcome;
  const elapsed = Date.now() - started;
  assert.ok(err instanceof CancelledError);
  assert.ok(elapsed < 200, `cancel took ${elapsed} ms`);
  await sleep(20);
  assert.ok(!existsSync(join(dir, 'requests', `${req.id}.json`)), 'a cancelled request is withdrawn');
});

test('a signal aborted before the call rejects at once and writes nothing', async () => {
  const dir = tempDir();
  const p = new HandoffProvider(blankEngine('handoff', { handoffDir: dir }), { pollMs: 60_000 });
  const ac = new AbortController();
  ac.abort();
  const started = Date.now();
  await assert.rejects(p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'Answer', signal: ac.signal }), CancelledError);
  assert.ok(Date.now() - started < 200);
  assert.ok(!existsSync(join(dir, 'requests')));

  // waitForFile on its own, too.
  const t = Date.now();
  await assert.rejects(waitForFile(join(dir, 'never.json'), { signal: ac.signal, pollMs: 60_000 }), CancelledError);
  assert.ok(Date.now() - t < 50);
});

test('no folder configured is a fixable error; status creates the folders', async () => {
  const none = new HandoffProvider(blankEngine('handoff'));
  await assert.rejects(none.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'Answer' }), (e: unknown) => e instanceof EngineError && /Settings/.test(e.fix));
  assert.equal((await none.status()).ok, false);
  const dir = join(tempDir(), 'handoff');
  const s = await new HandoffProvider(blankEngine('handoff', { handoffDir: dir })).status();
  assert.equal(s.ok, true);
  assert.ok(existsSync(join(dir, 'requests')) && existsSync(join(dir, 'answers')));
});
