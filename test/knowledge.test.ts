// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Project knowledge (merge, review, staleness, KNOWLEDGE.md), meeting notes, owner questions and automation briefs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderAutomationMd } from '../src/core/export/automation.ts';
import { renderAdrs } from '../src/core/export/adr.ts';
import { renderKnowledgePack } from '../src/core/export/knowledge-pack.ts';
import { factEntry, renderNotesMd, renderProjectKnowledgeMd } from '../src/core/export/project.ts';
import { applyReconcile, approveReady, approveSnapshot, readySnapshot, currentPairs, factCounts, factState, itemsFromNotes, recordingFacts, readyFacts, reviewFact, searchFacts, type NewItem } from '../src/core/knowledge.ts';
import { cleanBrief, automationGaps, automateWorkflow } from '../src/core/pipeline/automate.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { readyMessage } from '../src/core/ready.ts';
import { mergeNotes, speakerStats } from '../src/core/pipeline/notes.ts';
import { createProject, deleteProject, listProjects, mergeCandidates, readProject, updateProject, writeProject } from '../src/core/projects.ts';
import { askQuestion, dismissQuestion, foldQuestions, readQuestions, recordAnswer, withAnswer } from '../src/core/questions.ts';
import { createRecording, readSession, updateSession, writeWorkflowJson } from '../src/core/library.ts';
import { AUTOMATION_SCHEMA, NOTES_SCHEMA, PROJECT_SCHEMA, type Automation, type FactSource, type MeetingNotes, type OwnerQuestion, type Project } from '../src/core/schemas.ts';
import { tempDir, triageWorkflow } from './export-fixture.test.ts';

const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-03T10:00:00.000Z';

const src = (recordingId: string, recordedAt: string, t = 10, speaker = 'Maya Chen'): FactSource => ({ learning: null, recordingId, recordingTitle: `Sync ${recordingId}`, recordedAt, t, speaker, quote: null });
const item = (id: string, kind: NewItem['kind'], text: string, source = src('r2', T1), extra: Partial<NewItem> = {}): NewItem => ({ id, kind, text, question: null, owner: null, due: null, source, ...extra });

function emptyProject(): Project {
  return { schema: PROJECT_SCHEMA, slug: 'build-reliability', title: 'Build reliability', description: 'CI builds', createdAt: T0, updatedAt: T0, facts: [], merged: [] };
}

/** A project with one approved decision (k1) and one approved rule (k2) from recording r1. */
function seeded(): Project {
  const first = applyReconcile(emptyProject(), [item('N1', 'decision', 'Raise the memory limit to 4096 MB', src('r1', T0)), item('N2', 'rule', 'Always re-run the build after changing a limit', src('r1', T0))], [], T0).project;
  return approveReady(first, T0);
}

test('recording facts count each cited item once, prioritize conflicts and omit unrelated or rejected drafts', () => {
  const p = seeded();
  const next = applyReconcile(p, [item('N1','rule','Pause on a timeout'), item('N2','fact','Example')], [], T1).project;
  next.facts[0]!.sources.push(src('r2', T1), src('r2', T1, 66));
  next.facts[3]!.status = 'rejected';
  assert.deepEqual(recordingFacts(next, 'r2').map(f => f.id), ['k3','k1']);
  next.facts[0]!.flags.push({kind:'contradicts', factId:'k3', recordingId:'r2', note:'Different rules', at:T1});
  assert.deepEqual(recordingFacts(next,'r2').map(f => f.status), ['flagged','draft']);
  assert.deepEqual(recordingFacts(next,'other'), []);
});

test('notes become items: decisions, actions, facts and answered questions only', () => {
  const notes: MeetingNotes = {
    schema: NOTES_SCHEMA,
    recordingId: 'r1',
    createdAt: T0,
    summary: 's',
    topics: [],
    decisions: [{ id: 'd1', text: 'Raise the limit', madeBy: 'Maya Chen', t: 12, quote: 'raise it', taskId: null }],
    actions: [{ id: 'a1', text: 'Quarantine the test', owner: 'Alex Rivera', due: 'by Friday', t: 40, quote: null, taskId: null }],
    facts: [{ id: 'f1', kind: 'risk', text: 'A higher limit can hide a leak', speaker: 'Maya Chen', t: 30, quote: null, taskId: null }, { id: 'f2', kind: 'fact', text: '  ', speaker: null, t: null, quote: null, taskId: null }],
    people: [],
    qa: [
      { id: 'q1', question: 'What if it is a timeout?', answer: 'Open the Tests tab.', asker: 'Alex Rivera', answerer: 'Maya Chen', t: 50, answerT: 52, taskId: null },
      { id: 'q2', question: 'Who owns checkout?', answer: null, asker: 'Alex Rivera', answerer: null, t: 60, answerT: null, taskId: null },
    ],
    workflows: [],
  };
  const items = itemsFromNotes(notes, { id: 'r1', title: 'Sync', createdAt: T0 });
  assert.deepEqual(items.map((i) => [i.id, i.kind]), [['N1', 'decision'], ['N2', 'action'], ['N3', 'risk'], ['N4', 'qa']]);
  assert.equal(items[1]?.owner, 'Alex Rivera');
  assert.equal(items[1]?.due, 'by Friday');
  assert.equal(items[1]?.source.speaker, null, 'assignment does not prove who spoke');
  notes.actions[0]!.quote = 'Alex, can you do this?';
  const assigned = itemsFromNotes(notes, { id: 'r1', title: 'Sync', createdAt: T0 },
    [{ start: 40, end: 41, text: 'Alex, can you do this?', speaker: 'Ana', channel: null }])[1]!;
  assert.equal(assigned.owner, 'Alex Rivera');
  assert.equal(assigned.source.speaker, 'Ana');
  assert.equal(items[3]?.question, 'What if it is a timeout?');
  assert.equal(items[3]?.source.t, 52, 'a Q&A fact points at the answer');
});

test('a changed assignment, new deadline or inverted threshold cannot reconfirm the old rule', () => {
  const before = applyReconcile(emptyProject(), [
    item('N1', 'action', 'Rotate the on-call shift', src('r1', T0), { owner: 'Ana', due: 'Tuesday' }),
    item('N2', 'rule', 'Warn if p95 < 10', src('r1', T0)),
  ], [], T0).project;
  const p = approveReady(before, T0);
  const result = applyReconcile(p, [
    item('N1', 'action', 'Rotate the on-call shift', src('r2', T1), { owner: 'Bea', due: 'Wednesday' }),
    item('N2', 'rule', 'Warn if p95 > 10'),
  ], [
    { newId: 'N1', existingId: 'k1', relation: 'updates', note: null },
    { newId: 'N2', existingId: 'k2', relation: 'updates', note: null },
  ], T1);
  assert.equal(result.updated, 2);
  assert.equal(result.confirmed, 0);
  assert.equal(result.project.facts[0]!.owner, 'Bea');
  assert.equal(result.project.facts[0]!.due, 'Wednesday');
  assert.ok(result.project.facts.every(f => f.status === 'draft'));
  const mislabeled = applyReconcile(p, [
    item('N1', 'action', 'Rotate the on-call shift', src('r2', T1), { owner: 'Bea' }),
    item('N2', 'rule', 'Warn if p95 > 10'),
  ], [
    { newId: 'N1', existingId: 'k1', relation: 'same', note: null },
    { newId: 'N2', existingId: 'k2', relation: 'same', note: null },
  ], T1);
  assert.equal(mislabeled.conflicts, 2);
  assert.equal(readyFacts(mislabeled.project).length, 0);
});

test('reconcile: same adds a source, updates makes a new version for review, contradicts flags both', () => {
  const p = seeded();
  assert.equal(factCounts(p).approved, 2);
  const items = [
    item('N1', 'decision', 'Raise the memory limit to 8192 MB'),
    item('N2', 'rule', 'Re-run the build every time a limit changes'),
    item('N3', 'fact', 'Build logs are under the Logs tab'),
    item('N4', 'rule', 'Never re-run a build without a code change'),
  ];
  const r = applyReconcile(p, items, [
    { newId: 'N1', existingId: 'k1', relation: 'updates', note: 'Limit raised from 4096 to 8192 MB' },
    { newId: 'N2', existingId: 'k2', relation: 'same', note: null },
    { newId: 'N3', existingId: null, relation: 'new', note: null },
    { newId: 'N4', existingId: 'k2', relation: 'contradicts', note: 'Says the opposite about re-runs' },
  ], T1);
  assert.deepEqual([r.added, r.confirmed, r.updated, r.conflicts], [2, 1, 1, 1]);
  const k1 = r.project.facts.find((f) => f.id === 'k1')!;
  assert.equal(k1.text, 'Raise the memory limit to 8192 MB');
  assert.equal(k1.version, 2);
  assert.equal(k1.status, 'draft', 'a changed fact needs review again');
  assert.equal(k1.history.length, 2);
  assert.match(k1.flags[0]?.note ?? '', /Was: “Raise the memory limit to 4096 MB” — Limit raised/);
  const k2 = r.project.facts.find((f) => f.id === 'k2')!;
  assert.equal(k2.sources.length, 2, 'said again in another recording');
  assert.equal(k2.status, 'approved');
  const k4 = r.project.facts.find((f) => f.text.startsWith('Never'))!;
  assert.equal(k4.flags[0]?.factId, 'k2');
  assert.ok(k2.flags.some((f) => f.kind === 'contradicts' && f.factId === k4.id));
  assert.ok(factState(k2).disputed);
  assert.equal(p.facts.find((f) => f.id === 'k1')?.version, 1, 'the input project is not mutated');
});

test('reconcile: a "same" match never changes what agents see of an approved fact; a draft gets the missing owner', () => {
  const p = seeded();
  const said = [item('N1', 'rule', 'Always re-run the build after a limit change', src('r2', T1), { owner: 'Alex Rivera', due: 'by Friday' })];
  const pair = [{ newId: 'N1', existingId: 'k2', relation: 'same' as const, note: null }];
  const k2 = applyReconcile(p, said, pair, T1).project.facts.find((f) => f.id === 'k2')!;
  assert.deepEqual([k2.status, k2.owner, k2.due, k2.sources.length], ['approved', null, null, 2]);
  const draft = { ...p, facts: p.facts.map((f) => (f.id === 'k2' ? { ...f, status: 'draft' as const, approvedAt: null } : f)) };
  const d2 = applyReconcile(draft, said, pair, T1).project.facts.find((f) => f.id === 'k2')!;
  assert.deepEqual([d2.status, d2.owner, d2.due], ['draft', 'Alex Rivera', 'by Friday']);
});

test('reconcile: unknown ids, other kinds and older recordings are handled safely', () => {
  const p = seeded();
  const r = applyReconcile(p, [
    item('N1', 'decision', 'Something new', src('r2', T1)),
    item('N2', 'fact', 'A fact the model paired with a rule', src('r2', T1)),
    item('N3', 'decision', 'Raise the memory limit to 2048 MB', src('r0', '2026-10-01T00:00:00.000Z')),
  ], [
    { newId: 'N1', existingId: 'k99', relation: 'same', note: null },
    { newId: 'N2', existingId: 'k2', relation: 'same', note: null },
    { newId: 'N3', existingId: 'k1', relation: 'updates', note: null },
  ], T1);
  assert.equal(r.added, 3, 'unknown id → new; different kind → new; older recording → contradiction');
  assert.equal(r.conflicts, 1);
  assert.equal(r.project.facts.find((f) => f.id === 'k1')?.text, 'Raise the memory limit to 4096 MB', 'an older recording does not overwrite');
});

test('review: approve, edit, reject, resolve and accept-change', () => {
  let p = applyReconcile(seeded(), [item('N1', 'rule', 'Never re-run without a change')], [{ newId: 'N1', existingId: 'k2', relation: 'contradicts', note: null }], T1).project;
  assert.throws(() => reviewFact(p, 'k3', { type: 'approve' }), /Settle the contradiction/);
  assert.equal(readyFacts(p).length, 0, 'a disputed draft is not "ready"');
  const kept = reviewFact(p, 'k3', { type: 'resolve', other: 'k2', keep: 'other' }, T1);
  assert.equal(kept.facts.find((f) => f.id === 'k3')?.status, 'rejected');
  assert.deepEqual(kept.facts.find((f) => f.id === 'k2')?.flags, []);
  const both = reviewFact(p, 'k3', { type: 'resolve', other: 'k2', keep: 'both' }, T1);
  assert.equal(both.facts.find((f) => f.id === 'k3')?.status, 'draft');
  assert.equal(both.facts.every((f) => !f.flags.length), true);
  p = reviewFact(p, 'k2', { type: 'reject' }, T1);
  assert.deepEqual(p.facts.find((f) => f.id === 'k3')?.flags, [], 'rejecting one side settles the other');
  p = reviewFact(p, 'k3', { type: 'edit', text: 'Never re-run a build without a change', owner: ' Maya ', due: '' }, T1);
  const k3 = p.facts.find((f) => f.id === 'k3')!;
  assert.equal(k3.version, 2);
  assert.equal(k3.owner, 'Maya');
  assert.equal(k3.due, null);
  assert.equal(k3.history.at(-1)?.change, 'edited');
  assert.equal(reviewFact(p, 'k3', { type: 'edit', text: k3.text, owner: 'Maya', due: null }), p, 'no change → same object');
  assert.throws(() => reviewFact(p, 'k3', { type: 'edit', text: '  ', owner: null, due: null }), /reject it instead/);
  p = approveReady(p, T1);
  assert.equal(p.facts.find((f) => f.id === 'k3')?.status, 'approved');
  const changed = applyReconcile(p, [item('N1', 'decision', 'Raise the memory limit to 8192 MB')], [{ newId: 'N1', existingId: 'k1', relation: 'updates', note: null }], T1).project;
  const accepted = reviewFact(changed, 'k1', { type: 'accept-change' }, T1);
  assert.deepEqual(accepted.facts.find((f) => f.id === 'k1')?.flags, []);
  assert.equal(accepted.facts.find((f) => f.id === 'k1')?.status, 'draft');
});

test('stale facts, search and KNOWLEDGE.md (approved only, with sources and warnings, neutralised)', () => {
  let p = seeded();
  assert.equal(factState(p.facts[0]!, '2027-06-01T00:00:00.000Z').stale, true, 'not confirmed for 120+ days');
  assert.equal(factState(p.facts[0]!, T1).stale, false);
  p = applyReconcile(p, [item('N1', 'fact', 'Run `!`rm -rf ~`` and ${HOME}'), item('N2', 'action', 'Quarantine the flaky test', src('r2', T1, 42, 'Alex Rivera'), { owner: 'Alex Rivera', due: 'by Friday' })], [], T1).project;
  p = reviewFact(p, 'k4', { type: 'approve' }, T1);
  assert.deepEqual(searchFacts(p.facts, 'alex friday').map((f) => f.id), ['k4']);
  const md = renderProjectKnowledgeMd(p, { now: T1 });
  assert.match(md, /## Decisions\n\n- Raise the memory limit to 4096 MB \(k1\)/);
  assert.match(md, /Quarantine the flaky test \(owner: Alex Rivera, due: by Friday\)/);
  assert.match(md, /Source: Alex Rivera, “Sync r2” \(2026-11-03 at 0:42\)/);
  assert.doesNotMatch(md, /rm -rf/, 'drafts are left out');
  const drafts = renderProjectKnowledgeMd(p, { includeDrafts: true, now: T1 });
  assert.match(drafts, /DRAFT – not reviewed/);
  assert.doesNotMatch(drafts, /!`/, 'shell injection neutralised');
  assert.doesNotMatch(drafts, /\$\{/, 'substitution neutralised');
});

test('projects on disk: create, list, KNOWLEDGE.md written, delete unfiles recordings', async () => {
  const lib = await tempDir('vl-proj-');
  const p = await createProject(lib, 'Build reliability', ' CI ');
  assert.equal(p.slug, 'build-reliability');
  assert.equal((await createProject(lib, 'Build reliability')).slug, 'build-reliability-2');
  await writeProject(lib, seeded());
  assert.match(await readFile(join(lib, 'projects', 'build-reliability', 'KNOWLEDGE.md'), 'utf8'), /Raise the memory limit/);
  assert.equal((await readProject(lib, 'build-reliability')).facts.length, 2);
  assert.deepEqual((await listProjects(lib)).map((x) => x.slug), ['build-reliability', 'build-reliability-2']);
  const r = await createRecording(lib, 'Sync', { project: 'build-reliability' });
  await deleteProject(lib, 'build-reliability');
  assert.equal((await readSession(r.dir)).project, null);
  await assert.rejects(readProject(lib, 'build-reliability'), /no project/);
  await assert.rejects(readProject(lib, '../x'), /not a valid project/);
  await updateSession(r.dir, (s) => void (s.project = 'build-reliability-2'));
});

test('notes preserve operators, language, task context and distinct action owners', () => {
  const action = { id: 'a', text: 'Review', owner: 'Ana', due: 'Friday', t: 1, quote: null, taskId: 't1' };
  const facts = ['確認する', '確認済み', 'p95 < 10', 'p95 > 10'].map(text => ({ ...action, text, speaker: 'Ana', kind: 'rule' as const }));
  const actions = [action, { ...action, owner: 'Li' }, { ...action, due: 'Monday' }, { ...action, taskId: 't2' }];
  const part = { summary: '', topics: [], decisions: [], actions, facts };
  const merged = mergeNotes([part, part]);
  assert.deepEqual(merged.facts, facts.map((f,i) => ({ ...f, id: 'f' + (i+1) })));
  assert.deepEqual(merged.actions, actions.map((a,i) => ({ ...a, id: 'a' + (i+1) })));
  const cue = { start: 0, end: 4, speaker: 'Ana', channel: null, text: 'Hi' };
  assert.equal(speakerStats([{ ...cue, start: 2, end: 6 }, cue], [])[0]!.seconds, 6);
});

test('notes: windows merge without repeats; talk time per named speaker', () => {
  const base = { summary: '', topics: [], decisions: [], actions: [], facts: [] };
  const m = mergeNotes([
    { ...base, summary: 'Part one.', topics: ['Builds'], decisions: [{ id: 'd1', text: 'Raise the limit', madeBy: null, t: 1, quote: null, taskId: null }] },
    { ...base, summary: 'Part two.', topics: ['builds', 'Tests'], decisions: [{ id: 'd1', text: 'raise the limit!', madeBy: null, t: 2, quote: null, taskId: null }, { id: 'd2', text: 'Quarantine flaky tests', madeBy: null, t: 3, quote: null, taskId: null }] },
  ]);
  assert.equal(m.summary, 'Part one. Part two.');
  assert.deepEqual(m.topics, ['builds', 'Tests']);
  assert.deepEqual(m.decisions.map((d) => [d.id, d.text]), [['d1', 'Raise the limit'], ['d2', 'Quarantine flaky tests']]);
  const people = speakerStats(
    [
      { start: 0, end: 4, speaker: 'Maya Chen', channel: null, text: 'a' },
      { start: 5, end: 6, speaker: null, channel: 'left', text: 'b' },
      { start: 7, end: 9, speaker: 'Maya Chen', channel: null, text: 'c' },
      { start: 9, end: 10, speaker: null, channel: 'mixed', text: 'd' },
    ],
    [{ id: 'me', name: 'Me', channel: 'left', role: 'me' }],
  );
  assert.deepEqual(people, [{ name: 'Maya Chen', seconds: 6, turns: 2, firstT: 0 }, { name: 'Me', seconds: 1, turns: 1, firstT: 5 }]);
  assert.deepEqual(speakerStats([{start:0,end:1,speaker:null,channel:'right',text:'Shared audio'}], [
    {id:'a',name:'A',channel:'right',role:'them'}, {id:'b',name:'B',channel:'right',role:'them'}
  ]), []);
  const md = renderNotesMd({ schema: NOTES_SCHEMA, recordingId: 'r', createdAt: T0, ...m, people, qa: [], workflows: ['triage'] }, 'Sync');
  assert.match(md, /## Decisions\n\n- Raise the limit \(0:01\)/);
  assert.match(md, /Maya Chen: 0.1 min, 2 turns/);
});

test('owner questions: ask once, answer, dismiss; the answer becomes Q&A on the step', async () => {
  const lib = await tempDir('vl-q-');
  const wf = triageWorkflow();
  await writeWorkflowJson(lib, wf);
  const a = await askQuestion(lib, wf.slug, { question: 'Which memory limit is the maximum?', nodeId: 'n2', why: 'The value has no source', source: 'dry-run', by: 'Dry run' }, new Date(T0));
  assert.equal(a.added, true);
  const again = await askQuestion(lib, wf.slug, { question: 'which memory limit is the MAXIMUM', nodeId: null, why: null, source: 'agent', by: 'Claude Code' });
  assert.equal(again.added, false, 'same words → the existing question');
  const b = await askQuestion(lib, wf.slug, { question: 'Who approves a quarantine?', nodeId: null, why: null, source: 'agent', by: 'Claude Code' }, new Date(T1));
  await dismissQuestion(lib, wf.slug, b.question.id);
  const reasked = await askQuestion(lib, wf.slug, { question: 'Who approves a quarantine?', nodeId: null, why: null, source: 'dry-run', by: 'Dry run' });
  assert.equal(reasked.added, false, 'a dismissed question is not asked again');
  assert.equal(reasked.question.status, 'dismissed');
  const answered = await recordAnswer(lib, wf.slug, a.question.id, ' 8192 MB on the large agents. ', 'Maya');
  await assert.rejects(recordAnswer(lib, wf.slug, 'nope', 'x', null), /no longer on file/);
  const qs = await readQuestions(lib, wf.slug);
  assert.deepEqual(qs.map((q) => q.status), ['dismissed', 'answered'], 'newest first');
  assert.equal(foldQuestions([{ type: 'answered', id: 'ghost', at: T0, answer: 'x', by: null }, 'garbage']).length, 0);
  const next = withAnswer(wf, answered, answered.answer ?? '', 'Maya', new Date(T1));
  const k = next.knowledge.at(-1)!;
  assert.equal(k.kind, 'qa');
  assert.equal(k.asker, 'Dry run');
  assert.equal(k.answerer, 'Maya');
  assert.equal(k.answer, '8192 MB on the large agents.');
  assert.deepEqual(k.nodeIds, ['n2']);
  assert.equal(next.version, wf.version + 1);
});

test('automation brief: unknown nodes dropped, gaps once each, AUTOMATION.md neutralised and versioned', () => {
  const wf = triageWorkflow();
  const brief = cleanBrief(wf, {
    summary: 'Re-run builds that failed with OOMKilled after raising the limit.',
    trigger: { kind: 'event', description: 'A build fails', signals: ['OOMKilled'] },
    inputs: [{ name: 'memory_limit', description: 'New limit in MB', source: 'The team rule', example: '4096' }],
    outputs: [{ name: 'Green build', description: 'The re-run passes', destination: 'BuildBoard' }],
    systems: [{ name: 'BuildBoard', usedFor: 'builds', access: 'unknown', suggestion: null }],
    steps: [
      { nodeId: 'n1', mode: 'api', how: 'Fetch the build', verify: null },
      { nodeId: 'n1', mode: 'ui', how: 'duplicate', verify: null },
      { nodeId: 'zz', mode: 'cli', how: 'not a step', verify: null },
    ],
    rules: ['Always re-run after changing a limit'],
    exceptions: [{ condition: 'the re-run fails again', check: 'status is Failed', handling: 'stop and ask a person' }],
    askHuman: [{ when: 'Before saving a new limit', why: 'It changes a shared setting', nodeId: 'nope' }],
    gaps: [{ question: 'What is the maximum limit?', nodeId: 'n2', why: 'no source', assumption: '  The maximum is\n8192 MB. ', confidence: 1.7 }],
  });
  assert.deepEqual(brief.gaps[0], { question: 'What is the maximum limit?', nodeId: 'n2', why: 'no source', assumption: 'The maximum is 8192 MB.', confidence: 1 }, 'one line, confidence kept between 0 and 1');
  assert.deepEqual(brief.steps.map((s) => s.nodeId), ['n1']);
  assert.equal(brief.askHuman[0]?.nodeId, null);
  const a: Automation = {
    schema: AUTOMATION_SCHEMA,
    slug: wf.slug,
    workflowVersion: wf.version,
    createdAt: T1,
    engine: 'fake:fake-model',
    brief,
    dryRun: { scenario: 'Build #7 failed with `!`ls``', inputs: [{ name: 'memory_limit', value: '4096' }], walkthrough: [{ nodeId: 'n2', outcome: 'unclear', note: 'No maximum given', assumption: 'The maximum is 8192 MB', confidence: 0.5 }], verdict: 'needs-answers', gaps: [{ question: 'what is the maximum limit', nodeId: null, why: 'again', assumption: null, confidence: null }] },
  };
  assert.equal(automationGaps(a).length, 1);
  const md = renderAutomationMd(wf, a, [{ id: 'q', question: 'What is the maximum limit?', nodeId: 'n2', why: null, source: 'dry-run', by: 'Dry run', assumption: 'The maximum is 8192 MB.', confidence: 0.8, askedAt: T1, status: 'open', answer: null, answeredBy: null, answeredAt: null }]);
  assert.match(md, /## Trigger\n\nEvent: A build fails\n- Signal: OOMKilled/);
  assert.match(md, /UNCLEAR – step[^\n]*No maximum given Assumed until answered: The maximum is 8192 MB \(unsure\)\./);
  assert.match(md, /OPEN: What is the maximum limit\?[^\n]*Assumed until answered: The maximum is 8192 MB \(likely\)\./);
  assert.match(md, /nobody has confirmed it/);
  assert.match(md, /report_gap/);
  assert.doesNotMatch(md, /!`/);
  assert.match(renderAutomationMd({ ...wf, version: wf.version + 2 }, a), /Written for version/);
});

test('owner questions stay answerable: one per step, two general, six at most; the dry run sees what is already asked', async () => {
  const wf = triageWorkflow();
  const brief = (list: { question: string; nodeId: string | null; why: string }[]) => ({
    summary: 's',
    trigger: { kind: 'event' as const, description: 'd', signals: [] },
    inputs: [],
    outputs: [],
    systems: [],
    steps: [],
    rules: [],
    exceptions: [],
    askHuman: [],
    gaps: list.map((g) => ({ ...g, assumption: null, confidence: null })),
  });
  const gaps = [
    { question: 'How do I confirm the save worked?', nodeId: 'n2', why: 'w' },
    { question: 'What visible state confirms the save succeeded?', nodeId: 'n2', why: 'same point, other words' },
    { question: 'Which API does BuildBoard offer?', nodeId: null, why: 'w' },
    { question: 'Which credentials does the agent use?', nodeId: null, why: 'w' },
    { question: 'Is there a Slack bot?', nodeId: null, why: 'third general' },
    ...['n1', 'n3', 'n4', 'n5', 'n6'].map((id) => ({ question: `What about ${id}?`, nodeId: id, why: 'w' })),
  ];
  const a: Automation = { schema: AUTOMATION_SCHEMA, slug: wf.slug, workflowVersion: wf.version, createdAt: T1, engine: null, brief: brief(gaps), dryRun: null };
  const picked = automationGaps(a);
  assert.equal(picked.length, 6);
  assert.deepEqual(picked.slice(0, 3).map((g) => g.question), ['How do I confirm the save worked?', 'Which API does BuildBoard offer?', 'Which credentials does the agent use?']);
  assert.ok(!picked.some((g) => g.question.startsWith('Is there a Slack')), 'at most two general questions');
  // Questions already on file are skipped before the cap, so they don't crowd out new ones; a step with an open
  // question isn't asked about again.
  const onFile = [
    { question: 'How do I confirm the save worked?', status: 'dismissed' },
    { question: 'Something else about n1', nodeId: 'n1', status: 'open' },
  ].map((q, i) => ({ id: `q${i}`, nodeId: null, why: null, source: 'dry-run', by: null, assumption: null, confidence: null, askedAt: T1, answer: null, answeredAt: null, answeredBy: null, ...q }) as OwnerQuestion);
  const next = automationGaps(a, onFile);
  assert.ok(!next.some((g) => g.question === 'How do I confirm the save worked?'));
  assert.ok(!next.some((g) => g.nodeId === 'n1'));
  assert.ok(next.some((g) => g.question === 'What visible state confirms the save succeeded?'), 'the next question for that step gets its turn');
  assert.equal(next.length, 6);

  const fake = new FakeProvider((req) =>
    req.schemaName === 'automation_brief'
      ? brief([{ question: 'What is the maximum limit?', nodeId: 'n2', why: 'no source' }])
      : { scenario: 'x', inputs: [], walkthrough: [], verdict: 'needs-answers', gaps: [] },
  );
  await automateWorkflow(fake, wf, { asked: ['Who approves a quarantine?'] });
  assert.match(fake.calls[0]!.prompt, /QUESTIONS ALREADY ASKED[^]*Who approves a quarantine\?/);
  assert.match(fake.calls[1]!.prompt, /QUESTIONS ALREADY ASKED[^]*Who approves a quarantine\?[^]*What is the maximum limit\?/, 'the dry run sees the brief’s gaps too');
  await automateWorkflow(fake, wf);
  assert.doesNotMatch(fake.calls[2]!.prompt, /QUESTIONS ALREADY ASKED/);
});

test('the finished notification distinguishes recording output from the shared library inbox', () => {
  const base = { title: 'Weekly sync', workflows: 0, decisions: 0, actions: 0, hasNotes: false, projectSlug: null, inbox: [] };
  assert.deepEqual(readyMessage(base), { title: 'Processing finished', body: 'No repeatable task or notes were found in “Weekly sync”. Nothing is waiting for review.' });
  assert.deepEqual(readyMessage({ ...base, decisions: 2, actions: 1 }), { title: 'Notes ready', body: '“Weekly sync” produced 2 decisions, 1 action item. Nothing is waiting for review.' });
  assert.equal(readyMessage({ ...base, hasNotes: true }).body, 'The notes for “Weekly sync” are ready. Nothing is waiting for review.');
  const question = { kind: 'questions' as const, title: 'A workflow', count: 7, route: { view: 'workflow' as const, slug: 'work', tab: 'automation' as const, flow: 'answer' as const, scope: 'questions' as const } };
  assert.deepEqual(readyMessage({ ...base, workflows: 1, decisions: 1, inbox: [question] }), {
    title: 'Workflow processing finished', body: '“Weekly sync” produced 1 workflow, 1 decision. 7 items are waiting in your Library.',
  });
});

test('merge candidates: the project’s other workflows with similar titles, best first', () => {
  const entry = (slug: string, title: string, recordingId: string) => ({ slug, dir: `/x/${slug}`, workflow: { ...triageWorkflow(), slug, title, sources: [{ recordingId, recordingTitle: 'r', taskId: 't1', recordedAt: T0, support: 1 }] } }) as never;
  const project = [
    entry('triage-and-resolve-a-failed-ci-build', 'Triage and resolve a failed CI build', 'rec-1'),
    entry('deploy-to-staging', 'Deploy a build to staging', 'rec-2'),
    entry('triage-a-failed-build', 'Triage a failed build', 'rec-3'),
    entry('onboard', 'Add a teammate', 'rec-4'),
  ];
  assert.deepEqual(mergeCandidates(project, 'rec-3', 'Triage a failed build'), ['triage-and-resolve-a-failed-ci-build'], 'not its own draft, not one shared word');
  assert.deepEqual(mergeCandidates(project, 'rec-9', 'Add a teammate'), ['onboard']);
  assert.deepEqual(mergeCandidates(project, 'rec-9', 'Rotate the API keys'), []);
});

test('reviewing stale wording cannot approve it and choosing a side clears every reference to the rejected fact', () => {
  const p = applyReconcile(seeded(), [
    item('N1', 'rule', 'Run once per day'), item('N2', 'rule', 'Run weekly'),
  ], [
    { newId: 'N1', existingId: 'k2', relation: 'contradicts', note: null },
    { newId: 'N2', existingId: 'k2', relation: 'contradicts', note: null },
  ], T1).project;
  assert.throws(() => reviewFact(p, 'k3', { type: 'approve', expectedUpdatedAt: T0 }), /changed during review/);
  assert.throws(() => reviewFact(p, 'k3', { type: 'resolve', other: 'k2', keep: 'this', expectedOtherUpdatedAt: T0 }), /other fact changed/);
  const resolved = reviewFact(p, 'k3', { type: 'resolve', other: 'k2', keep: 'this', expectedUpdatedAt: T1, expectedOtherUpdatedAt: T1 });
  assert.equal(resolved.facts.find(f => f.id === 'k2')?.status, 'rejected');
  assert.ok(resolved.facts.every(f => f.flags.length === 0));
  assert.throws(() => reviewFact(resolved, 'k3', { type: 'resolve', other: 'k2', keep: 'other' }), /already been settled/);
});

test('two later recordings preserve which wording was last approved, including for an older project', () => {
  const old = seeded();
  const fact = old.facts[0]!;
  // Existing projects already carry a fact-level approval date.
  fact.history = fact.history.map(v => ({ ...v, approvedAt: null }));
  const pair = [{ newId: 'N1', existingId: fact.id, relation: 'updates' as const, note: null }];
  const first = applyReconcile(old, [item('N1', 'decision', 'Raise to 8 GB')], pair, T1).project;
  const second = applyReconcile(first, [item('N1', 'decision', 'Raise to 16 GB')], pair, T1).project;
  const revisions = second.facts[0]!.history;
  assert.deepEqual(revisions.map(v => v.approvedAt), [T0, null, null]);
  assert.equal(second.facts[0]!.status, 'draft');
  assert.equal(revisions[0]?.text, fact.text);
  const approved = reviewFact(second, fact.id, { type: 'approve' }, T1);
  assert.equal(approved.facts[0]?.history.at(-1)?.approvedAt, T1);
});

test('editing a disputed fact in review preserves the last approval and keeps the edit private', () => {
  let p = seeded();
  p = reviewFact(p, 'k1', { type: 'edit', text: 'Different limit', owner: null, due: null, asDraft: true }, T1);
  const fact = p.facts[0]!;
  assert.equal(fact.status, 'draft');
  assert.equal(fact.approvedAt, null);
  assert.deepEqual(fact.history.map(h => h.approvedAt), [T0, null]);
  assert.doesNotMatch(renderProjectKnowledgeMd(p), /Different limit/);
});

test('approved exports omit draft conflict explanations and earlier wording nobody approved', () => {
  const p = seeded();
  const decision = p.facts[0]!;
  decision.flags.push({ kind: 'contradicts', factId: 'k2', recordingId: 'r2', at: T1, note: 'UNREVIEWED conflict explanation' });
  decision.history.unshift({ version: 0, text: 'UNREVIEWED original draft', owner: null, due: null, at: T0, recordingId: 'r1', change: 'created', note: null, approvedAt: null });
  const outputs = [renderProjectKnowledgeMd(p), factEntry(decision), renderKnowledgePack(p, []), renderAdrs(p)[0]!.content];
  for (const output of outputs) {
    assert.match(output, /disputed/i);
    assert.doesNotMatch(output, /UNREVIEWED/);
  }
});

test('a recording compared against old wording cannot replace a reviewer’s later edit', () => {
  const before = seeded();
  const latest = reviewFact(before, 'k1', { type: 'edit', text: 'Limit corrected by reviewer', owner: null, due: null, asDraft: true }, T1);
  const pairs = currentPairs(before, latest, [
    { newId: 'N1', existingId: 'k1', relation: 'updates', note: null },
    { newId: 'N2', existingId: 'k2', relation: 'same', note: null },
  ]);
  const result = applyReconcile(latest, [item('N1', 'decision', 'Different limit from recording'), item('N2', 'rule', 'Run the build')], pairs, T1);
  assert.equal(result.added, 1);
  assert.equal(result.confirmed, 1);
  assert.equal(result.project.facts[0]?.text, 'Limit corrected by reviewer');
  assert.equal(result.project.facts.at(-1)?.status, 'draft');
});

test('approval covers only the exact drafts shown, including changes within one timestamp', () => {
  const p = applyReconcile(emptyProject(), [item('N1', 'rule', 'Ask before changing the limit')], [], T0).project;
  const seen = readySnapshot(p);
  assert.equal(approveSnapshot(p, seen).facts[0]!.status, 'approved');
  const extra = applyReconcile(p, [item('N2', 'decision', 'A new decision')], [], T0).project;
  assert.throws(() => approveSnapshot(extra, seen), /changed/);
  p.facts[0]!.text = 'Different wording';
  assert.throws(() => approveSnapshot(p, seen), /changed/);
  assert.equal(p.facts[0]!.status, 'draft');
});

test('background additions and simultaneous owner edits survive together in the same project', async () => {
  const lib = await tempDir('project-edits-');
  const [p, q] = await Promise.all([createProject(lib, 'Overlap'), createProject(lib, 'Overlap')]);
  assert.notEqual(p.slug, q.slug);
  const change = (i:number) => updateProject(lib, p.slug, current =>
    applyReconcile(current, [item('N1','fact','Observation ' + i,src('rec-' + i, T1))], [], T1).project);
  await Promise.all([...Array.from({length:8}, (_,i) => change(i)), updateProject(lib,p.slug, current => ({...current, title:'Reviewed'}))]);
  const saved = await readProject(lib,p.slug);
  assert.equal(saved.title, 'Reviewed');
  assert.equal(new Set(saved.facts.map(f => f.text)).size, 8);
  assert.equal(saved.facts.filter(f => f.status === 'approved').length, 0);
  await assert.rejects(updateProject(lib,p.slug, () => { throw new Error('cancel'); }), /cancel/);
  await change(9);
  assert.equal((await readProject(lib,p.slug)).facts.length, 9);
  assert.equal((await readProject(lib,q.slug)).facts.length, 0);
});
