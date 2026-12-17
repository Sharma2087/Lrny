// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Diagnostics, LOG_LIMIT, failureCategory } from '../src/core/diagnostics.ts';

test('diagnostics allow only typed context, survive torn writes and freeze the preview', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lrny-report-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const log = new Diagnostics(dir);
  assert.throws(() => log.snapshot(''));
  const file = join(dir, 'events.jsonl');
  log.record({ event: 'process', stage: 'transcribe', job: 2 });
  const privateValue = 'https://secret.invalid/?token=FAKE';
  log.record({ event: 'process', message: privateValue } as any);
  log.record({ event: 'process', stage: privateValue } as any);
  assert.ok(!readFileSync(file, 'utf8').includes(privateValue));
  appendFileSync(file, JSON.stringify({at:Date.now(),event:'process',title:privateValue})+'\n{"partial":\n');
  const preview = log.preview();
  assert.equal(JSON.parse(preview).events.length, 1);
  assert.ok(!preview.includes(privateValue));
  log.record({event:'quit'});
  assert.equal(log.snapshot(preview), preview);
  assert.notEqual(log.preview(), preview);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
  writeFileSync(file, 'x'.repeat(LOG_LIMIT));
  log.record({event:'failure', reason:'write'});
  assert.ok(statSync(file).size < LOG_LIMIT);
  assert.equal(JSON.parse(log.preview()).events.length, 1);
});

test('inaccessible logs never take down capture', () => {
  const log = new Diagnostics(join(import.meta.filename, 'not-a-directory'));
  log.record({event:'quit'});
  assert.equal(JSON.parse(log.preview()).loggingIncomplete, true);
});

test('next launch records an interrupted run and only a fixed failure category', t => {
  const dir = mkdtempSync(join(tmpdir(),'lrny-restart-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const first = new Diagnostics(dir);
  first.record({event:'process',job:1,stage:'transcribe',reason:failureCategory('ENOSPC /private/example')});
  appendFileSync(join(dir, 'events.jsonl'), '{"torn"');
  const next = new Diagnostics(dir);
  next.launch({platform:'darwin',arch:'arm64',version:'0',electron:'44',node:'24',os:'27',fingerprint:'1234567890abcdef',ramMiB:8000,cores:4,packaged:true});
  const report = next.preview();
  assert.ok(!report.includes('/private'));
  assert.deepEqual(JSON.parse(report).events.map((e: {event:string}) => e.event), ['process','unclean-exit','launch']);
  assert.equal(JSON.parse(report).events[0].reason,'no-space');
});

test('sanitized reports remove machine details throughout, preserve failures and bind saving to the preview', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lrny-sanitized-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = new Diagnostics(dir);
  const build = { platform: 'darwin', arch: 'arm64', version: '0.1.0', electron: '44', node: '24', os: '27.3.4',
    fingerprint: 'fedcba9876543210', ramMiB: 32768, cores: 14, packaged: true } as const;
  log.launch(build);
  log.record({ event: 'sample', cpuPercent: 95, freeMiB: 281, diskFreeMiB: 124879, purgeableMiB: 611,
    processes: [{ role: 'renderer', count: 3, cpuPercent: 66, workingSetMiB: 1398, peakMiB: 2317 }] });
  log.record({ event: 'media', audio: 'quiet', job: 1, seconds: 395, chunks: 389, videoKiB: 89710, maxWriteMs: 912 });
  log.record({ event: 'process', job: 1, phase: 'failed', stage: 'transcribe', reason: 'memory' });
  const compact = log.preview();
  const parsed = JSON.parse(compact);
  assert.equal(parsed.detail, 'sanitized');
  const safeBuild = { version: '0.1.0', packaged: true, electron: '44', node: '24' };
  assert.deepEqual(parsed.build, safeBuild);
  assert.deepEqual(parsed.events, [
    { event: 'launch', build: safeBuild },
    { event: 'sample', cpu: '90%+', freeMemory: '<512 MiB', freeDisk: '8 GiB+',
      processes: [{ role: 'renderer', cpu: '50–89%', workingSet: '512 MiB–<2 GiB' }] },
    { event: 'media', job: 1, audio: 'quiet' },
    { event: 'process', job: 1, phase: 'failed', stage: 'transcribe', reason: 'memory' },
  ]);
  const detailed = log.preview('detailed');
  assert.deepEqual(JSON.parse(detailed).build, build);
  assert.ok(JSON.parse(detailed).events[0].at);
  assert.equal(JSON.parse(detailed).events[1].processes[0].peakMiB, 2317);
  assert.throws(() => log.snapshot(compact));
  assert.equal(log.snapshot(detailed), detailed);
  assert.equal(log.preview(), compact);
  assert.throws(() => log.snapshot(detailed));
  assert.throws(() => log.snapshot(compact + ' '));
  assert.throws(() => log.preview('anything' as never));
  assert.throws(() => log.snapshot(compact));
});

test('Codex hard and stalled deadlines are classified as timeouts in sanitized reports', () => {
  assert.equal(failureCategory('Codex did not answer within 1200 s.'), 'timeout');
  assert.equal(failureCategory('Codex sent no progress for 5 minutes.'), 'timeout');
});
