// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Engine entry points: createProvider per engine, labels, local-only checks, the fake engine and the test call.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { createProvider, isLocalEngine, providerLabel, testEngine } from '../src/core/llm/index.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { CancelledError } from '../src/core/util/abort.ts';
import { blankEngine, tempDir } from './fixtures/llm/helpers.ts';

test('createProvider builds each engine with its capabilities', () => {
  const env = {};
  const caps = (p: ReturnType<typeof createProvider>) => [p.id, p.capabilities.vision, p.capabilities.maxImages, p.capabilities.concurrency, p.capabilities.local];
  assert.deepEqual(caps(createProvider(blankEngine('claude-code'), { env })), ['claude-code', true, 20, 3, false]);
  assert.deepEqual(caps(createProvider(blankEngine('codex'), { env })), ['codex', true, 12, 3, false]);
  assert.deepEqual(caps(createProvider(blankEngine('anthropic'), { env })), ['anthropic', true, 20, 4, false]);
  assert.deepEqual(caps(createProvider(blankEngine('openai', { baseUrl: 'https://api.openai.com/v1' }), { env })), ['openai', true, 10, 4, false]);
  assert.deepEqual(caps(createProvider(blankEngine('openai', { baseUrl: 'http://localhost:11434/v1' }), { env })), ['openai', true, 10, 4, true]);
  assert.deepEqual(caps(createProvider(blankEngine('handoff', { handoffDir: tempDir() }), { env })), ['handoff', true, 50, 1, true]);
  const cached = createProvider(blankEngine('codex', { model: 'gpt-x' }), { env, cacheDir: join(tempDir(), 'cache') });
  assert.equal(cached.id, 'codex');
  assert.equal(cached.model, 'gpt-x');
});

test('labels and local-only checks', () => {
  assert.equal(providerLabel('claude-code'), 'Claude Code');
  assert.equal(providerLabel('codex'), 'Codex');
  assert.equal(isLocalEngine(blankEngine('handoff')), true);
  assert.equal(isLocalEngine(blankEngine('openai', { baseUrl: 'http://127.0.0.1:1234/v1' })), true);
  assert.equal(isLocalEngine(blankEngine('openai', { baseUrl: 'https://integrate.api.nvidia.com/v1' })), false);
  assert.equal(isLocalEngine(blankEngine('codex')), false);
  assert.equal(isLocalEngine(blankEngine('anthropic')), false);
});

test('FakeProvider records calls and re-checks answers with the schema', async () => {
  const fake = new FakeProvider((req) => (req.schemaName === 'bad' ? { n: 'x' } : { n: 1 }));
  const S = z.object({ n: z.number() });
  const r = await fake.generate({ system: 's', prompt: 'p', images: [], schema: S, schemaName: 'ok' });
  assert.deepEqual(r.value, { n: 1 });
  assert.equal(fake.calls.length, 1);
  await assert.rejects(fake.generate({ system: 's', prompt: 'p', images: [], schema: S, schemaName: 'bad' }), EngineError);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(fake.generate({ system: 's', prompt: 'p', images: [], schema: S, schemaName: 'ok', signal: ac.signal }), CancelledError);
});

test('testEngine reports success with timing, and failures with the fix', async () => {
  const good = await testEngine(new FakeProvider(() => ({ ok: true, word: 'ready' })));
  assert.equal(good.ok, true);
  assert.match(good.message, /^Fake \(tests\) answered in [\d.]+ s \(fake-model\)\.$/);
  assert.equal(typeof good.seconds, 'number');
  assert.equal(good.model, 'fake-model');
  const wrong = await testEngine(new FakeProvider(() => ({ ok: true, word: 'other' })));
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /without the requested confirmation/);
  const bad = await testEngine(createProvider(blankEngine('fake')));
  assert.equal(bad.ok, false);
  assert.match(bad.message, /only answers inside tests\. Pick a real engine/);
  const noKey = await testEngine(createProvider(blankEngine('anthropic'), { env: {} }));
  assert.equal(noKey.ok, false);
  assert.match(noKey.message, /Add an Anthropic API key in Settings → Engines/);
});
