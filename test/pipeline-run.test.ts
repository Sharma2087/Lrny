// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { encodeFixture } from '../scripts/fixture/encoder.ts';
// End-to-end pipeline run on a tiny generated video with fake engines: every stage runs, the pack is written, a
// rerun is fully cached, and a cancelled run resumes from its finished stages.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createRecording, readSession, readWorkflow, updateSession, writeWorkflowJson } from '../src/core/library.ts';
import { createProject, readProject } from '../src/core/projects.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import type { GenerateRequest } from '../src/core/llm/types.ts';
import { rec } from '../src/core/paths.ts';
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
