// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Security and transparency: credentials are masked before prompts and files, stored keys reach no other program,
// every request sent to an engine is logged with where it went, and destinations are described honestly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { z } from 'zod';
import { neutralize } from '../src/core/export/sanitize.ts';
import { withAudit, readSent } from '../src/core/llm/audit.ts';
import { withCache } from '../src/core/llm/cache.ts';
import { engineDestination, summariseSent } from '../src/core/llm/destination.ts';
import { childEnv } from '../src/core/llm/discover.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { renderLine } from '../src/core/pipeline/evidence.ts';
import { hasSecret, redactSecrets, REDACTED } from '../src/core/secrets.ts';
import { readStoredKeys, STORED_KEY_ENV, withoutStoredKeys } from '../src/core/util/env.ts';
import { tempDir } from './export-fixture.test.ts';

test('credentials are masked; ordinary text is left alone', () => {
  const secrets = [
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd',
    'ghp_0123456789abcdefghijABCDEFGHIJklmnopqr',
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEF',
    'glpat-AbCdEfGhIjKlMnOpQrSt12',
    'xoxb-1234567890-abcdefghijkl',
    'AKIAIOSFODNN7EXAMPLE',
    'AIzaSyA-0123456789abcdefghijklmnopqrstu',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    'sk_live_51HAbCdEfGhIjKlMnOp',
    'hf_AbCdEfGhIjKlMnOpQrStUvWxYz01234567',
  ];
  for (const s of secrets) {
    const out = redactSecrets(`The key is ${s} — paste it here.`);
    assert.ok(!out.includes(s), s);
    assert.ok(out.includes(REDACTED), s);
  }
  assert.equal(redactSecrets('Authorization: Bearer abcdefghijklmnop1234567890'), `Authorization: Bearer ${REDACTED}`);
  assert.equal(redactSecrets('https://maya:hunter2hunter2@git.example.com/repo'), `https://maya:${REDACTED}@git.example.com/repo`);
  assert.equal(redactSecrets('password = "correct horse"'), 'password = "correct horse"', 'a quoted value with a space is left alone (too ambiguous)');
  assert.equal(redactSecrets('api_key=abc123def456'), `api_key=${REDACTED}`);
  assert.match(redactSecrets('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----'), /^\[secret removed\]$/);
  // A key cut off on screen has no END line: its header and key material go, the text after it stays.
  assert.equal(
    redactSecrets('Step 1\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxyz0123456789abcdefghij\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n\n## Steps\n\n1. Click **Save**.\n'),
    'Step 1\n[secret removed]\n\n## Steps\n\n1. Click **Save**.\n',
  );
  assert.equal(redactSecrets('It starts with -----BEGIN PRIVATE KEY----- and then the rest of the sentence stays.'), 'It starts with [secret removed] and then the rest of the sentence stays.');
  // Cut off inside JSON (line breaks written as \n), an encrypted key's header lines, and a numbered listing.
  assert.equal(redactSecrets('{"private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\nBKcwggSjAgEAAoIBAQDKx0123456789\\n", "client_email": "bot@example.com"'), '{"private_key": "[secret removed]\\n", "client_email": "bot@example.com"');
  assert.equal(
    redactSecrets('-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,ABCDEF0123456789ABCDEF0123456789\n\nMIIEowIBAAKCAQEAxyz0123456789abcdefghij\nThen open **Settings**.'),
    '[secret removed]\nThen open **Settings**.',
  );
  assert.equal(redactSecrets('-----BEGIN OPENSSH PRIVATE KEY-----\n     2\tb3BlbnNzaC1rZXktdjEAAAAABG5vbmU\n     3\tAAAAEbm9uZQAAAAAAAAABAAABlwAAAAdz\nDone.'), '[secret removed]\nDone.');
  // Shapes found missing in review: prefixed env names, JSON keys, AWS secrets, refresh tokens, webhooks, OAuth tokens.
  for (const [input, secret] of [
    ['DB_PASSWORD=s3cr3tPassw0rd', 's3cr3tPassw0rd'],
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    ['{"password": "hunter2hunter2", "user": "maya"}', 'hunter2hunter2'],
    ['"apiKey":"abcd1234efgh5678"', 'abcd1234efgh5678'],
    ['refresh_token=1//0gAbCdEfGhIjKlMn', '1//0gAbCdEfGhIjKlMn'],
    ['https://hooks.slack.com/services/T0000000/B0000000/XXXXXXXXXXXXXXXXXXXXXXXX', 'XXXXXXXXXXXXXXXXXXXXXXXX'],
    ['ya29.a0AfH6SMBxAbCdEfGhIjKlMnOpQrStUv', 'ya29.a0AfH6SMBxAbCdEfGhIjKlMnOpQrStUv'],
    ['token 9f8e7d6c5b4a39281706f5e4d3c2b1a0', '9f8e7d6c5b4a39281706f5e4d3c2b1a0'],
  ] as const) {
    const out = redactSecrets(input);
    assert.ok(!out.includes(secret), input);
  }
  assert.deepEqual(JSON.parse(redactSecrets('{"password": "hunter2hunter2", "user": "maya"}')), { password: REDACTED, user: 'maya' }, 'JSON stays valid');
  for (const plain of [
    'Raise the memory limit from 2048 to 4096 MB, then click Save.',
    'Type the value into the Password field.',
    'Commit 3f2a9c1e5b7d8f0a1c2e4b6d8f0a2c4e6b8d0f2a passed.',
    'Open the task-management board and skim the backlog.',
    'Use {{memory_limit}} and the token count shown in Settings.',
    'Cover the basic responsibilities and basic internationalization first.',
    'Bearer bonds and token ring networks are history.',
    'Open https://docs.example.com/guide:intro@section for details.',
  ]) {
    assert.equal(redactSecrets(plain), plain, plain);
    assert.equal(hasSecret(plain), false);
  }
});

test('masking stays fast on long or adversarial text', () => {
  for (const input of ['x.y-'.repeat(50_000), 'a.'.repeat(100_000), 'a-b_'.repeat(50_000) + '=', `${'token '.repeat(20_000)}x`, `${'a://'.repeat(30_000)}`]) {
    const started = performance.now();
    redactSecrets(input);
    assert.ok(performance.now() - started < 1500, `${input.slice(0, 12)}… took ${Math.round(performance.now() - started)} ms`);
  }
});

test('masking reaches prompts (evidence lines) and every neutralised file', () => {
  const key = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  assert.ok(!renderLine({ t: 12, kind: 'FRAME', text: `Terminal shows export ANTHROPIC_API_KEY=${key}`, clickId: null, frameId: 'f1' }).includes(key));
  const md = neutralize(`Run \`curl -H "x-api-key: ${key}"\` then !\`ls\``);
  assert.ok(!md.includes(key));
  assert.ok(!md.includes('!`'));
  assert.equal(neutralize(md), md, 'still idempotent');
});

test('Lrny’s stored API keys reach no other program', () => {
  const env = { PATH: '/usr/bin', HOME: '/Users/x', [STORED_KEY_ENV.anthropic]: 'sk-ant-x', [STORED_KEY_ENV.openai]: 'sk-x', CLAUDE_CODE_ENTRYPOINT: 'cli' };
  const child = childEnv(env);
  assert.equal(child[STORED_KEY_ENV.anthropic], undefined);
  assert.equal(child[STORED_KEY_ENV.openai], undefined);
  assert.equal(child.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.equal(child.PATH, '/usr/bin');
  assert.deepEqual(Object.keys(withoutStoredKeys(env)).sort(), ['CLAUDE_CODE_ENTRYPOINT', 'HOME', 'PATH']);
  assert.equal(env[STORED_KEY_ENV.anthropic], 'sk-ant-x', 'the original env is not changed');
});

test('the app hands stored keys to its processing child on stdin, not in its environment', async () => {
  const { Readable } = await import('node:stream');
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
  await readStoredKeys(Readable.from([JSON.stringify({ [STORED_KEY_ENV.openai]: 'sk-from-app', PATH: '/evil', NODE_OPTIONS: '--require x' })]), env);
  assert.deepEqual(env, { PATH: '/usr/bin', [STORED_KEY_ENV.openai]: 'sk-from-app' }, 'only its own key variables are taken');
  await readStoredKeys(Readable.from([]), env); // nothing stored: nothing changes
  assert.equal(env[STORED_KEY_ENV.openai], 'sk-from-app');
  // Started by another program, the CLI reads them from stdin first and does not hang once stdin closes.
  const { spawnSync } = await import('node:child_process');
  const root = await tempDir();
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli', 'main.ts'), 'list', '--keys-from-app', '--library', join(root, 'lib')], { input: JSON.stringify({ [STORED_KEY_ENV.openai]: 'sk-x' }), env: { ...process.env, VL_DATA: join(root, 'data') }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
});

test('destinations say who receives the data, on whose account', () => {
  assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }).where, /an approved Claude cloud provider once it is configured/);
  assert.match(engineDestination({ provider: 'codex', baseUrl: null }).where, /OpenAI, through your own Codex CLI authentication/);
  assert.match(engineDestination({ provider: 'anthropic', baseUrl: null }).where, /api\.anthropic\.com\), with your API key/);
  assert.deepEqual(engineDestination({ provider: 'openai', baseUrl: 'http://localhost:11434/v1' }), { engine: 'Local model', where: 'a model running on this computer (localhost:11434)', local: true });
  assert.equal(engineDestination({ provider: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1' }).where, 'integrate.api.nvidia.com, with your API key');
  assert.equal(engineDestination({ provider: 'openai', baseUrl: null }).local, false);
  assert.equal(engineDestination({ provider: 'handoff', baseUrl: null }).local, false);
});

test('every request actually sent is logged with its destination; cache hits are not', async () => {
  const dir = await tempDir('vl-sent-');
  const file = join(dir, 'sent.jsonl');
  const fake = new FakeProvider(() => ({ ok: true }), { id: 'codex', model: 'gpt-x', usage: { inputTokens: 900, outputTokens: 40 } });
  const p = withAudit(withCache(fake, join(dir, 'cache')), file, engineDestination({ provider: 'codex', baseUrl: null }));
  const req = { system: 'sys', prompt: 'hello world', images: [{ id: 'f1', path: '/nope.jpg', mediaType: 'image/jpeg' as const }], schema: z.object({ ok: z.boolean() }), schemaName: 'meeting_notes' };
  await p.generate({ ...req, images: [] });
  await p.generate({ ...req, images: [] });
  const s = await readSent(file);
  assert.equal(s.requests, 1, 'the second answer came from the cache');
  assert.equal(s.characters, 'sys'.length + 'hello world'.length);
  assert.deepEqual(s.where, [{ engine: 'Codex', where: 'OpenAI, through your own Codex CLI authentication (ChatGPT plan or API billing)', local: false, requests: 1 }]);
  assert.deepEqual(await readSent(join(dir, 'missing.jsonl')), summariseSent([]));
});

test('the gate masks every prompt before it is sent, and logs retries and failures', async () => {
  const dir = await tempDir('vl-gate-');
  const file = join(dir, 'sent.jsonl');
  const key = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  const fake = new FakeProvider(() => ({ ok: true }));
  const dest = engineDestination({ provider: 'codex', baseUrl: null });
  const p = withAudit(fake, file, dest);
  const req = { system: `Narration: my key is ${key}`, prompt: `Window "Terminal — export OPENAI_API_KEY=${key}"`, images: [], schema: z.object({ ok: z.boolean() }), schemaName: 'perception' };
  await p.generate(req);
  assert.ok(!JSON.stringify(fake.calls).includes(key), 'neither system nor prompt carries the key');
  // A provider that needed its retry, and one that failed after sending.
  const retried = withAudit({ ...fake, generate: async () => ({ value: { ok: true }, usage: { inputTokens: 1, outputTokens: 1 }, model: 'm', cached: false, attempts: 2 }) } as never, file, dest);
  await retried.generate(req);
  const failing = withAudit({ ...fake, generate: async () => { throw Object.assign(new Error('rate limited'), { attempts: 1 }); } } as never, file, dest);
  await assert.rejects(failing.generate(req), /rate limited/);
  const s = await readSent(file);
  assert.equal(s.requests, 4, '1 + 2 (a retry is sent again) + 1 that failed');
  assert.equal(s.failed, 1);
});

test('workflow and brief files written for agents are masked, and get_step answers are neutralised', async () => {
  const { writeWorkflowJson, readWorkflow } = await import('../src/core/library.ts');
  const { triageWorkflow } = await import('./export-fixture.test.ts');
  const lib = await tempDir('vl-mask-');
  const key = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  const wf = triageWorkflow();
  const n0 = wf.nodes[1]!;
  const leaky = { ...wf, nodes: wf.nodes.map((n) => (n.id === n0.id ? { ...n, detail: `Paste ${key} into the field.` } : n)) };
  await writeWorkflowJson(lib, leaky);
  const back = await readWorkflow(lib, wf.slug);
  assert.ok(!JSON.stringify(back).includes(key));
  assert.match(back.nodes.find((n) => n.id === n0.id)!.detail ?? '', /\[secret removed\]/);
});

test('“Keep everything on this computer” stops the app’s processing (process --config) before anything is sent', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { engine, saveSettings, defaultSettings } = await import('../src/core/settings.ts');
  const root = await tempDir();
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  const env = { ...process.env, VL_DATA: data, VL_LIBRARY: join(root, 'lib') };
  await saveSettings({ ...defaultSettings(), localOnly: true }, env);
  const run = (provider: 'codex' | 'openai', baseUrl: string | null) => {
    const config = join(root, `${provider}.json`);
    const eng = engine(provider, null, { baseUrl });
    writeFileSync(config, JSON.stringify({ recordingDir: join(root, 'missing'), library: join(root, 'lib'), engines: { perception: eng, reasoning: eng }, maxFrames: 10, install: [], mergeInto: [], speechModel: 'x', modelsDir: join(root, 'models'), fresh: [] }));
    return spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli', 'main.ts'), 'process', '--config', config, '--json'], { env, encoding: 'utf8' });
  };
  const cloud = run('codex', null);
  assert.notEqual(cloud.status, 0);
  assert.match(cloud.stdout + cloud.stderr, /Keep everything on this computer/);
  // A local model passes the check (and then fails later only because the recording doesn't exist).
  const local = run('openai', 'http://localhost:11434/v1');
  assert.doesNotMatch(local.stdout + local.stderr, /Keep everything on this computer/);
});

test('Settings checks only the engines you chose, and only local ones while local-only is on (a check of a cloud engine reaches its servers)', async () => {
  const { engine, defaultSettings, statusCheckSkipped } = await import('../src/core/settings.ts');
  const s = { ...defaultSettings(), engines: { perception: engine('claude-code'), reasoning: engine('claude-code') } };
  assert.equal(statusCheckSkipped('claude-code', engine('claude-code'), s, null), null);
  assert.equal(statusCheckSkipped('codex', engine('codex'), s, null), null); // `codex --version`, nothing sent
  assert.match(statusCheckSkipped('anthropic', engine('anthropic'), s, true)?.message ?? '', /Checked once you choose/);
  assert.ok(statusCheckSkipped('openai', engine('openai'), s, false));
  assert.equal(statusCheckSkipped('openai', engine('openai', null, { baseUrl: 'http://localhost:11434/v1' }), s, null), null);
  const chosen = { ...s, engines: { ...s.engines, reasoning: engine('anthropic') } };
  assert.equal(statusCheckSkipped('anthropic', engine('anthropic'), chosen, true), null);
  const local = { ...chosen, localOnly: true };
  for (const id of ['claude-code', 'codex', 'anthropic', 'handoff'] as const) assert.match(statusCheckSkipped(id, engine(id), local, null)?.message ?? '', /Keep everything on this computer/, id);
  assert.equal(statusCheckSkipped('openai', engine('openai', null, { baseUrl: 'http://127.0.0.1:1234/v1' }), local, null), null);
});
