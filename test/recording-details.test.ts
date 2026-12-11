// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { blankSession, createRecording, readSession, writeSession } from '../src/core/library.ts';
import { createProject, deleteProject } from '../src/core/projects.ts';
import { editRecordingDetails } from '../src/core/recording-details.ts';
import { withRecordingWrite } from '../src/core/recording-write.ts';
import { saveRecordingDetails } from '../src/main/recording-metadata.ts';
import { LibraryWrites } from '../src/main/library-writes.ts';
import { tempDir } from './export-fixture.test.ts';

async function waitForWriter(dir: string) {
  for (let i = 0; i < 300; i++) {
    if ((await readdir(dir)).some(n => n.startsWith('.vl-session-') && n !== '.vl-session-write')) return;
    await delay(10);
  }
  assert.fail('a second writer should be waiting for the session');
}

test('owner edits retain the stable ID, media, workflow links and original consent', () => {
  const before = blankSession('r', 'Original', { workflows: ['w'], meetingConsent: true });
  const after = editRecordingDetails(before, { title:' Better title ', notes:' Why we do this\n  on Fridays ', project:null }, before);
  assert.equal(after.id, before.id);
  assert.equal(after.title, 'Better title');
  assert.equal(after.notes, 'Why we do this\n  on Fridays');
  assert.deepEqual(after, { ...before, title:after.title, notes:after.notes });
  assert.throws(() => editRecordingDetails(after, {title:'  '}), /title/);
  assert.equal(editRecordingDetails(after, {title:'Better title'}, before), after, 'a retry of the saved changes is idempotent');
  assert.throws(() => editRecordingDetails(after, {title:'Different'}, before), /changed/);
  for (const status of ['recording','processing'] as const) assert.throws(() => editRecordingDetails({...before,status}, {notes:'Later'}), /finishes/);
  assert.throws(() => editRecordingDetails(before, {notes:'Later'}, before, true), /finishes/);
});

test('a processed recording reruns only when it moves into a different project', async () => {
  const lib = await tempDir('vl-recording-details-');
  const old = await createProject(lib, 'Old project');
  const next = await createProject(lib, 'Next project');
  const r = await createRecording(lib, 'Old title', {project:old.slug, status:'processed'});
  const fields = { title:'Edited', notes:'Context', project:old.slug };
  assert.deepEqual(await saveRecordingDetails(lib, r.id, fields, r.session), {changed:true, projectChanged:false, merge:false});
  assert.deepEqual(await saveRecordingDetails(lib, r.id, fields), {changed:false, projectChanged:false, merge:false});
  await assert.rejects(() => saveRecordingDetails(lib, r.id, {...fields, project:'missing-target'}));
  assert.deepEqual(await saveRecordingDetails(lib, r.id, {project:next.slug}, fields), {changed:true, projectChanged:true, merge:true});
  assert.deepEqual(await saveRecordingDetails(lib, r.id, {project:null}), {changed:true, projectChanged:true, merge:false});
  const saved = await readSession(r.dir);
  assert.equal(saved.title, 'Edited');
  assert.equal(saved.notes, 'Context');
  assert.equal(saved.project, null);
});

test('edits queued behind startup and edits based on stale metadata cannot replace the latest session', async () => {
  const lib = await tempDir('vl-recording-edits-');
  const r = await createRecording(lib, 'Before');
  const queue = new LibraryWrites();
  const first = queue.run(r.dir, () => saveRecordingDetails(lib, r.id, {notes:'First edit'}, r.session));
  const stale = queue.run(r.dir, () => saveRecordingDetails(lib, r.id, {notes:'Second edit'}, r.session));
  await first;
  await assert.rejects(stale, /changed/);
  const latest = await readSession(r.dir);
  const start = queue.run(r.dir, () => writeSession(r.dir, { ...latest, status:'processing' }));
  const late = queue.run(r.dir, () => saveRecordingDetails(lib, r.id, {title:'During processing'}, latest));
  await start;
  await assert.rejects(late, /finishes/);
  const result = await readSession(r.dir);
  assert.equal(result.notes, 'First edit');
  assert.equal(result.title, 'Before');
  assert.equal(result.status, 'processing');
});

test('recording edits cannot escape through a folder name or external symlink', async () => {
  const temporary = await tempDir('vl-recording-boundary-');
  const lib = join(temporary, 'lib');
  const other = join(temporary, 'other');
  const outside = await createRecording(other, 'Private');
  await mkdir(join(lib, 'recordings'), { recursive:true });
  await symlink(outside.dir, join(lib,'recordings','link'),'dir');
  await assert.rejects(() => saveRecordingDetails(lib, 'link', {title:'Changed'}), /outside/);
  await assert.rejects(() => saveRecordingDetails(lib, '../other', {title:'Changed'}), /valid recording/);
  assert.equal((await readSession(outside.dir)).title, 'Private');
});

test('a separate processing process and the editor cannot overwrite each other, including after a crash', { timeout: 15_000 }, async (t) => {
  const lib = await tempDir('vl-recording-process-');
  const r = await createRecording(lib, 'Original');
  // Hold the CLI's exact startup transition open between read and write; the parent uses the real editor adapter.
  const script = `
    import { once } from 'node:events';
    import { withRecordingWrite } from ${JSON.stringify(new URL('../src/core/recording-write.ts', import.meta.url).href)};
    import { readSession, writeSession } from ${JSON.stringify(new URL('../src/core/library.ts', import.meta.url).href)};
    const dir = process.argv[1];
    await withRecordingWrite(dir, async () => {
      const current = await readSession(dir);
      process.send('held');
      await once(process, 'message');
      await writeSession(dir, { ...current, status: 'processing' });
    });
    process.disconnect();
  `;
  const hold = async () => {
    const child = spawn(process.execPath, ['--input-type=module','--eval',script,r.dir], { stdio:['ignore','ignore','inherit','ipc'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    assert.deepEqual((await once(child, 'message'))[0], 'held');
    return child;
  };
  const started = await hold();
  const exited = once(started, 'exit');
  const blockedEdit = assert.rejects(saveRecordingDetails(lib, r.id, {title:'During startup'}), /finishes/);
  await waitForWriter(r.dir);
  started.send('continue');
  await Promise.all([exited, blockedEdit]);
  assert.equal((await readSession(r.dir)).title, 'Original');
  await writeSession(r.dir, r.session);
  const abandoned = await hold();
  const stopped = once(abandoned, 'exit');
  abandoned.kill('SIGKILL');
  await stopped;
  await saveRecordingDetails(lib, r.id, {title:'Recovered'});
  assert.equal((await readSession(r.dir)).title, 'Recovered');
  assert.ok(!(await readdir(r.dir)).some(n => n.startsWith('.vl-session-')));
});

test('a terminal project move waits for the recording editor and refuses to move a processing recording', { timeout: 15_000 }, async () => {
  const root = await tempDir('vl-cli-file-');
  const lib = join(root, 'lib');
  const r = await createRecording(lib, 'Original');
  const project = await createProject(lib, 'Engineering');
  const cli = join(import.meta.dirname, '..', 'src', 'cli', 'main.ts');
  const env = { ...process.env, VL_DATA: join(root, 'data'), VL_LIBRARY: lib };
  const move = (command: string, ...args: string[]) => new Promise<{ code: number | null; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'project', command, r.id, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, err }));
  });
  let finished: ReturnType<typeof move> | undefined;
  await withRecordingWrite(r.dir, async () => {
    finished = move('add', project.slug);
    await waitForWriter(r.dir);
    await writeSession(r.dir, { ...r.session, title: 'Edited title' });
  });
  assert.deepEqual(await finished, { code: 0, err: '' });
  const saved = await readSession(r.dir);
  assert.equal(saved.title, 'Edited title');
  assert.equal(saved.project, project.slug);
  await writeSession(r.dir, { ...saved, status: 'processing' });
  const refused = await move('remove');
  assert.equal(refused.code, 1);
  assert.match(refused.err, /finishes/);
  assert.equal((await readSession(r.dir)).project, project.slug);
});

test('deleting a project preserves an editor move that completed after the deletion scan', async () => {
  const lib = await tempDir('vl-project-cleanup-');
  const old = await createProject(lib, 'Old');
  const current = await createProject(lib, 'Current');
  const r = await createRecording(lib, 'Before', { project: old.slug });
  let removal: Promise<void> | undefined;
  await withRecordingWrite(r.dir, async () => {
    removal = deleteProject(lib, old.slug);
    await waitForWriter(r.dir);
    await writeSession(r.dir, { ...r.session, title: 'Revised', project: current.slug });
  });
  await removal;
  const latest = await readSession(r.dir);
  assert.equal(latest.title, 'Revised');
  assert.equal(latest.project, current.slug);
});
