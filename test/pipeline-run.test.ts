// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { encodeFixture } from '../scripts/fixture/encoder.ts';
// End-to-end pipeline run on a tiny generated video with fake engines: every stage runs, the pack is written, a
// rerun is fully cached, and a cancelled run resumes from its finished stages.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createRecording, readSession, readWorkflow, updateSession, writeWorkflowJson } from '../src/core/library.ts';
import { createProject, readProject } from '../src/core/projects.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import type { GenerateRequest } from '../src/core/llm/types.ts';
import { rec } from '../src/core/paths.ts';
import { legacyFrameLimit } from '../src/core/pipeline/resume.ts';
import { runPipeline } from '../src/core/pipeline/run.ts';
import { validateGraph } from '../src/core/graph.ts';
import type { ClickEvent, DraftWorkflow, ProgressEvent, RunConfig, SegmentResult } from '../src/core/schemas.ts';
import { writeJsonl } from '../src/core/util/fs.ts';
import { isCancelled } from '../src/core/util/abort.ts';
import { draftNode } from './helpers.ts';

let root: string;
let library: string;
let dir: string;

const click = (id: string, t: number, name: string): ClickEvent => ({
  type: 'click', t, id, button: 'left', x: 200, y: 150, nx: 0.5, ny: 0.5, count: 1, app: 'BuildBoard', window: 'Build #7', url: null, control: { role: 'AXButton', name, value: null },
});

const VTT = `WEBVTT

00:00:00.500 --> 00:00:02.000
<v Maya Chen>Open the logs to see why it failed.</v>

00:00:03.000 --> 00:00:04.500
<v Alex Rivera>What if it's a timeout?</v>

00:00:04.600 --> 00:00:05.800
<v Maya Chen>Then check the Tests tab.</v>
`;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'vl-run-'));
  library = join(root, 'lib');
  const entry = await createRecording(library, 'Fixture build triage', { source: 'import', status: 'recorded' });
  dir = entry.dir;
  // 6 s, 400×250: the picture changes at 2 s and 4 s (testsrc → red → blue), mono audio.
  await encodeFixture([
    '-f', 'lavfi', '-i', 'testsrc=size=400x250:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'color=c=red:size=400x250:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'color=c=blue:size=400x250:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a',
    '-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libopus', join(dir, 'recording.webm'),
  ]);
  await writeFile(join(dir, 'transcript.vtt'), VTT);
  await writeJsonl(rec.timeline(dir), [
    { type: 'focus', t: 0, app: 'BuildBoard', title: 'Build #7', url: null },
    click('c1', 1.9, 'Logs'),
    click('c2', 3.9, 'Tests'),
  ]);
  await updateSession(dir, (s) => {
    s.transcript = 'transcript.vtt';
    s.audioLayout = 'mixed';
    s.media.hasAudio = true;
  });
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

function responder(req: GenerateRequest<unknown>): unknown {
  if (req.schemaName === 'perceive_frames') {
    const ids = [...req.prompt.matchAll(/Image "(f\d+)"/g)].map((m) => m[1] as string);
    return { frames: ids.map((id) => ({ frameId: id, app: 'BuildBoard', screen: 'Build #7', target: null, changed: null, texts: [], alerts: [], summary: `frame ${id}` })) };
  }
  if (req.schemaName === 'segment_recording') {
    const seg: SegmentResult = {
      tasks: [{ id: 't1', title: 'Triage a failed build', goal: 'Find why the build failed', trigger: 'Build failed', start: 0, end: 6, mode: 'shown' }],
      qa: [{ id: 'q1', question: "What if it's a timeout?", answer: 'Then check the Tests tab.', asker: 'Alex Rivera', answerer: 'Maya Chen', t: 3, answerT: 4.6, taskId: 't1' }],
    };
    return seg;
  }
  const draft: DraftWorkflow = {
    title: 'Triage a failed build',
    summary: 'Find out why a build failed.',
    goal: 'Know the cause.',
    whenToUse: ['Build failed'],
    apps: ['BuildBoard'],
    parameters: [],
    rules: [],
    nodes: [
      draftNode('start', 'start', 'Start'),
      draftNode('n1', 'action', 'Open the **Logs** tab', { targetLabel: 'Logs', evidence: [{ kind: 'click', grade: 'high', t: 1.9, frameId: null, clickId: 'c1', qaId: null, quote: null }] }),
      draftNode('n2', 'decision', 'Memory or timeout?', { question: 'Memory or timeout?', evidence: [{ kind: 'qa', grade: 'high', t: 3, frameId: null, clickId: null, qaId: 'q1', quote: null }] }),
      draftNode('n3', 'action', 'Open the **Tests** tab', { evidence: [{ kind: 'click', grade: 'high', t: 3.9, frameId: null, clickId: 'c2', qaId: null, quote: null }] }),
      draftNode('n4', 'check', 'Read the error', { evidence: [{ kind: 'speech', grade: 'medium', t: 0.5, frameId: null, clickId: null, qaId: null, quote: 'Open the logs' }] }),
      draftNode('end', 'end', 'Done'),
    ],
    edges: [
      { from: 'start', to: 'n1', label: null },
      { from: 'n1', to: 'n2', label: null },
      { from: 'n2', to: 'n3', label: 'Timeout' },
      { from: 'n2', to: 'n4', label: 'Memory' },
      { from: 'n3', to: 'end', label: null },
      { from: 'n4', to: 'end', label: null },
    ],
    knowledge: [],
  };
  if (req.schemaName === 'workflow_graph') return draft;
  if (req.schemaName === 'verified_workflow') return { workflow: draft, changes: [] };
  if (req.schemaName === 'meeting_notes') {
    return {
      summary: 'Maya shows how to triage a failed build.',
      topics: ['Builds'],
      decisions: [{ id: 'd1', text: 'Check the Tests tab for timeouts', madeBy: 'Maya Chen', t: 4.6, quote: 'Then check the Tests tab.', taskId: 't1' }],
      actions: [{ id: 'a1', text: 'Open the logs of the failed build', owner: 'Maya Chen', due: null, t: 0.5, quote: 'Open the logs', taskId: 'unknown-task' }],
      facts: [],
    };
  }
  if (req.schemaName === 'automation_brief') {
    return {
      summary: 'Triage a failed build.',
      trigger: { kind: 'event', description: 'A build fails', signals: ['Build failed'] },
      inputs: [],
      outputs: [],
      systems: [{ name: 'BuildBoard', usedFor: 'builds', access: 'unknown', suggestion: null }],
      steps: [{ nodeId: 'n1', mode: 'ui', how: 'Open the Logs tab', verify: null }],
      rules: [],
      exceptions: [],
      askHuman: [],
      gaps: [{ question: 'How do you tell memory from timeout?', nodeId: 'n2', why: 'The decision has no criteria' }],
    };
  }
  if (req.schemaName === 'dry_run') {
    return { scenario: 'Build #7 failed', inputs: [], walkthrough: [{ nodeId: 'n2', outcome: 'unclear', note: 'No criteria' }], verdict: 'needs-answers', gaps: [{ question: 'Where is the exit code shown?', nodeId: 'n4', why: 'Needed to decide' }] };
  }
  if (req.schemaName === 'reconcile_facts') return { pairs: [] };
  if (req.schemaName === 'align_nodes') return { sameTask: true, pairs: ['start', 'n1', 'n2', 'n3', 'n4', 'end'].map((id) => ({ newId: id, existingId: id })) };
  throw new Error(`unexpected request ${req.schemaName}`);
}

const config = (): RunConfig => ({
  recordingDir: dir,
  library,
  engines: { perception: { provider: 'fake', model: null, baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null }, reasoning: { provider: 'fake', model: null, baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null } },
  maxFrames: 160,
  install: [],
  mergeInto: [],
  speechModel: 'parakeet-tdt-0.6b-v3-int8',
  modelsDir: join(root, 'models'),
  fresh: [],
});

test('a full run writes a valid draft pack and marks the recording processed', async () => {
  const fake = new FakeProvider(responder);
  const events: ProgressEvent[] = [];
  const out = await runPipeline(config(), { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  assert.deepEqual(out.workflows, ['triage-a-failed-build']);
  const pack = join(library, 'workflows', 'triage-a-failed-build');
  for (const f of ['SKILL.md', 'workflow.json', 'workflow.mmd', 'references/steps.md', 'references/transcript.md']) assert.ok(existsSync(join(pack, f)), f);
  const wf = JSON.parse(await readFile(join(pack, 'workflow.json'), 'utf8'));
  assert.equal(wf.status, 'draft');
  assert.deepEqual(validateGraph(wf).filter((i) => i.severity === 'error'), []);
  const n1 = wf.nodes.find((n: { id: string }) => n.id === 'n1');
  assert.ok(n1.evidence[0].frameId, 'click evidence got its before frame');
  assert.ok(existsSync(join(pack, 'frames', wf.sources[0].recordingId, `${n1.evidence[0].frameId}.jpg`)), 'cited frame copied into the pack');
  assert.equal(wf.knowledge[0].asker, 'Alex Rivera');
  const s = await readSession(dir);
  assert.equal(s.status, 'processed');
  assert.deepEqual(s.workflows, ['triage-a-failed-build']);
  assert.ok((s.lastRun?.calls ?? 0) >= 3);
  for (const stage of ['extract', 'verify', 'automate']) {
    const counts = events.flatMap(e => e.type === 'progress' && e.stage === stage ? [[e.done, e.total]] : []);
    assert.deepEqual(counts, [[0, 1], [1, 1]], stage + ' reports its total before the model answers');
  }
  const doneStages = events.filter((e) => e.type === 'stage' && e.status === 'done').map((e) => (e as { stage: string }).stage);
  for (const st of ['prepare', 'transcribe', 'keyframes', 'frames', 'perceive', 'evidence', 'segment', 'notes', 'extract', 'verify', 'assemble', 'export', 'automate']) assert.ok(doneStages.includes(st), st);
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'knowledge' && e.status === 'skipped'), 'no project → knowledge skipped');
  assert.deepEqual(events.filter((e) => e.type === 'warning'), [], 'no stage warned');
  const tr = JSON.parse(await readFile(join(dir, '.vl', 'transcribe.json'), 'utf8'));
  assert.equal(tr.source, 'imported');
  // Notes next to the recording.
  const notes = JSON.parse(await readFile(join(dir, 'notes.json'), 'utf8'));
  assert.equal(notes.decisions[0].madeBy, 'Maya Chen');
  assert.equal(notes.actions[0].taskId, null, 'an unknown task id is dropped');
  assert.equal(notes.qa[0].asker, 'Alex Rivera');
  assert.deepEqual(notes.people.map((p: { name: string }) => p.name), ['Maya Chen', 'Alex Rivera']);
  assert.deepEqual(notes.workflows, ['triage-a-failed-build']);
  assert.match(await readFile(join(dir, 'notes.md'), 'utf8'), /## Action items/);
  // Automation brief, dry run and the questions they raised.
  const a = JSON.parse(await readFile(join(pack, 'automation.json'), 'utf8'));
  assert.equal(a.workflowVersion, wf.version);
  assert.equal(a.dryRun.verdict, 'needs-answers');
  assert.match(await readFile(join(pack, 'AUTOMATION.md'), 'utf8'), /OPEN: How do you tell memory from timeout\?/);
  assert.match(await readFile(join(pack, 'SKILL.md'), 'utf8'), /\[AUTOMATION\.md\]\(AUTOMATION\.md\)/);
  const questions = (await readFile(join(pack, 'questions.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(questions.length, 2);
});

test('old metadata and a stale empty transcript are corrected even with a cached prepare stage', async () => {
  const original = await readSession(dir);
  const work = join(dir, '.vl');
  const stages = JSON.parse(await readFile(join(work,'stages.json'),'utf8'));
  stages.transcribe.key = 'pre-recovery-fix';
  await writeFile(join(work,'stages.json'),JSON.stringify(stages));
  await writeFile(join(work,'transcribe.json'),JSON.stringify({source:'none',model:null,segments:[]}));
  await updateSession(dir,s => { s.media.hasAudio = false; s.audioCheck = null; });
  const fake = new FakeProvider(responder);
  const events: ProgressEvent[] = [];
  await runPipeline(config(), { providers: {perception:fake, reasoning:fake}, emit:event=>events.push(event) });
  const repaired = await readSession(dir);
  assert.equal(repaired.media.durationSec, original.media.durationSec);
  assert.equal(repaired.media.hasAudio,true);
  assert.ok(events.some(e => e.type === 'stage' && e.stage === 'prepare' && e.status === 'cached'));
  assert.ok(events.some(e => e.type === 'stage' && e.stage === 'transcribe' && e.status === 'done'));
  assert.equal(JSON.parse(await readFile(join(work,'transcribe.json'),'utf8')).source,'imported');
});

test('a rerun with the same inputs is served from the stage cache', async () => {
  const fake = new FakeProvider(responder);
  const events: ProgressEvent[] = [];
  await runPipeline(config(), { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  assert.equal(fake.calls.length, 0);
  const cached = events.filter((e) => e.type === 'stage' && e.status === 'cached').length;
  assert.equal(cached, 12);
  const questions = (await readFile(join(library, 'workflows', 'triage-a-failed-build', 'questions.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(questions.length, 2, 'the same gaps are not asked twice');
});

test('--fresh asks the engine again, and a different answer reaches every later stage', async () => {
  const again = (req: GenerateRequest<unknown>) => {
    const r = responder(req) as { frames?: { summary: string }[] };
    if (req.schemaName === 'perceive_frames') for (const f of r.frames ?? []) f.summary += ' (looked at again)';
    return r;
  };
  const fake = new FakeProvider(again);
  const events: ProgressEvent[] = [];
  await runPipeline({ ...config(), fresh: ['perceive'] }, { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  const ran = events.filter((e) => e.type === 'stage' && e.status === 'done').map((e) => (e as { stage: string }).stage);
  assert.ok(ran.includes('perceive') && ran.includes('evidence'), `ran: ${ran.join(', ')}`);
  assert.match(await readFile(join(rec.work(dir), 'evidence.json'), 'utf8'), /looked at again/);
  // Back to the usual answers for the tests below.
  await runPipeline({ ...config(), fresh: ['perceive'] }, { providers: { perception: new FakeProvider(responder), reasoning: new FakeProvider(responder) } });
  assert.doesNotMatch(await readFile(join(rec.work(dir), 'evidence.json'), 'utf8'), /looked at again/);
  // Asked again with the same answer: later stages stay cached.
  const same: ProgressEvent[] = [];
  await runPipeline({ ...config(), fresh: ['perceive'] }, { providers: { perception: new FakeProvider(responder), reasoning: new FakeProvider(responder) }, emit: (e) => same.push(e) });
  const status = (stage: string) => same.flatMap((e) => (e.type === 'stage' && e.stage === stage && e.status !== 'start' ? [e.status] : []))[0];
  assert.equal(status('perceive'), 'done');
  assert.equal(status('evidence'), 'cached');
  assert.equal(status('assemble'), 'cached');
});

test('filed under a project: the notes merge once; a rerun does not merge again', async () => {
  const project = await createProject(library, 'Build reliability');
  await updateSession(dir, (s) => void (s.project = project.slug));
  const fake = new FakeProvider(responder);
  const events: ProgressEvent[] = [];
  await runPipeline(config(), { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  assert.equal(fake.calls.length, 0, 'an empty project needs no reconcile call');
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'knowledge' && e.status === 'done'));
  const p = await readProject(library, project.slug);
  assert.deepEqual(p.facts.map((f) => f.kind).sort(), ['action', 'decision', 'qa']);
  assert.ok(p.facts.every((f) => f.status === 'draft' && f.sources[0]?.recordingId));
  assert.equal(p.merged.length, 1);
  const again: ProgressEvent[] = [];
  await runPipeline(config(), { providers: { perception: fake, reasoning: fake }, emit: (e) => again.push(e) });
  assert.ok(again.some((e) => e.type === 'stage' && e.stage === 'knowledge' && e.status === 'cached'));
  assert.equal((await readProject(library, project.slug)).facts.length, 3);
  await updateSession(dir, (s) => void (s.project = null));
});

test('another take of a task in the same project merges into its workflow instead of making a second one', async () => {
  const project = await createProject(library, 'Take two');
  await updateSession(dir, (s) => void (s.project = project.slug));
  const take2 = await createRecording(library, 'Fixture build triage, take 2', { source: 'import', status: 'recorded', project: project.slug });
  for (const name of ['recording.webm', 'transcript.vtt', 'timeline.jsonl']) await copyFile(join(dir, name), join(take2.dir, name));
  await updateSession(take2.dir, (s) => {
    s.transcript = 'transcript.vtt';
    s.audioLayout = 'mixed';
    s.media.hasAudio = true;
  });
  const fake = new FakeProvider(responder);
  const events: ProgressEvent[] = [];
  const out = await runPipeline({ ...config(), recordingDir: take2.dir }, { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  assert.deepEqual(out.workflows, ['triage-a-failed-build'], 'merged, not triage-a-failed-build-2');
  assert.ok(fake.calls.some((c) => c.schemaName === 'align_nodes'));
  assert.ok(events.some((e) => e.type === 'log' && /Merged into “Triage a failed build”/.test(e.message)));
  const wf = JSON.parse(await readFile(join(library, 'workflows', 'triage-a-failed-build', 'workflow.json'), 'utf8'));
  assert.deepEqual(wf.sources.map((s: { recordingId: string }) => s.recordingId).sort(), [(await readSession(dir)).id, take2.id].sort());
  assert.ok(!existsSync(join(library, 'workflows', 'triage-a-failed-build-2')));
  // The merged workflow's timeline covers both takes, not only the newest.
  const timeline = await readFile(join(library, 'workflows', 'triage-a-failed-build', 'references', 'timeline.md'), 'utf8');
  assert.equal((timeline.match(/^## /gm) ?? []).length, 2);
  // Processing take 2 again (its assemble stage is cached with the throwaway slug) keeps it merged: no second workflow.
  const again = await runPipeline({ ...config(), recordingDir: take2.dir }, { providers: { perception: fake, reasoning: fake } });
  assert.deepEqual(again.workflows, ['triage-a-failed-build']);
  assert.ok(!existsSync(join(library, 'workflows', 'triage-a-failed-build-2')));
  const after = JSON.parse(await readFile(join(library, 'workflows', 'triage-a-failed-build', 'workflow.json'), 'utf8'));
  assert.equal(after.version, wf.version, 'not merged a second time');
  await updateSession(dir, (s) => void (s.project = null));
});

test('when comparing with a project workflow fails (engine error), the new workflow still lands on its own', async () => {
  const project = await createProject(library, 'Flaky engine');
  await updateSession(dir, (s) => void (s.project = project.slug));
  const take = await createRecording(library, 'Fixture build triage, flaky take', { source: 'import', status: 'recorded', project: project.slug });
  for (const name of ['recording.webm', 'transcript.vtt', 'timeline.jsonl']) await copyFile(join(dir, name), join(take.dir, name));
  await updateSession(take.dir, (s) => {
    s.transcript = 'transcript.vtt';
    s.audioLayout = 'mixed';
    s.media.hasAudio = true;
  });
  const fake = new FakeProvider(async (req) => {
    if (req.schemaName === 'align_nodes') throw new Error('usage limit reached');
    return responder(req);
  });
  const events: ProgressEvent[] = [];
  const out = await runPipeline({ ...config(), recordingDir: take.dir }, { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  assert.equal((await readSession(take.dir)).status, 'processed');
  assert.equal(out.workflows.length, 1);
  assert.notEqual(out.workflows[0], 'triage-a-failed-build', 'the project workflow was not touched');
  assert.ok(events.some((e) => e.type === 'warning' && /Couldn't compare/.test(e.message)));
  await updateSession(dir, (s) => void (s.project = null));
});

test('a cancelled run keeps finished stages and a rerun resumes from them', async () => {
  const controller = new AbortController();
  const slow = new FakeProvider(async (req) => {
    if (req.schemaName === 'segment_recording') {
      controller.abort();
      await new Promise((r) => setTimeout(r, 20));
    }
    return responder(req);
  }, { model: 'fake-2' });
  // A different model changes the keys from perceive on, so those stages must really run.
  await assert.rejects(runPipeline(config(), { providers: { perception: slow, reasoning: slow }, signal: controller.signal }), (e: unknown) => isCancelled(e));
  assert.equal((await readSession(dir)).status, 'cancelled');
  const fake = new FakeProvider(responder, { model: 'fake-2' });
  const events: ProgressEvent[] = [];
  await runPipeline(config(), { providers: { perception: fake, reasoning: fake }, emit: (e) => events.push(e) });
  const status = (st: string) => events.find((e) => e.type === 'stage' && e.stage === st && e.status !== 'start') as { status: string } | undefined;
  assert.equal(status('perceive')?.status, 'cached', 'perceive finished before the cancel and is reused');
  assert.equal(status('segment')?.status, 'done', 'segment reruns');
  assert.equal((await readSession(dir)).status, 'processed');
});

test('a review saved during alignment wins and the new recording gets a separate draft', async () => {
  const slug = 'triage-a-failed-build';
  const entry = await createRecording(library, 'Concurrent review fixture', { source: 'import', status: 'recorded' });
  for (const file of ['recording.webm', 'transcript.vtt', 'timeline.jsonl']) await copyFile(join(dir, file), join(entry.dir, file));
  await updateSession(entry.dir, (s) => { s.transcript = 'transcript.vtt'; s.media.hasAudio = true; });
  const fake = new FakeProvider(async (req) => {
    if (req.schemaName === 'align_nodes') {
      const wf = await readWorkflow(library, slug);
      await writeWorkflowJson(library, { ...wf, version: wf.version + 1, title: 'Reviewed while aligning' });
    }
    return responder(req);
  });
  const events: ProgressEvent[] = [];
  const out = await runPipeline({ ...config(), recordingDir: entry.dir, mergeInto: [slug] }, { providers: { perception: fake, reasoning: fake }, emit: e => events.push(e) });
  assert.ok(events.some((e) => e.type === 'warning' && /changed while/.test(e.message)));
  assert.notEqual(out.workflows[0], slug);
  assert.equal((await readWorkflow(library, slug)).title, 'Reviewed while aligning');
  assert.equal((await readWorkflow(library, out.workflows[0]!)).status, 'draft');
});

async function recoveryCase() {
  const entry = await createRecording(library, 'Resume test', { source: 'import', status: 'recorded' });
  for (const name of ['recording.webm', 'transcript.vtt', 'timeline.jsonl']) await copyFile(join(dir, name), join(entry.dir, name));
  await updateSession(entry.dir, s => { s.transcript = 'transcript.vtt'; s.media.hasAudio = true; });
  return { ...config(), recordingDir: entry.dir };
}

function fourTasks(req: GenerateRequest<unknown>) {
  const base = responder(req);
  if (req.schemaName === 'segment_recording') {
    const segment = base as SegmentResult;
    segment.tasks = ['Find docs', 'Read policy', 'Compare releases', 'Report release'].map((title, i) =>
      ({ ...segment.tasks[0]!, title, id: 't' + (i + 1) }));
  }
  return base;
}

async function stopAtFourth(cfg: RunConfig) {
  const events: ProgressEvent[] = [];
  const first = new FakeProvider(req => {
    if (req.schemaName === 'workflow_graph' && req.prompt.includes('TASK t4:')) throw Error('Codex did not answer within 1200 s.');
    return fourTasks(req);
  }, { capabilities: { concurrency: 1 } });
  await assert.rejects(runPipeline(cfg, { providers: { perception: first, reasoning: first }, emit: e => events.push(e) }), /1200 s/);
  const failed = (await readSession(cfg.recordingDir)).lastRun!;
  assert.equal(failed.resume?.stage, 'extract');
  assert.equal(failed.resume.done, 3);
  assert.equal(failed.resume.total, 4);
  assert.equal(failed.calls, first.calls.length - 1);
  const progress = events.filter(e => e.type === 'progress' && e.stage === 'extract');
  assert.match((progress.at(-1) as { message: string }).message, /Could not finish “Report release”/);
  return failed;
}

test('3/4 timeout → new worker with a higher frame budget resumes exactly the missing task and keeps totals', async () => {
  const cfg = await recoveryCase();
  const failed = await stopAtFourth(cfg);
  const events: ProgressEvent[] = [];
  const second = new FakeProvider(fourTasks);
  const result = await runPipeline({ ...cfg, maxFrames: 320 }, {
    providers: { perception: second, reasoning: second }, emit: e => events.push(e),
  });
  const stages = events.flatMap(e => e.type === 'stage' && e.status === 'cached' ? [e.stage] : []);
  assert.deepEqual(stages.slice(0, 8), ['prepare', 'transcribe', 'keyframes', 'frames', 'perceive', 'evidence', 'segment', 'notes']);
  assert.equal(second.calls[0]?.schemaName, 'workflow_graph');
  assert.match(second.calls[0]!.prompt, /TASK t4:/);
  assert.equal(second.calls.filter(c => c.schemaName === 'workflow_graph').length, 1);
  assert.equal(second.calls.filter(c => c.schemaName === 'perceive_frames').length, 0);
  const progress = events.flatMap(e => e.type === 'progress' && e.stage === 'extract' ? [e.done] : []);
  assert.deepEqual(progress, [3, 4]);
  const usage = events.find(e => e.type === 'usage');
  assert.equal(usage?.calls, failed.calls);
  assert.equal(result.summary.inputTokens, failed.inputTokens + 100 * second.calls.length);
  assert.equal(result.summary.outputTokens, failed.outputTokens + 10 * second.calls.length);
  assert.equal(result.summary.calls - result.summary.cachedCalls, failed.calls + second.calls.length);
  assert.equal(result.summary.resume?.newCalls, second.calls.length);
  assert.equal(result.summary.resume.attempts, 2);
  assert.ok(result.summary.seconds >= failed.seconds);
  assert.deepEqual((await readSession(cfg.recordingDir)).lastRun, result.summary);
  const sent = (await readFile(rec.sent(cfg.recordingDir), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(sent.filter(r => r.purpose === 'workflow_graph').length, 5, '4 successes and the timeout, no replay');
  assert.equal(sent.filter(r => r.failed).length, 1);
  assert.equal(result.workflows.length, 4);
});

test('a smaller frame budget pauses before spending tokens, then the original settings can be restored', async () => {
  const cfg = await recoveryCase();
  const failed = await stopAtFourth(cfg);
  const engine = new FakeProvider(fourTasks);
  const providers = { perception: engine, reasoning: engine };
  await assert.rejects(runPipeline({ ...cfg, maxFrames: 20 }, { providers }), /Saved work/);
  assert.equal(engine.calls.length, 0);
  const prior = (await readSession(cfg.recordingDir)).lastRun!;
  assert.equal(prior.resume?.blocked, 'keyframes');
  assert.equal(prior.inputTokens, failed.inputTokens);
  assert.equal(prior.resume?.done, 3);
  await runPipeline(cfg, { providers });
  assert.match(engine.calls[0]!.prompt, /TASK t4:/);
});

test('lost or corrupt task responses require consent, then only missing drafts go to the model', async () => {
  const cfg = await recoveryCase();
  const failed = await stopAtFourth(cfg);
  const cache = join(rec.work(cfg.recordingDir), 'llm-cache');
  for (const name of await readdir(cache)) {
    const file = join(cache, name);
    if (JSON.parse(await readFile(file, 'utf8')).schemaName === 'workflow_graph') {
      await writeFile(file, '{');
      break;
    }
  }
  const engine = new FakeProvider(fourTasks);
  const providers = { perception: engine, reasoning: engine };
  await assert.rejects(runPipeline(cfg, { providers }), /Saved work/);
  assert.equal(engine.calls.length, 0);
  const retry = (await readSession(cfg.recordingDir)).lastRun!;
  assert.equal(retry.resume?.blocked, 'extract');
  assert.equal(retry.inputTokens, failed.inputTokens);
  const result = await runPipeline(cfg, { providers, allowRebuild: true });
  assert.equal(engine.calls.filter(c => c.schemaName === 'workflow_graph').length, 2);
  assert.equal(engine.calls.filter(c => c.schemaName === 'perceive_frames').length, 0);
  assert.equal(result.summary.error, null);
});

test('first failed task cancels the in-flight sibling and never schedules additional requests', async () => {
  const cfg = await recoveryCase();
  let stopped = false;
  let rejectFirst!: () => void;
  const started = new Promise<void>(resolve => { rejectFirst = resolve; });
  const engine = new FakeProvider(async req => {
    if (req.schemaName === 'workflow_graph') {
      if (req.prompt.includes('TASK t1:')) { await started; throw Error('Stalled'); }
      rejectFirst();
      await new Promise<void>(resolve => {
        req.signal!.addEventListener('abort', () => { stopped = true; resolve(); }, { once: true });
      });
    }
    return fourTasks(req);
  });
  await assert.rejects(runPipeline(cfg, { providers: { perception: engine, reasoning: engine } }), /Stalled/);
  assert.equal(stopped, true);
  assert.equal(engine.calls.filter(c => c.schemaName === 'workflow_graph').length, 2);
  assert.equal((await readSession(cfg.recordingDir)).lastRun?.resume?.done, 0);
});

test('a pre-upgrade failed recording reuses the old frame cap and the three validated draft responses', async () => {
  const cfg = await recoveryCase();
  await stopAtFourth(cfg);
  const file = join(rec.work(cfg.recordingDir), 'run.json');
  await writeFile(file, JSON.stringify(cfg));
  const session = await readSession(cfg.recordingDir);
  const { resume: _ignored, ...legacy } = session.lastRun!;
  await writeFile(rec.session(cfg.recordingDir), JSON.stringify({ ...session, lastRun: legacy }));
  const old = (await readSession(cfg.recordingDir)).lastRun;
  assert.equal(old?.resume, null);
  const maxFrames = await legacyFrameLimit(file, 320, old);
  assert.equal(maxFrames, 160);
  assert.equal(await legacyFrameLimit(file, 100, old), 100);
  const worker = new FakeProvider(fourTasks);
  await runPipeline({ ...cfg, maxFrames }, { providers: { perception: worker, reasoning: worker } });
  assert.match(worker.calls[0]!.prompt, /TASK t4:/);
  assert.equal(worker.calls.filter(c => c.schemaName === 'workflow_graph').length, 1);
});

test('missing local screenshot pauses recovery and can be repaired without repeating identical vision requests', async () => {
  const cfg = await recoveryCase();
  await stopAtFourth(cfg);
  const folder = rec.work(cfg.recordingDir);
  const files = JSON.parse(await readFile(join(folder, 'frames.json'), 'utf8'));
  const file = join(folder, files[0].file);
  await rm(file);
  const engine = new FakeProvider(fourTasks);
  const providers = { perception: engine, reasoning: engine };
  await assert.rejects(runPipeline(cfg, { providers }), /Saved work/);
  assert.equal(engine.calls.length, 0);
  assert.equal((await readSession(cfg.recordingDir)).lastRun?.resume?.blocked, 'frames');
  await runPipeline(cfg, { providers, allowRebuild: true });
  assert.ok(existsSync(file));
  assert.equal(engine.calls.filter(c => c.schemaName === 'perceive_frames').length, 0);
  assert.match(engine.calls[0]!.prompt, /TASK t4:/);
});

test('a different engine or changed recording context requires a choice before sending saved screenshots again', async () => {
  const cfg = await recoveryCase();
  await stopAtFourth(cfg);
  const engine = new FakeProvider(fourTasks, { model: 'another-model' });
  await assert.rejects(runPipeline(cfg, { providers: { perception: engine, reasoning: engine } }), /Saved work/);
  assert.equal(engine.calls.length, 0);
  assert.equal((await readSession(cfg.recordingDir)).lastRun?.resume?.blocked, 'perceive');
  await updateSession(cfg.recordingDir, s => { s.notes = 'A new project'; });
  const original = new FakeProvider(fourTasks);
  await assert.rejects(runPipeline(cfg, { providers: { perception: original, reasoning: original } }), /Saved work/);
  assert.equal(original.calls.length, 0);
  assert.equal((await readSession(cfg.recordingDir)).lastRun?.resume?.blocked, 'perceive');
});

test('abrupt worker exit during task four leaves a readable checkpoint for a new process', async () => {
  const cfg = await recoveryCase();
  const failed = await stopAtFourth(cfg);
  const source = `
    import { runPipeline } from './src/core/pipeline/run.ts';
    import { readSession } from './src/core/library.ts';
    import { FakeProvider } from './src/core/llm/fake.ts';
    import { setTimeout as wait } from 'node:timers/promises';
    const cfg = JSON.parse(process.argv[1]);
    const fake = new FakeProvider(async req => {
      if (req.schemaName !== 'workflow_graph' || !req.prompt.includes('TASK t4:')) throw Error('replayed a completed task');
      for (let i = 0; i < 100; i++) {
        const s = (await readSession(cfg.recordingDir)).lastRun;
        if (s?.finishedAt === null && s.resume?.done === 3 && s.resume?.attempts === 2) process.exit(78);
        await wait(20);
      }
      throw Error('missing in-flight checkpoint');
    });
    await runPipeline(cfg, {providers:{perception:fake,reasoning:fake}});
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, JSON.stringify(cfg)], {
    cwd: join(import.meta.dirname, '..'), timeout: 10000, encoding: 'utf8',
  });
  assert.equal(child.status, 78, child.stderr);
  const interrupted = await readSession(cfg.recordingDir);
  assert.equal(interrupted.status, 'processing');
  assert.equal(interrupted.lastRun?.calls, failed.calls);
  assert.equal(interrupted.lastRun?.resume?.done, 3);
  const final = new FakeProvider(fourTasks);
  const result = await runPipeline(cfg, {providers:{perception:final,reasoning:final}});
  assert.match(final.calls[0]!.prompt, /TASK t4:/);
  assert.equal(result.summary.resume?.attempts, 3);
  assert.equal(result.summary.inputTokens, failed.inputTokens + 100 * final.calls.length);
});

test('stopping a second resume during draft lookup preserves completed tasks and protects missing work', async () => {
  const cfg = await recoveryCase();
  const original = await stopAtFourth(cfg);
  const engine = new FakeProvider(fourTasks);
  const providers = { perception: engine, reasoning: engine };
  const stop = new AbortController();
  await assert.rejects(runPipeline(cfg, { providers, signal: stop.signal, emit: e => {
    if (e.type === 'stage' && e.stage === 'extract' && e.status === 'start') stop.abort();
  } }), isCancelled);
  const saved = (await readSession(cfg.recordingDir)).lastRun!;
  assert.equal(saved.resume?.done, 3);
  assert.equal(saved.resume.total, 4);
  assert.equal(saved.inputTokens, original.inputTokens);
  const cache = join(rec.work(cfg.recordingDir), 'llm-cache');
  for (const name of await readdir(cache)) {
    const file = join(cache, name);
    if (JSON.parse(await readFile(file, 'utf8')).schemaName === 'workflow_graph') {
      await rm(file);
      break;
    }
  }
  await assert.rejects(runPipeline(cfg, { providers }), /Saved work/);
  assert.equal(engine.calls.length, 0);
});

test('an altered but parseable segmentation cannot silently drop saved tasks on resume', async () => {
  const cfg = await recoveryCase();
  await stopAtFourth(cfg);
  const file = join(rec.work(cfg.recordingDir), 'segment.json');
  const saved = await readFile(file, 'utf8');
  await writeFile(file, JSON.stringify({ ...JSON.parse(saved), tasks: [] }));
  const engine = new FakeProvider(fourTasks);
  const providers = { perception: engine, reasoning: engine };
  await assert.rejects(runPipeline(cfg, { providers }), /Saved work/);
  assert.equal((await readSession(cfg.recordingDir)).lastRun?.resume?.blocked, 'segment');
  assert.equal(engine.calls.length, 0);
  await writeFile(file, saved);
  assert.equal((await runPipeline(cfg, { providers })).workflows.length, 4);
});
