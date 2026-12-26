// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A project linked to a code folder: the link is kept beside the project, a sync writes what a person approved, an
// approval later is picked up by the next sync, and unlinking removes exactly what was written. Fake home, fake repo.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_FOLDERS_FILE, linkAgentFolder, readAgentFolders, syncAgentFolders, syncLinkedProjects, unlinkAgentFolder, unlinkAllAgentFolders } from '../src/core/agent-folders.ts';
import { saveIntake } from '../src/core/learning-store.ts';
import { reviewFact } from '../src/core/knowledge.ts';
import { writePack } from '../src/core/export/pack.ts';
import { createRecording, readSession, updateSession, writeWorkflowJson } from '../src/core/library.ts';
import { createProject, projectDir, updateProject } from '../src/core/projects.ts';
import type { Fact } from '../src/core/schemas.ts';
import { fakeRecording, tempDir, triageWorkflow } from './export-fixture.test.ts';

const T0 = '2026-11-01T10:00:00.000Z';
const NOW = new Date('2026-11-20T10:00:00.000Z');

const fact = (id: string, kind: Fact['kind'], text: string, status: Fact['status'], recordingId = 'r1'): Fact => ({
  id,
  kind,
  text,
  question: null,
  owner: null,
  due: null,
  status,
  version: 1,
  history: [],
  sources: [{ learning: null, recordingId, recordingTitle: 'Weekly sync', recordedAt: T0, t: 75, speaker: 'Maya Chen', quote: 'let us raise it to four gigs' }],
  flags: [],
  createdAt: T0,
  updatedAt: T0,
  approvedAt: status === 'approved' ? T0 : null,
});

test('link, sync after an approval, and unlink a code folder', async () => {
  const root = await tempDir('vl-agent-folders-');
  const lib = join(root, 'lib');
  const home = join(root, 'home');
  const repo = join(home, 'code', 'app');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'README.md'), '# app\n');

  const p = await createProject(lib, 'Build reliability', 'Keeping CI green.');
  // A draft workflow from a recording filed under the project.
  const rec = await createRecording(lib, 'Weekly sync');
  await updateSession(rec.dir, (s) => void (s.project = p.slug));
  await updateProject(lib, p.slug, (x) => ({ ...x, facts: [fact('k1', 'decision', 'Raise the memory limit to 4096 MB', 'approved', rec.id), fact('k2', 'fact', 'The nightly build runs at 02:00 UTC', 'draft', rec.id)], merged: [{ recordingId: rec.id, key: 'a', at: T0 }] }));
  assert.equal((await readSession(rec.dir)).project, p.slug);
  const draft = triageWorkflow({ sources: [{ recordingId: rec.id, title: 'Weekly sync', taskId: 't1', start: 0, end: 60, mode: 'shown' }] });
  for (const node of draft.nodes) for (const citation of node.evidence) citation.recordingId = rec.id;
  for (const item of draft.knowledge) item.recordingId = rec.id;
  await writePack(lib, draft, { recordings: [await fakeRecording(lib, rec.id)] });

  await assert.rejects(linkAgentFolder(lib, p.slug, join(root, 'missing'), {}, { now: NOW, home }), /./, 'a folder that does not exist is refused');
  await assert.rejects(linkAgentFolder(lib, p.slug, home, {}, { now: NOW, home }), /./, 'the home folder itself is refused');
  assert.deepEqual(await readAgentFolders(lib, p.slug), [], 'a refused folder is not linked');

  // Linked while the workflow is a draft: the approved knowledge is written, the draft is not.
  let links = await linkAgentFolder(lib, p.slug, repo, {}, { now: NOW, home });
  assert.equal(links.length, 1);
  assert.equal(links[0]?.error, null);
  assert.deepEqual(links[0]?.counts, { workflows: 0, knowledge: 1, memory: 0 });
  assert.ok(links[0]?.skipped.some((s) => s.what === draft.slug), 'the draft is reported as not written');
  const knowledge = join(repo, '.claude', 'skills', `${p.slug}-knowledge`);
  assert.match(await readFile(join(knowledge, 'references', 'KNOWLEDGE.md'), 'utf8'), /Maya Chen[^]*four gigs/, 'who said it, and the quote');
  assert.doesNotMatch(await readFile(join(knowledge, 'references', 'KNOWLEDGE.md'), 'utf8'), /nightly build/, 'a draft fact is not written');
  assert.ok(existsSync(join(repo, '.agents', 'skills', `${p.slug}-knowledge`, 'SKILL.md')));
  assert.ok(!existsSync(join(repo, '.claude', 'skills', draft.slug)));
  assert.ok(existsSync(join(projectDir(lib, p.slug), AGENT_FOLDERS_FILE)), 'the link is kept beside the project');
  assert.ok(!existsSync(join(repo, 'AGENTS.md')), 'AGENTS.md is only written when asked');

  // The workflow is approved: the next sync of linked projects brings it in.
  const approved = { ...draft, status: 'approved' as const, approvedAt: T0, version: draft.version + 1 };
  await writeWorkflowJson(lib, approved);
  await writePack(lib, approved, { recordings: [await fakeRecording(lib, rec.id)] });
  assert.equal(await syncLinkedProjects(lib, { now: NOW, home }), 1);
  links = await readAgentFolders(lib, p.slug);
  assert.deepEqual(links[0]?.counts, { workflows: 1, knowledge: 1, memory: 0 }, JSON.stringify(links[0]?.skipped));
  for (const rootDir of ['.claude', '.agents']) {
    const dir = join(repo, rootDir, 'skills', approved.slug);
    assert.ok(existsSync(join(dir, 'SKILL.md')), `${rootDir} got the workflow`);
    assert.ok(!existsSync(join(dir, 'frames')), 'screenshots stay out unless asked');
    assert.ok(!existsSync(join(dir, 'questions.jsonl')));
  }

  // One step receives two draft sources. Both agents should see exactly the approved one after sync.
  const step = { workflow: approved.slug, version: approved.version, node: 'n2' };
  await assert.rejects(saveIntake(lib, p.slug, 'another project', {type:'documents', notes:[
    {kind:'rule', source:'policy.md · L1', text:'This draft must not be saved.', step},
  ]}));
  const docs = await saveIntake(lib, p.slug, p.createdAt, {type:'documents', notes:[
    {kind:'rule', source:'policy.md · L1', text:'Draft document policy for logs.', step},
  ]});
  assert.deepEqual(docs, ['k3']);
  const runIds = await saveIntake(lib, p.slug, p.createdAt, {type:'run', run:{
    step, outcome:'success', lesson:'Compare the job ID before reading logs.', observation:'Private verification details.',
  }});
  assert.deepEqual(runIds, ['k4']);
  await updateProject(lib, p.slug, x => reviewFact(x, 'k4', {type:'approve'}));
  await syncAgentFolders(lib, p.slug, { now: NOW, home });
  for (const rootDir of ['.claude', '.agents']) {
    const refs = join(repo, rootDir, 'skills', p.slug + '-knowledge', 'references');
    const guide = await readFile(join(refs, 'GUIDE.md'), 'utf8');
    const kb = await readFile(join(refs, 'KNOWLEDGE.md'), 'utf8');
    assert.match(guide, /n2.*Logs.*Project facts: k4/);
    assert.match(kb, /Compare the job ID/);
    assert.doesNotMatch(guide + kb, /Private verification|Draft document|k3/);
  }

  // Asking for the memory files adds a marked block and keeps what was there.
  await writeFile(join(repo, 'AGENTS.md'), '# Team rules\n\nBe kind.\n');
  links = await linkAgentFolder(lib, p.slug, repo, { memory: true }, { now: NOW, home });
  assert.equal(links.length, 1, 'the same folder is updated, not linked twice');
  assert.equal(links[0]?.options.memory, true);
  const agentsMd = await readFile(join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agentsMd.startsWith('# Team rules\n\nBe kind.\n'));
  assert.match(agentsMd, /visuallearner:start project=build-reliability/);

  // A folder that went away is reported on its link; the others still sync.
  const gone = join(home, 'code', 'gone');
  await mkdir(gone, { recursive: true });
  await linkAgentFolder(lib, p.slug, gone, {}, { now: NOW, home });
  const { rm } = await import('node:fs/promises');
  await rm(gone, { recursive: true });
  links = await syncAgentFolders(lib, p.slug, { now: NOW, home });
  assert.ok(links.find((l) => l.path === gone)?.error, 'the missing folder carries the reason');
  assert.equal(links.find((l) => l.path === repo)?.error, null);

  // Unlinking removes what was written and nothing else.
  links = await unlinkAgentFolder(lib, p.slug, repo, { home });
  assert.deepEqual(links.map((l) => l.path), [gone]);
  assert.ok(!existsSync(join(repo, '.claude', 'skills', approved.slug)));
  assert.ok(!existsSync(knowledge));
  assert.equal(await readFile(join(repo, 'README.md'), 'utf8'), '# app\n');
  assert.doesNotMatch(await readFile(join(repo, 'AGENTS.md'), 'utf8'), /visuallearner:start/);
  assert.match(await readFile(join(repo, 'AGENTS.md'), 'utf8'), /Be kind\./);
  assert.deepEqual(await unlinkAgentFolder(lib, p.slug, gone, { home }), []);
});

test('odd options never spoil the links file; a folder that can’t be cleaned stays linked; deleting a project takes its copies out', async () => {
  const root = await tempDir('vl-agent-folders-2-');
  const lib = join(root, 'lib');
  const home = join(root, 'home');
  const repo = join(home, 'code', 'app');
  const other = join(home, 'code', 'other');
  await mkdir(repo, { recursive: true });
  await mkdir(other, { recursive: true });
  const p = await createProject(lib, 'Build reliability', '');
  await updateProject(lib, p.slug, (x) => ({ ...x, facts: [fact('k1', 'decision', 'Raise the memory limit to 4096 MB', 'approved')] }));

  // What a page could send instead of true / false is ignored, key by key.
  let links = await linkAgentFolder(lib, p.slug, repo, { claude: undefined, agents: 'no', memory: 1, screenshots: true, extra: true } as never, { now: NOW, home });
  assert.deepEqual(links[0]?.options, { claude: true, agents: true, memory: false, screenshots: true });
  assert.equal((await readAgentFolders(lib, p.slug)).length, 1, 'the file still reads');
  await linkAgentFolder(lib, p.slug, other, {}, { now: NOW, home });
  const skill = (dir: string) => join(dir, '.claude', 'skills', `${p.slug}-knowledge`, 'SKILL.md');
  assert.ok(existsSync(skill(repo)) && existsSync(skill(other)));

  // The folder turned into something unlink can't clean (here: a file in its place): the link stays, with the reason.
  const { rm } = await import('node:fs/promises');
  await rm(other, { recursive: true });
  await writeFile(other, 'not a folder any more');
  await assert.rejects(unlinkAgentFolder(lib, p.slug, other, { home }));
  links = await readAgentFolders(lib, p.slug);
  assert.equal(links.length, 2, 'what was written there is not forgotten');
  assert.ok(links.find((l) => l.path === other)?.error);

  // Before a project is deleted its copies are taken out where that is possible.
  await unlinkAllAgentFolders(lib, p.slug, { home });
  assert.ok(!existsSync(skill(repo)));
  assert.deepEqual((await readAgentFolders(lib, p.slug)).map((l) => l.path), [other]);
});
