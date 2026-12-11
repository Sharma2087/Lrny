// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Anthropic API provider: request shape (strict output vs schema in prompt, fallbacks, images) against a local SSE server.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { AnthropicProvider, FALLBACK_BETA, anthropicRequest, useStrictOutput } from '../src/core/llm/anthropic.ts';
import { toPortableSchema } from '../src/core/llm/schema.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { DraftWorkflow, PerceiveResult } from '../src/core/schemas.ts';
import { blankEngine, tempDir, writePng } from './fixtures/llm/helpers.ts';

test('a missing API key says to add one in Settings', async () => {
  const p = new AnthropicProvider(blankEngine('anthropic'), { env: {} });
  assert.equal(p.model, 'claude-opus-5-5');
  await assert.rejects(p.generate({ system: 's', prompt: 'p', images: [], schema: z.object({ a: z.string() }), schemaName: 'A' }), (e: unknown) => {
    assert.ok(e instanceof EngineError);
    assert.equal(e.fix, 'Add an Anthropic API key in Settings → Engines');
    return true;
  });
  const s = await p.status();
  assert.equal(s.ok, false);
  assert.equal(s.fix, 'Add an Anthropic API key in Settings → Engines');
});

test('small schemas use strict output_config; the graph schema goes in the prompt', () => {
  const perceive = toPortableSchema(PerceiveResult, 'PerceiveResult');
  const graph = toPortableSchema(DraftWorkflow, 'DraftWorkflow');
  assert.equal(useStrictOutput(perceive), true);
  assert.equal(useStrictOutput(graph), false);
  const strict = anthropicRequest({ model: 'claude-opus-5-5', system: 's', prompt: 'p', images: [], jsonSchema: perceive, strict: true, maxTokens: 1000 });
  assert.deepEqual(strict.output_config, { format: { type: 'json_schema', schema: perceive } });
  assert.equal(strict.fallbacks, 'default');
  assert.deepEqual(strict.betas, [FALLBACK_BETA]);
  const loose = anthropicRequest({ model: 'claude-opus-5-5', system: 's', prompt: 'p', images: [], jsonSchema: graph, strict: false, maxTokens: 1000 });
  assert.equal(loose.output_config, undefined);
  const text = (loose.messages[0]!.content as { type: string; text?: string }[]).at(-1)!.text!;
  assert.match(text, /^p\n\n/);
  assert.match(text, /JSON Schema:/);
});

function sse(events: unknown[]): string {
  return events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

test('streams a structured answer from the Messages API with images, fallbacks and the beta header', async () => {
  const seen: { headers: Record<string, unknown>; body: any; url: string }[] = [];
  const answer = JSON.stringify({ frames: [{ frameId: 'f1', app: 'BuildBoard', screen: 'Run #42', target: null, changed: null, texts: ['OOMKilled'], alerts: ['OOMKilled'], summary: 'A failed build.' }] });
  const srv = createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      seen.push({ headers: req.headers, body: JSON.parse(data), url: req.url ?? '' });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        sse([
          { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 2, output_tokens: 1 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(0, 20) } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(20) } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 25 } },
          { type: 'message_stop' },
        ]),
      );
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const port = (srv.address() as AddressInfo).port;
    const dir = tempDir();
    const img = writePng(join(dir, 'f1.png'));
    const p = new AnthropicProvider(blankEngine('anthropic', { apiKeyEnv: 'VL_TEST_KEY' }), { env: { VL_TEST_KEY: 'sk-ant-test' }, baseURL: `http://127.0.0.1:${port}` });
    const r = await p.generate({ system: 'You read screenshots.', prompt: 'Describe f1.', images: [{ id: 'f1', path: img, mediaType: 'image/png' }], schema: PerceiveResult, schemaName: 'PerceiveResult' });
    assert.equal(r.value.frames[0]!.alerts[0], 'OOMKilled');
    assert.equal(r.model, 'claude-opus-5-5');
    assert.deepEqual(r.usage, { inputTokens: 42, outputTokens: 25 });

    const call = seen[0]!;
    assert.match(call.url, /^\/v1\/messages/);
    assert.equal(call.headers['x-api-key'], 'sk-ant-test');
    assert.match(String(call.headers['anthropic-beta']), /server-side-fallback-2026-07-01/);
    assert.equal(call.body.stream, true);
    assert.equal(call.body.model, 'claude-opus-5-5');
    assert.equal(call.body.fallbacks, 'default');
    assert.equal(call.body.system, 'You read screenshots.');
    assert.equal(call.body.output_config.format.type, 'json_schema');
    const content = call.body.messages[0].content;
    assert.deepEqual(content[0], { type: 'text', text: 'Image f1:' });
    assert.equal(content[1].type, 'image');
    assert.equal(content[1].source.type, 'base64');
    assert.equal(content[1].source.media_type, 'image/png');
    assert.equal(content[2].text, 'Describe f1.');
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
