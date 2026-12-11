// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small pure modules: import speaker names, settings, library ids and slugs, progress folding, renderer helpers.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { speakersOf } from '../src/core/import.ts';
import { newRecordingId, uniqueSlug } from '../src/core/library.ts';
import { skillRoots } from '../src/core/paths.ts';
import { applyEvent } from '../src/core/progress.ts';
import { STAGES } from '../src/core/constants.ts';
import { defaultSettings, engine, isLocalConfig, loadSettings, saveSettings } from '../src/core/settings.ts';
import { formatTime, slugify, stableStringify } from '../src/core/util/fs.ts';
import { abortable, CancelledError, mapLimit, sleep } from '../src/core/util/abort.ts';
import { navItemOf, parseHash, routeHash } from '../src/shared/routes.ts';
import { duration, plural, tokens } from '../src/renderer/format.ts';
import type { ProcessingState } from '../src/shared/api.ts';

test('speaker names come from Teams voice tags and SRT prefixes, in order of appearance', () => {
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Maya Chen>Hi.</v>\n\n00:00:03.000 --> 00:00:04.000\n<v Alex Rivera>Hello.</v>\n\n00:00:05.000 --> 00:00:06.000\n<v Maya Chen>Again.</v>\n';
  assert.deepEqual(speakersOf(vtt, 'meeting.vtt').map((p) => p.name), ['Maya Chen', 'Alex Rivera']);
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nSam Lee: Let us start.\n';
  assert.deepEqual(speakersOf(srt, 'call.srt').map((p) => p.name), ['Sam Lee']);
});

test('only localhost OpenAI-compatible endpoints count as local engines', () => {
  assert.equal(isLocalConfig(engine('openai', 'llama', { baseUrl: 'http://localhost:11434/v1' })), true);
  assert.equal(isLocalConfig(engine('openai', 'x', { baseUrl: 'http://127.0.0.1:1234/v1' })), true);
  assert.equal(isLocalConfig(engine('openai', 'x', { baseUrl: 'https://api.openai.com/v1' })), false);
  assert.equal(isLocalConfig(engine('handoff')), false, 'the agent answering a hand-off folder may use the cloud');
  assert.equal(isLocalConfig(engine('codex')), false);
});

test('settings round-trip and merge with defaults', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vl-settings-'));
  const env = { VL_DATA: dir } as NodeJS.ProcessEnv;
  assert.deepEqual(await loadSettings(env), defaultSettings());
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ schema: 'visuallearner/settings@1', maxFrames: 80, capture: { fieldText: true } }));
  const s = await loadSettings(env);
  assert.equal(s.maxFrames, 80);
  assert.equal(s.capture.fieldText, true);
  assert.equal(s.capture.microphone, true, 'missing keys come from the defaults');
  await saveSettings({ ...s, localOnly: true }, env);
  assert.equal((await loadSettings(env)).localOnly, true);
  await rm(dir, { recursive: true, force: true });
});

test('recording ids are time-stamped and slugs never collide', async () => {
  assert.equal(newRecordingId('Triage a failed build!', new Date(2026, 9, 21, 3, 4, 5)), '2026-10-21-030405-triage-a-failed-build');
  assert.equal(newRecordingId('', new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02-030405');
  const lib = await mkdtemp(join(tmpdir(), 'vl-slug-'));
  await mkdir(join(lib, 'workflows', 'deploy-the-app'), { recursive: true });
  assert.equal(uniqueSlug(lib, 'Deploy the app'), 'deploy-the-app-2');
  assert.equal(uniqueSlug(lib, 'Deploy the app', new Set(['deploy-the-app-2'])), 'deploy-the-app-3');
  await rm(lib, { recursive: true, force: true });
  assert.equal(slugify('  Ünïcode & spaces — here  '), 'unicode-spaces-here');
  assert.ok(slugify('x'.repeat(100)).length <= 64);
});

test('skill roots honour CODEX_HOME', () => {
  const r = skillRoots({ HOME: '/h', CODEX_HOME: '/c' } as NodeJS.ProcessEnv);
  assert.deepEqual(r, { claude: '/h/.claude/skills', codex: '/c/skills', agents: '/h/.agents/skills' });
  assert.equal(skillRoots({ HOME: '/h' } as NodeJS.ProcessEnv).codex, '/h/.codex/skills');
});

test('progress events fold into the processing state', () => {
  const st: ProcessingState = {
    recordingId: 'r',
    running: true,
    stages: STAGES.map((stage) => ({ stage, status: 'pending', done: 0, total: 0, message: null, seconds: null })),
    warnings: [],
    error: null,
    usage: { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 },
    summary: null,
    workflows: [],
  };
  applyEvent(st, { type: 'stage', stage: 'perceive', status: 'start' });
  applyEvent(st, { type: 'progress', stage: 'perceive', done: 2, total: 4, message: '2 of 4' });
  applyEvent(st, { type: 'stage', stage: 'prepare', status: 'cached' });
  applyEvent(st, { type: 'warning', message: 'w', fix: 'f' });
  applyEvent(st, { type: 'usage', calls: 3, cachedCalls: 1, inputTokens: 10, outputTokens: 2 });
  applyEvent(st, { type: 'error', message: 'boom', fix: 'retry' });
  const perceive = st.stages.find((s) => s.stage === 'perceive');
  assert.deepEqual([perceive?.status, perceive?.done, perceive?.total, perceive?.message], ['running', 2, 4, '2 of 4']);
  assert.equal(st.stages.find((s) => s.stage === 'prepare')?.status, 'cached');
  assert.deepEqual(st.warnings, [{ message: 'w', fix: 'f' }]);
  assert.equal(st.usage.calls, 3);
  assert.deepEqual(st.error, { message: 'boom', fix: 'retry' });
});

test('abort helpers honour a signal that fired before the wait began', async () => {
  const c = new AbortController();
  c.abort();
  await assert.rejects(sleep(10_000, c.signal), CancelledError);
  await assert.rejects(abortable(new Promise(() => {}), c.signal), CancelledError);
  const d = new AbortController();
  const t0 = Date.now();
  setTimeout(() => d.abort(), 20);
  await assert.rejects(sleep(10_000, d.signal), CancelledError);
  assert.ok(Date.now() - t0 < 1000);
  let peak = 0;
  let live = 0;
  const out = await mapLimit([1, 2, 3, 4, 5], 2, async (x) => {
    peak = Math.max(peak, ++live);
    await sleep(5);
    live--;
    return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10]);
  assert.equal(peak, 2);
});

test('formatting helpers', () => {
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  assert.equal(plural(1, 'step'), '1 step');
  assert.equal(plural(3, 'step'), '3 steps');
  assert.equal(typeof duration(125), 'string');
  assert.equal(typeof tokens(1_234_567), 'string');
});

test('renderer routes round-trip through the URL hash', () => {
  for (const r of [
    { view: 'library' },
    { view: 'recording', id: '2026-10-21-0247 x' },
    { view: 'workflow', slug: 'triage', tab: 'knowledge' },
    { view: 'workflow', slug: 'triage', tab: 'steps' },
    { view: 'settings', section: 'privacy' },
    { view: 'record' },
    { view: 'import' },
  ] as const) {
    assert.deepEqual(parseHash(routeHash(r)), r);
  }
  assert.deepEqual(parseHash('#/nonsense'), { view: 'library' });
  assert.equal(navItemOf({ view: 'workflow', slug: 's', tab: 'steps' }), 'library');
});
