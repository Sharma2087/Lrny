// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Codex provider against a fake `codex` script: exact argv, prompt on stdin, schema/-o files, events, errors, cancel.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { CodexProvider, codexPrompt, parseCodexEvents } from '../src/core/llm/codex.ts';
import { toPortableSchema } from '../src/core/llm/schema.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { CancelledError } from '../src/core/util/abort.ts';
import { blankEngine, installFake, readLog, tempDir, testEnv, writePng } from './fixtures/llm/helpers.ts';

const Answer = z.object({ shows: z.string(), colors: z.array(z.string()), text: z.string().nullable() });

function setup(mode: string, extra: NodeJS.ProcessEnv = {}, model: string | null = null) {
  const dir = tempDir();
  const bin = installFake(join(dir, 'bin'), 'fake-codex.mjs', 'codex');
  const log = join(dir, 'calls.jsonl');
  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-test-vision', visibility: 'list', priority: 1, input_modalities: ['text', 'image'] }] }));
  const env = testEnv({ FAKE_MODE: mode, FAKE_LOG: log, CODEX_HOME: codexHome, CLAUDE_CODE_SESSION_ID: 'parent', CLAUDECODE: '1', ...extra });
  const provider = new CodexProvider(blankEngine('codex', { binary: bin, model }), { env });
  const img = writePng(join(dir, 'frames', 'f1.png'));
  return { dir, bin, log, provider, img };
}

const request = (img: string, signal?: AbortSignal) => ({
  system: 'You read screenshots.',
  prompt: 'What does f1 show?',
  images: [{ id: 'f1', path: img, mediaType: 'image/png' as const }],
  schema: Answer,
  schemaName: 'Answer',
  signal,
});

test('generate runs codex exec with the exact flags, the prompt on stdin and the schema in a file', async () => {
  const { log, provider, img } = setup('ok');
  assert.equal(provider.model, 'gpt-test-vision', 'model comes from models_cache.json');
  const r = await provider.generate(request(img));
  assert.deepEqual(r.value, { shows: 'a test pattern', colors: ['red', 'green'], text: null });
  assert.deepEqual(r.usage, { inputTokens: 1234, outputTokens: 56 });
  assert.equal(r.model, 'gpt-test-vision');

  const [call] = readLog(log);
  assert.ok(call);
  const args = call.args as string[];
  const work = args[7]!;
  const schemaFile = args[args.indexOf('--output-schema') + 1]!;
  const outFile = args[args.indexOf('-o') + 1]!;
  assert.deepEqual(args, [
    'exec',
    '--ephemeral',
    '-s',
    'read-only',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '-C',
    work,
    '--color',
    'never',
    '-m',
    'gpt-test-vision',
    '-i',
    img,
    '--output-schema',
    join(work, 'schema.json'),
    '-o',
    join(work, 'last-message.txt'),
    '--json',
    '-',
  ]);
  assert.equal(schemaFile, join(work, 'schema.json'));
  assert.equal(outFile, join(work, 'last-message.txt'));
  assert.ok((call.cwd as string).startsWith(realpathSync(tmpdir())));
  assert.equal(basename(call.cwd), basename(work), 'codex runs inside its temp folder');
  assert.ok(!existsSync(work), 'temp files are cleaned up');
  assert.deepEqual(call.schema, toPortableSchema(Answer, 'Answer'));
  assert.equal(call.stdin, codexPrompt('You read screenshots.', 'What does f1 show?', request(img).images));
  assert.match(call.stdin, /^You read screenshots\.\n\nAttached images, in order:\n1\. f1\n\nWhat does f1 show\?\n$/);
  assert.deepEqual(call.markers, []);
});

test('a configured model wins over models_cache.json; fenced answers are extracted', async () => {
  const { log, provider, img } = setup('fence', {}, 'gpt-custom');
  const r = await provider.generate(request(img));
  assert.equal(r.value.shows, 'a test pattern');
  const args = readLog(log)[0]!.args as string[];
  assert.equal(args[args.indexOf('-m') + 1], 'gpt-custom');
});

test('a signed-out codex is stopped at the first 401 instead of retrying for half a minute', async () => {
  const { provider, img } = setup('unauth');
  const started = Date.now();
  await assert.rejects(provider.generate(request(img)), (err: unknown) => {
    assert.ok(err instanceof EngineError);
    assert.match(err.message, /not signed in/);
    assert.match(err.fix, /codex login/);
    return true;
  });
  assert.ok(Date.now() - started < 3000);
});

test('a rejected model becomes a fixable error', async () => {
  const { provider, img } = setup('fail');
  await assert.rejects(provider.generate(request(img)), (err: unknown) => {
    assert.ok(err instanceof EngineError);
    assert.match(err.message, /not supported/);
    assert.match(err.fix, /model/);
    return true;
  });
});

test('cancel kills codex quickly; a pre-aborted signal never spawns it', async () => {
  const { log, provider, img } = setup('hang');
  const ac = new AbortController();
  const started = Date.now();
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(provider.generate(request(img, ac.signal)), CancelledError);
  assert.ok(Date.now() - started < 1500);
  const n = readLog(log).length;
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(provider.generate(request(img, pre.signal)), CancelledError);
  assert.equal(readLog(log).length, n);
});

test('status reports version, sign-in and the models', async () => {
  const s = await setup('ok').provider.status();
  assert.equal(s.ok, true);
  assert.equal(s.version, '0.200.0');
  assert.match(s.message, /Codex 0\.200\.0 — Logged in using ChatGPT/);
  assert.deepEqual(s.models, ['gpt-test-vision']);
  assert.match(s.loginCommand ?? '', /login$/);
  const api = await setup('ok', { FAKE_AUTH: 'api' }).provider.status();
  assert.equal(api.message, 'Codex 0.200.0 — Logged in using API key');
  const o = await setup('ok', { FAKE_AUTH: 'out' }).provider.status();
  assert.equal(o.ok, false);
  assert.match(o.message, /Not logged in/);
  assert.match(o.fix ?? '', /login/);
});

test('missing frame files fail before codex runs', async () => {
  const { log, provider } = setup('ok');
  await assert.rejects(provider.generate(request('/nonexistent/f1.png')), (err: unknown) => err instanceof EngineError && /missing/.test(err.message));
  assert.equal(readLog(log).length, 0);
});

test('parseCodexEvents sums usage and unwraps API error messages', () => {
  const ev = parseCodexEvents(
    [
      '{"type":"thread.started","thread_id":"x"}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":5,"output_tokens":2}}',
      '{"type":"turn.failed","error":{"message":"{\\"type\\":\\"error\\",\\"status\\":400,\\"error\\":{\\"message\\":\\"bad model\\"}}"}}',
    ].join('\n'),
  );
  assert.deepEqual(ev.usage, { inputTokens: 10, outputTokens: 2 });
  assert.equal(ev.failure, 'bad model');
});
