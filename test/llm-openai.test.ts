// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// OpenAI-compatible provider against a local HTTP server: json_schema → json_object → prompt fallback, images, keys, cancel.
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { OpenAIProvider, isLocalUrl } from '../src/core/llm/openai.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { CancelledError } from '../src/core/util/abort.ts';
import { blankEngine, tempDir, writePng } from './fixtures/llm/helpers.ts';

const Answer = z.object({ label: z.string(), visible: z.boolean() });

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: any;
}

async function server(handler: (seen: Seen, res: ServerResponse) => void | Promise<void>) {
  const seen: Seen[] = [];
  const srv = createServer((req, res) => {
    let data = '';
    req.on('data', (d) => (data += d));
    req.on('end', () => {
      const s = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: data ? JSON.parse(data) : null };
      seen.push(s);
      void handler(s, res);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  return { seen, baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const completion = (content: string) => ({ model: 'served-model', choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 7 } });

test('steps down json_schema → json_object → schema in prompt when the server rejects a format, and remembers', async () => {
  const s = await server((seen, res) => {
    const fmt = seen.body?.response_format?.type;
    if (fmt === 'json_schema') return reply(res, 400, { error: { message: 'response_format json_schema is not supported' } });
    if (fmt === 'json_object') return reply(res, 422, { error: { message: 'json mode unsupported' } });
    reply(res, 200, completion('Sure: {"label": "Save", "visible": true}'));
  });
  try {
    const dir = tempDir();
    const img = writePng(join(dir, 'f1.png'));
    const p = new OpenAIProvider(blankEngine('openai', { baseUrl: s.baseUrl, model: 'llava' }), { env: {} });
    assert.equal(p.capabilities.local, true);
    const r = await p.generate({ system: 'sys', prompt: 'What is the button?', images: [{ id: 'f1', path: img, mediaType: 'image/png' }], schema: Answer, schemaName: 'button answer' });
    assert.deepEqual(r, { value: { label: 'Save', visible: true }, usage: { inputTokens: 30, outputTokens: 7 }, model: 'served-model', cached: false, attempts: 1 });

    assert.deepEqual(
      s.seen.map((x) => x.body.response_format?.type ?? 'none'),
      ['json_schema', 'json_object', 'none'],
    );
    const first = s.seen[0]!;
    assert.equal(first.url, '/v1/chat/completions');
    assert.equal(first.headers.authorization, undefined, 'no key needed on localhost');
    assert.deepEqual(first.body.response_format.json_schema.name, 'button_answer');
    assert.equal(first.body.response_format.json_schema.strict, true);
    assert.equal(first.body.response_format.json_schema.schema.additionalProperties, false);
    assert.deepEqual(first.body.messages[0], { role: 'system', content: 'sys' });
    const parts = first.body.messages[1].content;
    assert.deepEqual(parts[0], { type: 'text', text: 'Image f1:' });
    assert.equal(parts[1].type, 'image_url');
    assert.match(parts[1].image_url.url, /^data:image\/png;base64,iVBOR/);
    assert.equal(parts[2].text, 'What is the button?', 'json_schema mode needs no schema in the prompt');
    const last = s.seen[2]!.body.messages[1].content.at(-1).text as string;
    assert.match(last, /JSON Schema:/);

    // The working mode is remembered for this schema.
    await p.generate({ system: 'sys', prompt: 'Again', images: [], schema: Answer, schemaName: 'button answer' });
    assert.equal(s.seen.length, 4);
    assert.equal(s.seen[3]!.body.response_format, undefined);
    assert.equal(typeof s.seen[3]!.body.messages[1].content, 'string', 'text-only requests send a plain string');
  } finally {
    await s.close();
  }
});

test('json_schema success sends the key and uses the strict answer; an invalid answer is retried once', async () => {
  let n = 0;
  const s = await server((_seen, res) => {
    n++;
    reply(res, 200, completion(n === 1 ? '{"label": 3}' : '{"label": "OK", "visible": false}'));
  });
  try {
    const p = new OpenAIProvider(blankEngine('openai', { baseUrl: s.baseUrl, model: 'gpt-test', apiKeyEnv: 'MY_KEY' }), { env: { MY_KEY: 'sk-test' } });
    const r = await p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'A' });
    assert.deepEqual(r.value, { label: 'OK', visible: false });
    assert.deepEqual(r.usage, { inputTokens: 60, outputTokens: 14 });
    assert.equal(s.seen[0]!.headers.authorization, 'Bearer sk-test');
    assert.equal(s.seen[1]!.body.response_format.type, 'json_schema');
    assert.match(s.seen[1]!.body.messages[1].content, /rejected/);
  } finally {
    await s.close();
  }
});

test('auth failures do not fall back; they say how to fix the key', async () => {
  const s = await server((_seen, res) => reply(res, 401, { error: { message: 'Incorrect API key provided' } }));
  try {
    const p = new OpenAIProvider(blankEngine('openai', { baseUrl: s.baseUrl, model: 'm' }), { env: { OPENAI_API_KEY: 'bad' } });
    await assert.rejects(p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'A' }), (e: unknown) => e instanceof EngineError && /Incorrect API key/.test(e.message) && /API key/.test(e.fix));
    assert.equal(s.seen.length, 1);
  } finally {
    await s.close();
  }
});

test('remote endpoints need a key; a model must be chosen', async () => {
  const remote = new OpenAIProvider(blankEngine('openai', { baseUrl: 'https://api.example.invalid/v1', model: 'm' }), { env: {} });
  assert.equal(remote.capabilities.local, false);
  await assert.rejects(remote.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'A' }), (e: unknown) => e instanceof EngineError && /Settings/.test(e.fix));
  const noModel = new OpenAIProvider(blankEngine('openai', { baseUrl: 'http://localhost:1/v1' }), { env: {} });
  await assert.rejects(noModel.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'A' }), (e: unknown) => e instanceof EngineError && /model/.test(e.fix));
  assert.ok(isLocalUrl('http://[::1]:8000/v1'));
  assert.ok(isLocalUrl('http://localhost:11434/v1'));
  assert.ok(!isLocalUrl('https://integrate.api.nvidia.com/v1'));
});

test('status lists /models; cancel aborts an in-flight request', async () => {
  const s = await server(async (seen, res) => {
    if (seen.url === '/v1/models') return reply(res, 200, { data: [{ id: 'llava' }, { id: 'qwen2.5-vl' }] });
    await new Promise((r) => setTimeout(r, 5000).unref());
    reply(res, 200, completion('{}'));
  });
  try {
    const p = new OpenAIProvider(blankEngine('openai', { baseUrl: s.baseUrl + '/', model: 'llava' }), { env: {} });
    const st = await p.status();
    assert.equal(st.ok, true);
    assert.deepEqual(st.models, ['llava', 'qwen2.5-vl']);
    const ac = new AbortController();
    const started = Date.now();
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(p.generate({ system: 's', prompt: 'p', images: [], schema: Answer, schemaName: 'A', signal: ac.signal }), CancelledError);
    assert.ok(Date.now() - started < 1000);
  } finally {
    s.close();
  }
});
