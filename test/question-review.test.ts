// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { edge, node, workflow } from './helpers.ts';
import type { Knowledge, Workflow } from '../src/core/schemas.ts';
import { createRecording, readWorkflow, workflowDir, writeWorkflowJson } from '../src/core/library.ts';
import { createProject, readProject, writeProject } from '../src/core/projects.ts';
import { addOwnerFact } from '../src/core/knowledge.ts';
import { askQuestion, readQuestions, withAnswer } from '../src/core/questions.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { checkQuestion } from '../src/core/question-check.ts';
import { answerRecorded, checkInput, citedFrames, confirmReads, groupedReads, indexNotes, openQuestions, projectEvidence, readSuggestions } from '../src/core/question-review.ts';
import { exportQuestions } from '../src/core/export/question-pack.ts';
import { saveOwnerAnswer, proposeProjectAnswer, questionChecks, questionContext, questionRoute } from '../src/main/question-review.ts';
import { saveRecordingDetails } from '../src/main/recording-metadata.ts';
import { defaultSettings } from '../src/core/settings.ts';

const text = 'Where is the pipeline manifest?';
const answer = 'The pipeline manifest is in ci/release.yml.';
const source = (recordingId: string) => ({ recordingId, title: 'Synthetic demo', start: 0, end: 600, taskId: 't1', mode: 'shown' as const });
const screen = { recordingId: null, frameId: 'f01', t: 22, kind: 'screen' as const, grade: 'high' as const, clickId: null, qaId: null, quote: null };
const k: Knowledge = { id: 'k1', kind: 'qa', nodeIds: ['read'], question: text, answer: null, text, asker: null, answerer: null, quote: null, recordingId: null, t: 21 };
const read = (id: string) => node(id, 'action', 'Read build status', { confidence: .95, action: 'read', app: 'Build service', evidence: [screen],
  serviceUse: { component: 'Job', service: 'Build service', scope: 'Staging', operations: ['read'], tool: null } });
function example(recordingId = 'take') {
  return workflow([node('start','start'), read('read'), node('end','end')], [edge('start','read'), edge('read','end')], { knowledge: [k], sources: [source(recordingId)] });
}
async function temp(t: import('node:test').TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'lrny-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('review distinguishes 51 steps, a recorded question and a separate agent request', async t => {
  const root = await temp(t);
  const steps = Array.from({ length: 51 }, (_, i) => read(i ? 'r' + i : 'read'));
  const nodes = [node('start', 'start'), ...steps, node('end','end')];
  const wf = workflow(nodes, nodes.slice(1).map((n,i) => edge(nodes[i]!.id, n.id)), { knowledge: [k], sources: [source('take')] });
  await writeWorkflowJson(root, wf);
  await askQuestion(root, wf.slug, { question: 'Who owns this service?', nodeId: 'r1', by: null, source: 'agent', why: null });
  const open = openQuestions(wf, await readQuestions(root, wf.slug));
  assert.equal(open.length, 2);
  assert.equal(open[0]?.key, 'recorded:k1');
  const frames = { 'take/f01': 'file' };
  assert.equal(groupedReads(wf, open, frames).length, 49);
  assert.equal(groupedReads(wf, open, {}).length, 0);
  const after = confirmReads(wf, open, frames, ['r4','r6']);
  assert.equal(after.status, 'draft');
  assert.deepEqual(after.nodes.filter(n => n.confirmed).map(n => n.id), ['r4', 'r6']);
  assert.throws(() => confirmReads(wf, open, frames, ['read']));
  steps[2]!.serviceUse!.operations = ['execute'];
  steps[3]!.confidence = .4;
  steps[4]!.serviceUse!.scope = null;
  for (const id of ['r2','r3','r4']) assert.throws(() => confirmReads(wf, open, frames, [id]));
  const updated = answerRecorded(wf, open[0]!.key, answer, 'Reviewer');
  assert.equal(updated.knowledge[0]?.answer, answer);
  assert.equal(updated.knowledge[0]?.answerer, 'Reviewer');
  assert.equal(openQuestions(updated, []).length, 0);
  assert.throws(() => answerRecorded(updated, open[0]!.key, 'Replace it', 'Reviewer'));
});

test('exact matches require current, approved, uncontested evidence and safe scope', async t => {
  const root = await temp(t), wf = example(), q = openQuestions(wf, [])[0]!;
  const empty = await createProject(root, 'Build service');
  const p = addOwnerFact(empty, { question: text, answer, by: null }).project;
  const f = p.facts[0]!;
  assert.equal(projectEvidence(p).match(q, wf)?.text, answer);
  assert.equal(projectEvidence(p).match({ ...q, text: text.toLowerCase() }, wf), null);
  assert.equal(projectEvidence(p).match({ ...q, recommendation: 'Elsewhere' }, wf), null);
  const changed = addOwnerFact(p, { question: text, answer: 'Somewhere else', by: null }).project;
  assert.equal(projectEvidence(changed).facts.length, 0);
  assert.equal(projectEvidence(changed).match(q, wf), null);
  for (const invalid of [
    { ...f, flags: [{ kind: 'changed' as const, note: 'new', at: '', factId: null, recordingId: null }] },
    { ...f, status: 'draft' as const }, { ...f, status: 'rejected' as const },
    { ...f, sources: [] }, { ...f, sources: [{ ...f.sources[0]!, recordedAt: '2000-01-01' }] },
  ]) assert.equal(projectEvidence({ ...p, facts: [invalid] }).match(q, wf), null);
  const risky = 'May I rerun the job?';
  assert.equal(projectEvidence(addOwnerFact(empty, { question: risky, answer: 'Sure', by: null }).project).match({ ...q, text: risky }, wf), null);
  wf.nodes[1]!.serviceUse!.operations = ['write'];
  assert.equal(projectEvidence(p).match(q, wf), null);
});

test('one targeted model check, only a verbatim citation can become a proposal', async () => {
  const wf = example(), q = openQuestions(wf, [])[0]!;
  const input = checkInput(wf, q, [], answer);
  const model = new FakeProvider(() => ({ passage: 0, quote: answer, missing: null }));
  assert.equal((await checkQuestion(input, model)).answer, answer);
  assert.equal(model.calls.length, 1);
  assert.equal(model.calls[0]?.images.length, 0);
  for (const result of [{ passage: 4, quote: answer, missing: null }, { passage: 0, quote: 'Run it now', missing: null },
    { passage: 0, quote: answer, missing: 'Which environment?' }])
    assert.equal((await checkQuestion(input, new FakeProvider(() => result))).answer, null);
  await assert.rejects(checkQuestion({ ...input, sources: [] }, model));
  assert.equal(model.calls.length, 1);
  assert.equal(wf.knowledge[0]?.answer, null);
});

test('linking skips processing, rechecks include nearby cues and never mix projects, routes fail closed', async t => {
  const root = await temp(t);
  const recording = await createRecording(root, 'Test', { status: 'processed' });
  const project = await writeProject(root, addOwnerFact(await createProject(root, 'Services'), { question: text, answer, by: null }).project);
  const linked = await saveRecordingDetails(root, recording.id, { project: project.slug }, undefined, () => false, true);
  assert.equal(linked.projectChanged, true);
  assert.equal(linked.merge, false);
  await assert.rejects(saveRecordingDetails(root, recording.id, { project: 'other' }, undefined, () => false, true));
  const wf = example(recording.id);
  await writeWorkflowJson(root, wf);
  const cue = (start: number, text: string) => ({ start, end: start + 1, channel: null, speaker: null, text });
  await writeFile(join(recording.dir, '.vl', 'transcribe.json'), JSON.stringify({ source: 'asr', model: 'mock', segments: [cue(20,text), cue(24,'Read the release directory.'), cue(410,'private unrelated topic')] }));
  const req = { slug: wf.slug, version: wf.version, key: 'recorded:k1', excerpt: '' };
  const { input } = await questionContext(root, req);
  assert.ok(input.sources.some(s => s.text.includes(answer)));
  assert.ok(input.sources.some(s => s.text.includes('release directory')));
  assert.ok(!JSON.stringify(input).includes('private unrelated'));
  const settings = defaultSettings();
  settings.localOnly = true;
  settings.engines.reasoning = { ...settings.engines.reasoning, provider: 'openai', model: 'mock', baseUrl: 'http://127.0.0.1:8181/v1' };
  assert.equal(questionRoute(settings, req).allowed, true);
  const checks = questionChecks(() => root, () => settings, async () => { throw new Error('Must not look up any key'); });
  const preview = await checks.previewQuestion(req);
  await assert.rejects(checks.recheckQuestion({ ...req, excerpt: 'Edited.' }, preview.route.token), /changed/);
  settings.engines.reasoning.baseUrl = 'https://example.org';
  assert.equal(questionRoute(settings, req).allowed, false);
  await assert.rejects(checks.recheckQuestion(req, preview.route.token), /changed/);
  settings.engines.reasoning.baseUrl = 'http://127.0.0.1:8181/v1';
  const other = await createRecording(root, 'Other');
  await writeWorkflowJson(root, { ...wf, sources: [...wf.sources, source(other.id)] });
  assert.ok(!(await questionContext(root, req)).input.sources.some(s => s.text.includes(answer)));
  await writeWorkflowJson(root, wf);
  // A disconnected project should leave the recording review usable without stale facts.
  await rm(join(root, 'projects', project.slug, 'project.json'));
  const offline = await checks.previewQuestion(req);
  assert.ok(offline.input.sources.some(s => s.text.includes('release directory')));
  assert.ok(!offline.input.sources.some(s => s.text.includes(answer)));
  assert.notEqual(offline.route.token, preview.route.token);
  await assert.rejects(checks.recheckQuestion(req, preview.route.token), /changed/);
  await assert.rejects(questionContext(root, { ...req, version: 99 }));
  await assert.rejects(questionContext(root, { ...req, key: 'other' }));
});

test('approved question handoff exports only selected, qualified frames and imports cited replies as suggestions', async t => {
  const root = await temp(t), wf = example();
  const request = { slug: wf.slug, version: wf.version, keys: ['recorded:k1'], frames: [] as string[] };
  await writeWorkflowJson(root, wf);
  await assert.rejects(exportQuestions(root, request, root), /waiting for review/);
  const approved: Workflow = { ...wf, status: 'approved' };
  await writeWorkflowJson(root, approved);
  const plain = await exportQuestions(root, request, root);
  assert.deepEqual(await readdir(plain), ['QUESTIONS.md']);
  const dir = join(root, 'workflows', wf.slug, 'frames', 'take');
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'f01.jpg');
  const image = Buffer.from([255,216,255,220,0,255,217]);
  await writeFile(path, image);
  const take = { ...request, frames: ['take/f01'] };
  const withFrame = await exportQuestions(root, take, root);
  const body = await readFile(join(withFrame, 'QUESTIONS.md'), 'utf8');
  assert.ok(body.includes(text) && body.includes('reference-1.jpg'));
  assert.deepEqual(await readFile(join(withFrame, 'reference-1.jpg')), image);
  for (const bad of [{ version: 99 }, { keys: ['missing'] }, { frames: ['other/f01'] }, { frames: ['take/../x'] }])
    await assert.rejects(exportQuestions(root, { ...take, ...bad }, root));
  await rm(path);
  await symlink(join(plain, 'QUESTIONS.md'), path);
  await assert.rejects(exportQuestions(root, take, root), /Linked/);
  const open = openQuestions(approved, []);
  assert.deepEqual(citedFrames({ ...wf, sources: [...wf.sources, source('other')] }, open[0]!), []);
  const item = { key: 'recorded:k1', answer, source: 'README.md line 4', next: null };
  const reply = (items: unknown[], version = 1) => readSuggestions(JSON.stringify({ workflow: wf.slug, version, items }), approved, open);
  assert.deepEqual(reply([item]), [item]);
  assert.equal(reply([{ ...item, answer: null, source: null, next: 'Ask for the service name' }])[0]!.answer, null);
  assert.throws(() => reply([item], 2));
  assert.throws(() => reply([item, item]));
  assert.throws(() => reply([{ ...item, key: 'invented' }]));
  assert.throws(() => reply([{ ...item, source: null }]));
  assert.equal(approved.knowledge[0]?.answer, null);
});

test('only a saved answer from an approved workflow in the project can create a draft, never replace knowledge', async t => {
  const root = await temp(t);
  const project = await createProject(root, 'Demo');
  const rec = await createRecording(root, 'Build', { project: project.slug });
  const wf = answerRecorded(example(rec.id), 'recorded:k1', answer, 'Reviewer');
  const propose = (slug = project.slug) => proposeProjectAnswer(root, slug, wf.slug, wf.version, 'k1');
  await writeWorkflowJson(root, wf);
  await assert.rejects(propose(), /waiting for review/);
  await writeWorkflowJson(root, { ...wf, status: 'approved' });
  await assert.rejects(propose((await createProject(root, 'Another')).slug), /same project/);
  await propose();
  const p = await readProject(root, project.slug);
  assert.equal(p.facts[0]?.status, 'draft');
  assert.equal(p.facts[0]?.history[0]?.approvedAt, null);
  assert.equal(p.facts[0]?.text, answer);
  assert.equal(projectEvidence(p).facts.length, 0);
  await assert.rejects(propose(), /already has/);
  assert.equal((await readProject(root, project.slug)).facts.length, 1);
});

test('explicit local recheck sends just the preview to loopback, logs usage, leaves workflow untouched', async t => {
  const root = await temp(t), rec = await createRecording(root, 'Build');
  const wf = example(rec.id);
  await writeWorkflowJson(root, wf);
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part.toString();
    bodies.push(raw);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model: 'fixture', usage: { prompt_tokens: 132, completion_tokens: 17 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ passage: 0, quote: answer, missing: null }) } }] }));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const settings = defaultSettings();
  settings.localOnly = true;
  settings.engines.reasoning = { ...settings.engines.reasoning, provider: 'openai', baseUrl: 'http://127.0.0.1:' + address.port + '/v1', model: 'fixture', apiKeyEnv: null };
  const checks = questionChecks(() => root, () => settings, async () => ({}));
  const req = { slug: wf.slug, version: wf.version, key: 'recorded:k1', excerpt: answer };
  const preview = await checks.previewQuestion(req);
  assert.equal(bodies.length, 0);
  assert.equal(preview.route.local, true);
  const interrupted = checks.recheckQuestion(req, preview.route.token);
  await checks.cancelQuestionCheck(preview.route.token);
  await assert.rejects(interrupted, /Check stopped/);
  assert.equal(bodies.length, 0);
  const reply = await checks.recheckQuestion(req, preview.route.token);
  assert.equal(reply.answer, answer);
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0]!.includes(answer));
  assert.ok(!bodies[0]!.includes('image_url'));
  const log = await readFile(join(rec.dir, 'sent.jsonl'), 'utf8');
  assert.ok(!log.includes(answer));
  const row = JSON.parse(log);
  assert.equal(row.purpose, 'question_check_v1');
  assert.equal(row.local, true);
  assert.equal(row.images, 0);
  assert.equal(row.inputTokens, 132);
  assert.equal(JSON.parse(await readFile(join(root, 'workflows', wf.slug, 'workflow.json'), 'utf8')).knowledge[0].answer, null);
});

test('a selected runbook yields bounded local excerpts for different questions, never a verified answer', () => {
  const search = indexNotes(['# Service manual', answer, 'Request rollback review from the rotation lead.', 'Private unrelated paragraph.'].join('\n\n'));
  assert.deepEqual(search(text), [answer]);
  assert.deepEqual(search('Who can review a rollback?'), ['Request rollback review from the rotation lead.']);
  assert.deepEqual(search('Where is the image registry?'), []);
  assert.throws(() => indexNotes('a'.repeat(1_000_001)));
  assert.throws(() => indexNotes('binary\0'));
});

test('a failed workflow write leaves the owner question open, with no answer logged', async t => {
  const root = await temp(t), wf = example();
  await mkdir(join(workflowDir(root, wf.slug), 'workflow.json'), { recursive: true });
  const { question } = await askQuestion(root, wf.slug, { question: text, nodeId: 'read', why: null, source: 'reviewer', by: null });
  await assert.rejects(saveOwnerAnswer(root, wf, question.id, answer, 'Tester', wf.version), /EISDIR|EPERM|ENOTDIR/);
  assert.deepEqual(await readQuestions(root, wf.slug), [question]);
});

test('retrying after the workflow write completes the log once, and a fresh answer masks sensitive text in both files', async t => {
  const root = await temp(t), wf = example();
  await writeWorkflowJson(root, wf);
  const { question } = await askQuestion(root, wf.slug, { question: text, nodeId: 'read', why: null, source: 'reviewer', by: null });
  const interrupted = withAnswer(wf, question, answer, 'Tester');
  await writeWorkflowJson(root, interrupted);
  const recovered = await saveOwnerAnswer(root, interrupted, question.id, answer, 'Tester', interrupted.version);
  assert.deepEqual(recovered, interrupted);
  assert.equal((await readQuestions(root, wf.slug))[0]?.answer, answer);
  await assert.rejects(saveOwnerAnswer(root, recovered, question.id, answer, 'Tester', recovered.version), /changed/);
  const other = await askQuestion(root, wf.slug, { question: 'Which field?', nodeId: null, why: null, source: 'agent', by: null });
  await saveOwnerAnswer(root, recovered, other.question.id, 'Use password=exampleValue', 'Tester', recovered.version);
  const persisted = await readWorkflow(root, wf.slug);
  assert.equal(persisted.knowledge.length, wf.knowledge.length + 2);
  assert.equal(persisted.knowledge.at(-1)?.answer, 'Use password=[secret removed]');
  assert.equal((await readQuestions(root, wf.slug)).find(q => q.id === other.question.id)?.answer, 'Use password=[secret removed]');
});

test('a verbatim fragment cannot omit a negation or a condition from the same sentence', async () => {
  const check = (text: string, quote: string) => checkQuestion({
    question: 'How do I restart?', steps: [], sources: [{ label: 'Runbook', text }],
  }, new FakeProvider(() => ({ passage: 0, quote, missing: null })));
  assert.equal((await check('Never restart the job.', 'restart the job.')).answer, null);
  assert.equal((await check('Restart the job only after approval.', 'Restart the job')).answer, null);
  const complete = 'Restart the job only after approval.';
  assert.equal((await check('Check the run ID. ' + complete, complete)).answer, complete);
});
