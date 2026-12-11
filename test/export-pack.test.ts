// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// writePack / refreshPack: every pack file, only cited frames, references, review refresh, show formats.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExportError } from '../src/core/export/errors.ts';
import { listPackFrames, refreshPack, renderWorkflow, showWorkflow, writePack } from '../src/core/export/pack.ts';
import { lineTime } from '../src/core/export/references.ts';
import { readWorkflow } from '../src/core/library.ts';
import { Workflow } from '../src/core/schemas.ts';
import { CITED, fakeRecording, tempDir, triageWorkflow } from './export-fixture.test.ts';

async function files(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await files(join(dir, d.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

test('writePack writes every file and copies only the cited frames', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const result = await writePack(library, triageWorkflow(), { recordings: [recording] });
  const dir = join(library, 'workflows', 'triage-a-failed-build');
  assert.equal(result.dir, dir);
  const expectedFrames = [...CITED.map((f) => `frames/rec1/${f}.jpg`), 'frames/rec1/f004-zoom.jpg'].sort();
  assert.deepEqual(
    await files(dir),
    [
      'SKILL.md',
      ...expectedFrames,
      'references/knowledge.md',
      'references/steps.md',
      'references/timeline.md',
      'references/transcript.md',
      'workflow.json',
      'workflow.mmd',
    ].sort(),
  );
  assert.deepEqual(result.frames, expectedFrames);
  assert.deepEqual(result.missingFrames, []);
  assert.equal(await readFile(join(dir, 'frames/rec1/f004-zoom.jpg'), 'utf8'), 'JPEG-f004-zoom');
  // workflow.json is the validated source of truth and reads back through the library.
  const json = Workflow.parse(JSON.parse(await readFile(join(dir, 'workflow.json'), 'utf8')));
  assert.equal(json.slug, 'triage-a-failed-build');
  assert.deepEqual(await readWorkflow(library, json.slug), json);
  assert.match(await readFile(join(dir, 'workflow.mmd'), 'utf8'), /^flowchart TD\n/);
  assert.match(await readFile(join(dir, 'SKILL.md'), 'utf8'), /^---\nname: triage-a-failed-build\n/);
});

test('references: steps with evidence and frame links, knowledge, timeline and transcript', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  await writePack(library, triageWorkflow(), { recordings: [recording] });
  const dir = join(library, 'workflows', 'triage-a-failed-build');
  const steps = await readFile(join(dir, 'references/steps.md'), 'utf8');
  assert.match(steps, /^## 3a\.1\. Raise the memory limit$/m);
  assert.match(steps, /click \(high\), at 0:30, recording rec1, frame f004, click c-f004 – \[frame\]\(\.\.\/frames\/rec1\/f004\.jpg\) · \[zoom\]\(\.\.\/frames\/rec1\/f004-zoom\.jpg\)/);
  assert.match(steps, /speech \(medium\), at 0:25, recording rec1 – “if it's OOMKilled, raise the limit”/);
  assert.match(steps, /## One concrete run/);
  assert.match(steps, /value `4096`/);
  assert.match(steps, /the recording took “If OOMKilled”/);
  assert.ok(!steps.includes('3b.1)'), 'the concrete run follows the branch the recording showed');

  const knowledge = await readFile(join(dir, 'references/knowledge.md'), 'utf8');
  assert.match(knowledge, /### What if it's not memory but a timeout\?\n\n- Asked by: Alex\n- Answered by: Maya/);
  assert.match(knowledge, /## Warnings\n\n- Don't restart the runner/);

  const timeline = await readFile(join(dir, 'references/timeline.md'), 'utf8');
  assert.match(timeline, /\[00:12\] CLICK BuildBoard "Build #1234" \(link\)/);
  assert.ok(!timeline.includes('Unrelated chat much later'), 'only the covered stretch of the recording');
  assert.ok(!timeline.includes('Small talk'), 'before the task window');

  const transcript = await readFile(join(dir, 'references/transcript.md'), 'utf8');
  assert.match(transcript, /^- \[0:24\] \*\*Maya:\*\* If it's OOMKilled, raise the limit\.$/m);
  assert.match(transcript, /^- \[0:57\] \*\*Alex:\*\* What if it's not memory but a timeout\?$/m);
  assert.ok(!transcript.includes('Unrelated chat'));
});

test('evidence without a recording id is attributed when only one recording can be meant', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const wf = triageWorkflow();
  for (const n of wf.nodes) for (const e of n.evidence) e.recordingId = null;
  const result = await writePack(library, wf, { recordings: [recording] });
  assert.ok(result.workflow.nodes.every((n) => n.evidence.every((e) => e.recordingId === 'rec1')));
  assert.equal(result.frames.length, CITED.length + 1);
});

test('missing frames are reported; uncited frames are pruned on re-export', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const wf = triageWorkflow();
  wf.nodes[1]!.evidence.push({ kind: 'screen', grade: 'low', t: 14, frameId: 'f404', clickId: null, qaId: null, quote: null, recordingId: 'rec1' });
  const first = await writePack(library, wf, { recordings: [recording] });
  assert.deepEqual(first.missingFrames, ['frames/rec1/f404.jpg']);
  assert.ok(first.warnings.some((w) => w.includes('could not be found')));

  // Drop the step that cites f004 (and its zoom): re-export prunes them.
  wf.nodes = wf.nodes.filter((n) => n.id !== 'n3');
  wf.edges = wf.edges.filter((e) => e.from !== 'n3' && e.to !== 'n3');
  wf.edges.push({ id: 'z', from: 'd1', to: 'n4', label: 'OOMKilled' });
  const second = await writePack(library, wf, { recordings: [recording] });
  const dir = join(library, 'workflows', wf.slug);
  assert.ok(!existsSync(join(dir, 'frames/rec1/f004.jpg')));
  assert.ok(!existsSync(join(dir, 'frames/rec1/f004-zoom.jpg')));
  assert.ok(!second.frames.includes('frames/rec1/f004.jpg'));
});

test('frames cited from an earlier export are kept when that recording is not passed again', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const wf = triageWorkflow();
  await writePack(library, wf, { recordings: [recording] });
  await rm(recording.dir, { recursive: true });
  const again = await writePack(library, wf, { recordings: [] });
  assert.equal(again.frames.length, CITED.length + 1);
  assert.deepEqual(again.missingFrames, []);
});

test('frame files outside the recording .vl folder and symlinked frames are not copied', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const outside = join(await tempDir(), 'secret.jpg');
  await writeFile(outside, 'SECRET');
  const frames = recording.frames.map((f) => (f.id === 'f001' ? { ...f, file: '../../../../secret.jpg' } : f));
  await rm(join(recording.dir, '.vl/frames/f002.jpg'));
  await symlink(outside, join(recording.dir, '.vl/frames/f002.jpg'));
  const result = await writePack(library, triageWorkflow(), { recordings: [{ ...recording, frames }] });
  assert.ok(result.missingFrames.includes('frames/rec1/f001.jpg'));
  assert.ok(result.missingFrames.includes('frames/rec1/f002.jpg'));
  assert.ok(result.warnings.some((w) => w.includes('outside')));
});

test('refreshPack rewrites the review-editable files and keeps timeline, transcript and frames', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const wf = triageWorkflow();
  await writePack(library, wf, { recordings: [recording] });
  const dir = join(library, 'workflows', wf.slug);
  const timeline = await readFile(join(dir, 'references/timeline.md'), 'utf8');
  const transcript = await readFile(join(dir, 'references/transcript.md'), 'utf8');
  const edited = { ...wf, status: 'approved' as const, approvedAt: '2026-10-03T00:00:00.000Z', version: 2 };
  edited.nodes = edited.nodes.map((n) => (n.id === 'n4' ? { ...n, title: 'Click Save', target: { label: 'Save changes', role: 'button' } } : n));
  const result = await refreshPack(library, edited);
  const skill = await readFile(join(dir, 'SKILL.md'), 'utf8');
  assert.ok(skill.includes('**Save changes**'));
  assert.ok(!skill.includes('Draft – not yet reviewed'));
  assert.equal((await readWorkflow(library, wf.slug)).version, 2);
  assert.match(await readFile(join(dir, 'references/steps.md'), 'utf8'), /3a\.2\. Click Save/);
  assert.equal(await readFile(join(dir, 'references/timeline.md'), 'utf8'), timeline);
  assert.equal(await readFile(join(dir, 'references/transcript.md'), 'utf8'), transcript);
  assert.equal((await listPackFrames(dir)).size, CITED.length + 1);
  assert.deepEqual(result.missingFrames, []);
});

test('invalid workflows and slugs are refused with a fix', async () => {
  const library = await tempDir();
  await assert.rejects(writePack(library, { ...triageWorkflow(), nodes: 'nope' } as never, { recordings: [] }), (e: unknown) => e instanceof ExportError && e.code === 'invalid-workflow' && /Fix/.test(e.message));
  await assert.rejects(writePack(library, triageWorkflow({ slug: '../escape' }), { recordings: [] }), (e: unknown) => e instanceof ExportError && e.code === 'invalid-slug');
  assert.ok(!existsSync(join(library, 'escape')));
});

test('show formats for the CLI', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const wf = triageWorkflow();
  await writePack(library, wf, { recordings: [recording] });
  assert.match(await showWorkflow(library, wf.slug, 'skill'), /^---\nname: triage-a-failed-build/);
  assert.equal(JSON.parse(await showWorkflow(library, wf.slug, 'json')).slug, wf.slug);
  assert.match(await showWorkflow(library, wf.slug, 'steps'), /\[zoom\]\(\.\.\/frames\/rec1\/f004-zoom\.jpg\)/);
  assert.match(renderWorkflow(wf, 'mermaid'), /^flowchart TD/);
  await assert.rejects(showWorkflow(library, 'nope', 'skill'), (e: unknown) => e instanceof ExportError && e.code === 'no-workflow');
});

test('a stray symlink in the pack frames folder is replaced, never written through', async () => {
  const library = await tempDir();
  const recording = await fakeRecording(library);
  const victimDir = await tempDir();
  const dir = join(library, 'workflows', 'triage-a-failed-build');
  await mkdir(join(dir, 'frames'), { recursive: true });
  await symlink(victimDir, join(dir, 'frames', 'rec1'));
  await writePack(library, triageWorkflow(), { recordings: [recording] });
  assert.deepEqual(await readdir(victimDir), []);
  assert.equal((await listPackFrames(dir)).size, CITED.length + 1);
});

test('lineTime parses evidence log stamps', () => {
  assert.equal(lineTime('[01:23] CLICK'), 83);
  assert.equal(lineTime('[1:02:03] X'), 3723);
  assert.equal(lineTime('[00:05.5] X'), 5.5);
  assert.equal(lineTime('no stamp'), null);
});
