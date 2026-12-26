// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Ask on a project: the question, the answer and its sources are kept in asks.jsonl; what the project didn't cover
// and the owner then supplied becomes an approved fact under their name.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { asksFile, foldAsks, readAsks, resolveAsk, runAsk } from '../src/core/asks.ts';
import { renderProjectKnowledgeMd } from '../src/core/export/project.ts';
import { addOwnerFact, OWNER_SOURCE_TITLE } from '../src/core/knowledge.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { createProject, deleteProject, readProject, updateProject } from '../src/core/projects.ts';
import type { Fact } from '../src/core/schemas.ts';
import { linkAgentFolder, syncAgentFolders } from '../src/core/agent-folders.ts';
import { writePack } from '../src/core/export/pack.ts';
import { blankSession, writeSession } from '../src/core/library.ts';
import { join } from 'node:path';
import { fakeRecording, triageWorkflow, tempDir } from './export-fixture.test.ts';

const T0 = '2026-11-01T10:00:00.000Z';
const NOW = new Date('2026-11-20T10:00:00.000Z');

const fact = (id: string, text: string): Fact => ({
  id,
  kind: 'decision',
  text,
  question: null,
  owner: null,
  due: null,
  status: 'approved',
  version: 1,
  history: [],
  sources: [{ learning: null, recordingId: 'r1', recordingTitle: 'Weekly sync', recordedAt: T0, t: 75, speaker: 'Maya Chen', quote: 'let us raise it to four gigs' }],
  flags: [],
  createdAt: T0,
  updatedAt: T0,
  approvedAt: T0,
});

test('an ask is answered from the project, kept with its sources, and a gap the owner fills becomes approved knowledge', async () => {
  const lib = await tempDir('vl-asks-');
  const p = await createProject(lib, 'Build reliability', 'Keeping CI green.');
  await writeSession(join(lib, 'recordings', 'r1'), blankSession('r1', 'Weekly sync', { project: p.slug }));
  await updateProject(lib, p.slug, (x) => ({ ...x, facts: [fact('k1', 'Raise the memory limit to 4096 MB')] }));

  const engine = new FakeProvider((req) => {
    assert.equal(req.schemaName, 'ask_answer');
    const id = /\[?(F\d+)\]?/.exec(req.prompt)?.[1] ?? 'F1';
    return { answer: `The limit is 4096 MB [${id}]. Nobody said who approves going higher.`, confidence: 1.4, citations: [id, 'Z9'], assumptions: [{ text: 'Higher limits need an approval.', confidence: 0.3 }], missing: 'Who approves a limit above 4096 MB?' };
  });
  const { entry } = await runAsk(engine, lib, p.slug, '  What is the memory limit?  ', { by: ' Maya Chen ', now: NOW });
  assert.equal(engine.calls.length, 1);
  assert.match(engine.calls[0]?.prompt ?? '', /Raise the memory limit to 4096 MB/, 'the project’s fact is offered as a source');
  assert.match(engine.calls[0]?.prompt ?? '', /Maya Chen/, 'with who said it');
  assert.equal(entry.question, 'What is the memory limit?');
  assert.equal(entry.by, 'Maya Chen');
  assert.equal(entry.confidence, 1, 'kept between 0 and 1');
  assert.deepEqual(entry.citations.map((c) => c.ref.factId), ['k1'], 'a citation that names no source is dropped');
  assert.equal(entry.missing, 'Who approves a limit above 4096 MB?');

  // On file, and read back newest first.
  const again = await runAsk(engine, lib, p.slug, 'And the timeout?', { now: new Date(NOW.getTime() + 60_000) });
  const asks = await readAsks(lib, p.slug);
  assert.deepEqual(asks.map((a) => a.id), [again.entry.id, entry.id]);
  assert.equal(asks[1]?.resolvedFact, null);
  assert.match(await readFile(asksFile(lib, p.slug), 'utf8'), /"type":"asked"/);

  // The owner knows: an approved Q&A fact with their name as its source, and the ask points to it.
  await assert.rejects(resolveAsk(lib, p.slug, 'nope', 'x', 'Maya Chen'), /no longer on file/);
  await assert.rejects(resolveAsk(lib, p.slug, entry.id, '   ', 'Maya Chen'), /Type what you know/);
  const save = () => resolveAsk(lib, p.slug, entry.id, ' The platform lead approves it. ', 'Maya Chen', NOW);
  const [{ factId }, duplicate] = await Promise.all([save(), save()]);
  assert.equal(duplicate.factId, factId, 'two windows answering the same question create one fact');
  const project = await readProject(lib, p.slug);
  const added = project.facts.find((f) => f.id === factId);
  assert.equal(added?.status, 'approved');
  assert.equal(added?.kind, 'qa');
  assert.equal(added?.question, 'Who approves a limit above 4096 MB?');
  assert.equal(added?.text, 'The platform lead approves it.');
  assert.deepEqual(added?.sources, [{ learning: null, recordingId: '', recordingTitle: OWNER_SOURCE_TITLE, recordedAt: NOW.toISOString(), t: null, speaker: 'Maya Chen', quote: null }]);
  assert.match(renderProjectKnowledgeMd(project), /Q: Who approves a limit above 4096 MB\? — A: The platform lead approves it\.[^]*Maya Chen, “Answered in Lrny”/);
  assert.equal((await readAsks(lib, p.slug)).find((a) => a.id === entry.id)?.resolvedFact, factId);
  assert.deepEqual(await resolveAsk(lib, p.slug, entry.id, 'Something else', 'Alex'), { factId }, 'answering twice adds nothing');
  assert.equal((await readProject(lib, p.slug)).facts.length, 2);
});

test('a late answer cannot enter a replacement project with the same slug', async () => {
  const lib = await tempDir('vl-asks-replaced-');
  const p = await createProject(lib, 'CI reviews', '', new Date(T0));
  await updateProject(lib, p.slug, x => ({ ...x, facts: [fact('k1', 'Keep the earlier limit')] }));
  const engine = new FakeProvider(async () => {
    await deleteProject(lib, p.slug);
    const replacement = await createProject(lib, p.title, '', NOW);
    assert.equal(replacement.slug, p.slug);
    return { answer: 'Earlier guidance [F1].', citations: ['F1'], assumptions: [], confidence: 1, missing: null };
  });
  await assert.rejects(runAsk(engine, lib, p.slug, 'Which limit?'), /project changed while answering/);
  assert.deepEqual(await readAsks(lib, p.slug), []);
});

test('an empty project is not sent anywhere; fact ids never collide; malformed log lines are skipped', async () => {
  const lib = await tempDir('vl-asks-empty-');
  const p = await createProject(lib, 'Empty', '');
  const engine = new FakeProvider(() => {
    throw new Error('nothing may be sent');
  });
  const { entry } = await runAsk(engine, lib, p.slug, 'Anything?', { now: NOW });
  assert.equal(engine.calls.length, 0);
  assert.equal(entry.engine, 'none');
  assert.equal(entry.missing, 'Anything?');
  await assert.rejects(runAsk(engine, lib, p.slug, '   '), /Type a question/);

  const base = { ...(await readProject(lib, p.slug)), facts: [fact('k2', 'Only fact')] };
  assert.equal(addOwnerFact(base, { question: 'Q?', answer: 'A.', by: null }, NOW).factId, 'k3', 'k2 is taken, so not k2');
  assert.equal(addOwnerFact(base, { question: 'Q?', answer: 'A.', by: null }, NOW).project.facts.at(-1)?.sources[0]?.speaker, null);
  assert.deepEqual(foldAsks(['garbage', { type: 'resolved', id: 'ghost', at: T0, factId: 'k1', by: null }, { type: 'asked' }]), []);
});

test('Ask drops moved evidence, unreviewed notes from elsewhere and mixed-project workflows before calling a provider', async () => {
  const lib = await tempDir('vl-ask-scope-');
  const p = await createProject(lib, 'Build review');
  const file = async (id: string, project: string | null) =>
    writeSession(join(lib, 'recordings', id), blankSession(id, id, { project }));
  await file('rec1', p.slug);
  await file('r1', p.slug);
  const w = triageWorkflow();
  w.sources.push({ ...w.sources[0]!, recordingId: 'r1', title: 'Separate discussion' });
  await writePack(lib, w, { recordings: [await fakeRecording(lib), await fakeRecording(lib, 'r1')] });
  const approved = fact('k1', 'Retain this reviewed decision.');
  approved.flags.push({ kind: 'changed', note: 'Outside flag detail', at: T0, recordingId: 'r1', factId: null });
  await updateProject(lib, p.slug, x => ({ ...x, facts: [approved, { ...fact('k2', 'Unreviewed claim'), status: 'draft', approvedAt: null }] }));
  const engine = new FakeProvider(() => ({ answer: 'Check the decision.', confidence: 0.9, citations: ['F1'], assumptions: [], missing: null }));
  const ask = async () => {
    await runAsk(engine, lib, p.slug, 'How do we investigate the build?', { now: NOW });
    return engine.calls.at(-1)!.prompt;
  };
  const before = await ask();
  for (const token of ['Maya Chen', 'Outside flag detail', 'Unreviewed claim', 'Triage a failed build']) assert.ok(before.includes(token), token);
  await file('r1', null);
  const after = await ask();
  assert.match(after, /Retain this reviewed decision/);
  assert.doesNotMatch(after, /Maya Chen|Outside flag detail|Unreviewed claim|Triage a failed build|Separate discussion/);
});

test('An unanswered project question becomes the first knowledge skill in both workspaces only after the owner answers', async () => {
  const root = await tempDir('vl-ask-agents-');
  const home = join(root, 'home');
  const repo = join(home, 'src', 'demo');
  const lib = join(root, 'lib');
  await mkdir(repo, { recursive: true });
  const p = await createProject(lib, 'Build team');
  await writeSession(join(lib, 'recordings', 'rec1'), blankSession('rec1', 'Demo', { project: p.slug }));
  const w = triageWorkflow({ status: 'approved', approvedAt: T0 });
  await writePack(lib, w, { recordings: [await fakeRecording(lib)] });
  await linkAgentFolder(lib, p.slug, repo, {}, { home });
  const gap = 'Who approves quarantine?';
  const engine = new FakeProvider(() => ({ answer: 'The bot decides.', confidence: 1, citations: ['F999'], assumptions: [], missing: null }));
  const { entry } = await runAsk(engine, lib, p.slug, gap, { now: NOW });
  assert.equal(entry.missing, gap);
  const roots = ['.claude', '.agents'].map(name => join(repo, name, 'skills'));
  const readKnowledge = (dir: string) => readFile(join(dir, p.slug + '-knowledge', 'references', 'KNOWLEDGE.md'), 'utf8');
  await syncAgentFolders(lib, p.slug, { home });
  for (const dir of roots) await assert.rejects(readKnowledge(dir), { code: 'ENOENT' });
  const rule = 'The suite owner approves quarantine.';
  const { factId } = await resolveAsk(lib, p.slug, entry.id, rule, 'Reviewer', NOW);
  await syncAgentFolders(lib, p.slug, { home });
  for (const dir of roots) {
    const facts = await readKnowledge(dir);
    for (const part of [gap, rule, factId]) assert.ok(facts.includes(part), part);
    assert.doesNotMatch(facts, /The bot decides/);
    assert.ok((await readFile(join(dir, w.slug, 'SKILL.md'), 'utf8')).includes(p.slug + '-knowledge/SKILL.md'));
  }
  const followUp = new FakeProvider(req => {
    assert.ok(req.prompt.includes(rule));
    return { answer: rule, confidence: 1, citations: ['F1'], assumptions: [], missing: null };
  });
  const next = await runAsk(followUp, lib, p.slug, gap, { now: NOW });
  assert.equal(next.entry.citations[0]?.ref.factId, factId);
});
