// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Claude Code provider against a fake `claude` script: exact argv and stdin, stream-json parsing, retry, errors, cancel.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClaudeCodeProvider, parseClaudeStream } from '../src/core/llm/claude-code.ts';
import { toPortableSchema } from '../src/core/llm/schema.ts';
import { EngineError } from '../src/core/llm/types.ts';
import { PerceiveResult } from '../src/core/schemas.ts';
import { CancelledError } from '../src/core/util/abort.ts';
import { blankEngine, installFake, readLog, tempDir, testEnv, writePng } from './fixtures/llm/helpers.ts';

function setup(mode: string, extra: NodeJS.ProcessEnv = {}) {
  const dir = tempDir();
  const bin = installFake(join(dir, 'bin'), 'fake-claude.mjs', 'claude');
  const log = join(dir, 'calls.jsonl');
  const env = testEnv({
    CLAUDE_CODE_USE_BEDROCK: '1',
    FAKE_MODE: mode,
    FAKE_LOG: log,
    // The parent Claude Code session's variables must not reach the child.
    CLAUDE_CODE_SESSION_ID: 'parent',
    CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1',
    CLAUDECODE: '1',
    ANTHROPIC_BASE_URL: 'http://parent-proxy',
    ANTHROPIC_API_KEY: 'unused-fixture',
    ANTHROPIC_AUTH_TOKEN: 'unused-fixture',
    ...extra,
  });
  const provider = new ClaudeCodeProvider(blankEngine('claude-code', { binary: bin }), { env });
  const f1 = writePng(join(dir, 'frames', 'f1.png'));
  const f2 = writePng(join(dir, 'frames', 'f2.png'), 2);
  return { dir, bin, log, provider, f1, f2 };
}

const request = (f1: string, f2: string, signal?: AbortSignal) => ({
  system: 'You read screenshots.',
  prompt: 'Describe frames f1 and f2.',
  images: [
    { id: 'f1', path: f1, mediaType: 'image/png' as const },
    { id: 'f2', path: f2, mediaType: 'image/png' as const },
  ],
  schema: PerceiveResult,
  schemaName: 'PerceiveResult',
  signal,
});

test('generate runs claude with the exact isolating flags and one stream-json user message', async () => {
  const { log, provider, f1, f2 } = setup('ok');
  const r = await provider.generate(request(f1, f2));
  assert.equal(r.cached, false);
  assert.equal(r.model, 'claude-test-model');
  assert.deepEqual(r.usage, { inputTokens: 100, outputTokens: 20 });
  assert.equal(r.value.frames[0]!.app, 'Teamspace');

  const [call] = readLog(log);
  assert.ok(call);
  assert.deepEqual(call.args, [
    '--bare',
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(toPortableSchema(PerceiveResult, 'PerceiveResult')),
    '--tools',
    '',
    '--system-prompt',
    'You read screenshots.',
    '--safe-mode',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
  ]);
  assert.deepEqual(call.markers, ['CLAUDE_CODE_USE_BEDROCK'], 'only the selected cloud routing flag reaches the process');
  assert.ok((call.cwd as string).startsWith(realpathSync(tmpdir())), 'runs in a temp folder');
  assert.ok(!existsSync(call.cwd), 'the temp folder is removed afterwards');

  const lines = (call.stdin as string).split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  const msg = JSON.parse(lines[0]!);
  assert.equal(msg.type, 'user');
  assert.equal(msg.message.role, 'user');
  const content = msg.message.content;
  assert.deepEqual(
    content.map((b: any) => b.type),
    ['text', 'image', 'text', 'image', 'text'],
  );
  assert.equal(content[0].text, 'Image f1:');
  assert.deepEqual(content[1].source, { type: 'base64', media_type: 'image/png', data: readFileSync(f1).toString('base64') });
  assert.equal(content[2].text, 'Image f2:');
  assert.equal(content[3].source.data, readFileSync(f2).toString('base64'));
  assert.equal(content[4].text, 'Describe frames f1 and f2.');
});

test('a configured model is passed with --model', async () => {
  const { dir, log, f1, f2 } = setup('ok');
  const bin = join(dir, 'bin', 'claude');
  const env = testEnv({ CLAUDE_CODE_USE_BEDROCK: '1', FAKE_MODE: 'ok', FAKE_LOG: log });
  const p = new ClaudeCodeProvider(blankEngine('claude-code', { binary: bin, model: 'sonnet' }), { env });
  await p.generate(request(f1, f2));
  const args = readLog(log)[0]!.args as string[];
  assert.deepEqual(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2), ['--model', 'sonnet']);
});

test('an answer only in the result text (fenced JSON) is extracted', async () => {
  const { provider, f1, f2 } = setup('text');
  const r = await provider.generate(request(f1, f2));
  assert.equal(r.value.frames[0]!.summary, 'A chat window.');
});

test('an invalid structured answer is retried once with the zod errors', async () => {
  const { log, provider, f1, f2 } = setup('bad-then-good');
  const r = await provider.generate(request(f1, f2));
  assert.equal(r.value.frames.length, 1);
  assert.deepEqual(r.usage, { inputTokens: 200, outputTokens: 40 }, 'usage covers both calls');
  const calls = readLog(log);
  assert.equal(calls.length, 2);
  const retryText = JSON.parse((calls[1]!.stdin as string).trim()).message.content.at(-1).text as string;
  assert.match(retryText, /^Describe frames f1 and f2\./);
  assert.match(retryText, /rejected/);
  assert.match(retryText, /frames\.0\.frameId/);
});

test('failed cloud authentication recommends the supported credentials', async () => {
  const { provider, f1, f2 } = setup('auth');
  await assert.rejects(provider.generate(request(f1, f2)), (err: unknown) => {
    assert.ok(err instanceof EngineError);
    assert.match(err.message, /authenticate with the configured cloud/);
    assert.match(err.fix, /Anthropic API/);
    return true;
  });
});

test('cancel kills the child quickly, and a pre-aborted signal never spawns it', async () => {
  const { log, provider, f1, f2 } = setup('hang');
  const ac = new AbortController();
  const started = Date.now();
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(provider.generate(request(f1, f2, ac.signal)), CancelledError);
  assert.ok(Date.now() - started < 1500);

  const before = readLog(log).length;
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(provider.generate(request(f1, f2, pre.signal)), CancelledError);
  assert.equal(readLog(log).length, before);
});

test('cloud status identifies the route and separates configuration from a successful test', async () => {
  const { provider, bin } = setup('ok');
  const status = await provider.status();
  assert.equal(status.ok, true);
  assert.equal(status.version, '2.1.300');
  assert.match(status.message, /Amazon Bedrock/);
  assert.equal(status.binary, bin);
  assert.equal(status.loginCommand, null);
});

test('old Claude login configurations, ambiguous routes and unknown route values never send a prompt', async () => {
  for (const cloud of [{ CLAUDE_CODE_USE_BEDROCK: '' }, { CLAUDE_CODE_USE_VERTEX: '1' }, { CLAUDE_CODE_USE_BEDROCK: 'custom' }]) {
    const { provider, f1, f2, log } = setup('ok', { ...cloud, FAKE_AUTH: 'in', ANTHROPIC_API_KEY: 'unused-fixture' });
    const status = await provider.status();
    assert.equal(status.ok, false);
    assert.equal(status.loginCommand, null);
    await assert.rejects(provider.generate(request(f1, f2)), /needs one configured cloud route/);
    assert.deepEqual(readLog(log), []);
  }
});

test('a missing binary is a fixable error', async () => {
  const p = new ClaudeCodeProvider(blankEngine('claude-code', { binary: '/nonexistent/claude' }), { env: testEnv({ CLAUDE_CODE_USE_BEDROCK: '1' }) });
  const dir = tempDir();
  const f1 = writePng(join(dir, 'f1.png'));
  await assert.rejects(p.generate(request(f1, f1)), (err: unknown) => err instanceof EngineError && /not found/.test(err.message) && /Settings/.test(err.fix));
});

test('parseClaudeStream falls back to the StructuredOutput tool input', () => {
  const out = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', name: 'StructuredOutput', input: { a: 1 } }] } }),
    'not json',
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', usage: { input_tokens: 3, output_tokens: 4 } }),
  ].join('\n');
  const p = parseClaudeStream(out);
  assert.deepEqual(p.json, { a: 1 });
  assert.equal(p.model, 'claude-opus-5-5');
  assert.deepEqual(p.usage, { inputTokens: 3, outputTokens: 4 });
  assert.equal(p.isError, false);
});
