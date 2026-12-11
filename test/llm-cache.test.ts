// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Response cache keyed by image content (not paths), and the usage meter.
import assert from 'node:assert/strict';
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { UsageMeter, cacheKey, withCache } from '../src/core/llm/cache.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import type { GenerateRequest } from '../src/core/llm/types.ts';
import { tempDir, writePng } from './fixtures/llm/helpers.ts';

const Answer = z.object({ label: z.string() });

function request(path: string, extra: Partial<GenerateRequest<{ label: string }>> = {}): GenerateRequest<{ label: string }> {
  return { system: 's', prompt: 'What is on frame f1?', images: [{ id: 'f1', path, mediaType: 'image/png' }], schema: Answer, schemaName: 'Answer', ...extra };
}

test('identical requests hit the cache; changed image content misses; a copied image with the same content hits', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'frames', 'f1.png'));
  const fake = new FakeProvider((_req, i) => ({ label: `answer ${i}` }));
  const cached = withCache(fake, join(dir, 'cache'));

  const a = await cached.generate(request(img));
  assert.deepEqual(a, { value: { label: 'answer 0' }, usage: { inputTokens: 100, outputTokens: 10 }, model: 'fake-model', cached: false });
  const b = await cached.generate(request(img));
  assert.equal(b.cached, true);
  assert.deepEqual(b.value, { label: 'answer 0' });
  assert.equal(fake.calls.length, 1);
  assert.equal(readdirSync(join(dir, 'cache')).filter((f) => f.endsWith('.json')).length, 1);

  // Same path, new content: a different key.
  writePng(img, 1);
  const c = await cached.generate(request(img));
  assert.equal(c.cached, false);
  assert.deepEqual(c.value, { label: 'answer 1' });

  // Different path, same content: the key ignores paths.
  const copy = join(dir, 'elsewhere', 'other.png');
  writePng(copy, 1);
  copyFileSync(img, copy);
  const d = await cached.generate(request(copy));
  assert.equal(d.cached, true);
  assert.equal(fake.calls.length, 2);
});

test('the key covers provider, model, system, prompt and schema', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'f1.png'));
  const base = await cacheKey({ id: 'codex', model: 'm1' }, request(img) as GenerateRequest<unknown>);
  assert.equal(base, await cacheKey({ id: 'codex', model: 'm1' }, request(img) as GenerateRequest<unknown>));
  const variants = [
    await cacheKey({ id: 'claude-code', model: 'm1' }, request(img) as GenerateRequest<unknown>),
    await cacheKey({ id: 'codex', model: 'm2' }, request(img) as GenerateRequest<unknown>),
    await cacheKey({ id: 'codex', model: 'm1' }, request(img, { system: 'other' }) as GenerateRequest<unknown>),
    await cacheKey({ id: 'codex', model: 'm1' }, request(img, { prompt: 'other' }) as GenerateRequest<unknown>),
    await cacheKey({ id: 'codex', model: 'm1' }, request(img, { schema: z.object({ label: z.string(), extra: z.number() }) as never }) as GenerateRequest<unknown>),
  ];
  for (const v of variants) assert.notEqual(v, base);
  assert.equal(new Set(variants).size, variants.length);
});

test('a cached answer that no longer passes the schema is treated as a miss', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'f1.png'));
  let n = 0;
  const fake = new FakeProvider(() => ({ label: n++ === 0 ? 'short' : 'a much longer label' }));
  const cached = withCache(fake, join(dir, 'cache'));
  await cached.generate(request(img));
  // Same JSON schema (the refinement is not representable), stricter zod check.
  const strict = z.object({ label: z.string().refine((s) => s.length > 5, 'too short') });
  const r = await cached.generate(request(img, { schema: strict }));
  assert.equal(r.cached, false);
  assert.equal(r.value.label, 'a much longer label');
});

test('with reuse off (--fresh) the engine is asked again, and its new answer is what later runs reuse', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'f1.png'));
  const fake = new FakeProvider((_req, i) => ({ label: `answer ${i}` }));
  await withCache(fake, join(dir, 'cache')).generate(request(img));
  const fresh = await withCache(fake, join(dir, 'cache'), { reuse: false }).generate(request(img));
  assert.deepEqual([fresh.cached, fresh.value.label], [false, 'answer 1']);
  const later = await withCache(fake, join(dir, 'cache')).generate(request(img));
  assert.deepEqual([later.cached, later.value.label], [true, 'answer 1']);
  assert.equal(fake.calls.length, 2);
});

test('UsageMeter counts calls, cache hits and tokens of real calls only', async () => {
  const dir = tempDir();
  const img = writePng(join(dir, 'f1.png'));
  const seen: number[] = [];
  const meter = new UsageMeter((t) => seen.push(t.calls));
  const p = meter.wrap(withCache(new FakeProvider(() => ({ label: 'x' }), { usage: { inputTokens: 1000, outputTokens: 50 } }), join(dir, 'cache')));
  await p.generate(request(img));
  await p.generate(request(img));
  await p.generate(request(img, { prompt: 'Another question' }));
  assert.deepEqual(meter.totals(), { calls: 3, cachedCalls: 1, inputTokens: 2000, outputTokens: 100 });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(p.id, 'fake');
  assert.equal(p.capabilities.maxImages, 50);
});
