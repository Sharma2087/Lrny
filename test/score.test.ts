// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Fixture scorer: a hand-written perfect pack scores 100, and each kind of defect loses exactly its points.
// Also checks the fixture plan (11 clicks on the video clock, no typed characters), the Teams VTT and the stereo mix.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TimelineEvent, Workflow, type Evidence, type Workflow as WorkflowT, type WorkflowNode } from '../src/core/schemas.ts';
import { channelLevel, mixTracks } from '../scripts/fixture/audio.ts';
import { buildGroundTruth } from '../scripts/fixture/ground-truth.ts';
import { buildPlan, LINES, stateAt, TARGETS, type Positions, type TargetId } from '../scripts/fixture/scenario.ts';
import { formatReport, matchTerms, norm, scorePack, termHit, type CategoryId, type ScoreReport } from '../scripts/fixture/score-lib.ts';
import { formatVtt, splitUtterance, toCues } from '../scripts/fixture/vtt.ts';

const durations = Object.fromEntries(LINES.map((l) => [l.id, 0.8 + l.text.length / 14]));
const positions: Positions = Object.fromEntries(Object.keys(TARGETS).map((k, i) => [k, { x: 100 + i * 50, y: 120 + i * 30, w: 60, h: 24 }])) as Positions;
const plan = buildPlan(durations, positions);
const truth = buildGroundTruth(plan, ['ERROR container "integration-tests" was OOMKilled (exit code 137)', 'Failed 3 of the last 20 runs']);
const line = (id: string) => LINES.find((l) => l.id === id)?.text ?? '';
const clickT = (n: number) => plan.clicks[n - 1]?.t ?? 0;

const ev = (kind: Evidence['kind'], o: Partial<Evidence> = {}): Evidence => ({
  kind,
  grade: 'high',
  t: null,
  frameId: null,
  clickId: null,
  qaId: null,
  quote: null,
  recordingId: 'rec',
  ...o,
});
const click = (n: number, frame: string) => ev('click', { t: clickT(n), clickId: `c${n}`, frameId: frame });
const speech = (id: string, quote = line(id)) => ev('speech', { t: plan.lines.find((l) => l.id === id)?.start ?? 0, quote });

function node(id: string, type: WorkflowNode['type'], title: string, o: Partial<WorkflowNode> & { label?: string } = {}): WorkflowNode {
  const { label, ...rest } = o;
  return {
    id,
    type,
    title,
    detail: null,
    app: null,
    screen: null,
    serviceUse: null,
    surfaces: null,
    serviceAlternatives: null,
    target: label ? { label, role: null } : null,
    action: label ? 'click' : null,
    value: null,
    example: null,
    why: null,
    expect: null,
    question: null,
    evidence: [],
    confidence: 0.9,
    support: 1,
    confirmed: false,
    ...rest,
  };
}

function perfect(): WorkflowT {
  const TS = 'Teamspace';
  const BB = 'BuildBoard';
  const nodes: WorkflowNode[] = [
    node('s', 'start', 'Start'),
    node('n1', 'action', 'Open the **#build-alerts** channel', { app: TS, label: '#build-alerts', evidence: [click(1, 'f001'), speech('m-channel')] }),
    node('n2', 'action', 'Click the alert **Build #1842 failed on main**', { app: TS, label: 'Build #1842 failed on main', expect: 'The build opens in BuildBoard.', evidence: [click(2, 'f003')] }),
    node('n3', 'action', 'Open the **Logs** tab', {
      app: BB,
      label: 'Logs',
      expect: 'The log ends with: container "integration-tests" was OOMKilled (exit code 137).',
      why: 'Confirm OOMKilled before treating this as memory exhaustion. Exit code 137 alone is insufficient.',
      evidence: [click(3, 'f005'), speech('m-oom', "Exit code 137 alone doesn't prove the container ran out of memory")],
    }),
    node('d1', 'decision', 'Out of memory or timeout?', { question: 'Did the job run out of memory (OOMKilled, exit code 137) or time out?', evidence: [speech('a-timeout')] }),
    node('n4', 'action', 'Open the **Settings** tab', { app: BB, label: 'Settings', evidence: [click(5, 'f012')] }),
    node('n5', 'action', 'Set **Memory limit (MB)** to {{memory_limit_mb}}', {
      app: BB,
      label: 'Memory limit (MB)',
      action: 'type',
      value: '{{memory_limit_mb}}',
      example: '4096',
      why: '4096 is what the team uses for the integration suite.',
      evidence: [click(6, 'f013'), speech('m-memory')],
    }),
    node('n6', 'action', 'Click **Save**', { app: BB, label: 'Save', expect: 'A Saved message appears.', evidence: [click(7, 'f015')] }),
    node('n7', 'action', 'Click **Re-run**', { app: BB, label: 'Re-run', expect: 'The build starts again as attempt 2.', evidence: [click(8, 'f017')] }),
    node('n8', 'check', 'Open the **Summary** tab and wait until the build shows Passed', { app: BB, label: 'Summary', expect: 'All jobs passed.', evidence: [click(9, 'f018'), speech('m-passed')] }),
    node('n9', 'action', 'Click **Reply** under the alert in #build-alerts and write {{reply}}', { app: TS, label: 'Reply', evidence: [click(10, 'f020')] }),
    node('n10', 'action', 'Click **Send**', { app: TS, label: 'Send', expect: 'Your reply appears in the thread.', evidence: [click(11, 'f022')] }),
    node('e', 'end', 'Done'),
    node('pause', 'end', 'Ask the job owner'),
    node('t1', 'action', 'Open the **Tests** tab', { app: BB, label: 'Tests', expect: 'A timed-out test shows on its row.', evidence: [click(4, 'f008'), speech('m-tests')] }),
    node('d2', 'decision', 'Is the test flaky?', { question: 'Does the test carry the Flaky badge?', evidence: [speech('m-flaky')] }),
    node('t2', 'action', 'Click **Quarantine** on the test', { app: BB, label: 'Quarantine', evidence: [ev('screen', { t: 50, frameId: 'f010' }), speech('m-flaky')] }),
    node('t3', 'action', 'Click **Assign to team** to hand it to the owning team', { app: BB, label: 'Assign to team', evidence: [ev('screen', { t: 54, frameId: 'f011' }), speech('m-assign')] }),
  ];
  const chain = (ids: string[]) => ids.slice(1).map((to, i) => ({ from: ids[i] as string, to, label: null as string | null }));
  const edges = [
    ...chain(['s', 'n1', 'n2', 'n3', 'd1']),
    { from: 'd1', to: 'n4', label: 'OOMKilled (exit code 137)' },
    ...chain(['n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'e']),
    { from: 'd1', to: 't1', label: 'Timeout' },
    { from: 'd1', to: 'pause', label: 'Cause unclear' },
    { from: 't1', to: 'd2', label: null },
    { from: 'd2', to: 't2', label: 'Flaky' },
    { from: 'd2', to: 't3', label: 'Not flaky' },
    { from: 't2', to: 'e', label: null },
    { from: 't3', to: 'e', label: null },
  ].map((e, i) => ({ id: `e${i + 1}`, ...e }));
  return {
    schema: 'visuallearner/workflow@1',
    slug: 'triage-a-failed-ci-build',
    title: 'Triage a failed CI build',
    summary: 'Find why a build failed and fix an out-of-memory job.',
    goal: 'Get main green again.',
    whenToUse: ['A CI Bot alert says "Build #1842 failed on main"'],
    status: 'draft',
    version: 1,
    createdAt: '2026-10-20T18:00:00.000Z',
    updatedAt: '2026-10-20T18:00:00.000Z',
    approvedAt: null,
    apps: ['Teamspace', 'BuildBoard'],
    parameters: [
      { name: 'memory_limit_mb', description: 'New memory limit', examples: ['4096'] },
      { name: 'reply', description: 'What caused the failure and what you changed', examples: [] },
    ],
    rules: ['4096 is approved for this test suite only. Ask the owner before changing any other limit.'],
    nodes,
    edges,
    knowledge: [
      {
        id: 'k1',
        kind: 'qa',
        text: 'A timeout is handled from the Tests tab.',
        question: "What if it's not memory but a timeout?",
        answer: 'Open the Tests tab. If the test is flaky, quarantine it; otherwise assign it to the owning team.',
        asker: 'Alex Rivera',
        answerer: 'Maya Chen',
        t: plan.lines.find((l) => l.id === 'a-timeout')?.start ?? null,
        nodeIds: ['d1', 't1', 't2', 't3'],
        quote: line('a-timeout'),
        recordingId: 'rec',
      },
    ],
    sources: [{ recordingId: 'rec', title: 'Triage a failed build', taskId: 't1', start: 0, end: plan.durationSec, mode: 'shown' }],
  };
}

const FRAMES = Array.from({ length: 30 }, (_, i) => `f${String(i).padStart(3, '0')}.jpg`).concat(['f005-zoom.jpg']);
const SKILL = `---
name: triage-a-failed-ci-build
description: Triage a failed CI build from a build alert.
---
# Triage a failed CI build

Draft – not yet reviewed

## Rules
## When to use
## Parameters
## Steps
## Flow
## Tips
## Q&A
Alex asked; Maya answered.
## Resources
`;

const score = (w: WorkflowT, frames: string[] | null = FRAMES): ScoreReport => scorePack({ workflow: w, skillMd: SKILL, frameFiles: frames }, truth);
const cat = (r: ScoreReport, id: CategoryId) => r.categories.find((c) => c.id === id)?.points;
const edit = (f: (w: WorkflowT) => void) => {
  const w = perfect();
  f(w);
  return w;
};
const drop = (w: WorkflowT, ids: string[]) => {
  w.nodes = w.nodes.filter((n) => !ids.includes(n.id));
  w.edges = w.edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to));
};
const byId = (w: WorkflowT, id: string) => w.nodes.find((n) => n.id === id) as WorkflowNode;

test('the hand-written perfect pack is a valid workflow and scores 100', () => {
  const w = perfect();
  assert.equal(Workflow.safeParse(w).success, true);
  const r = score(w);
  assert.equal(r.total, 100, formatReport(r));
  assert.deepEqual(
    r.categories.map((c) => [c.id, c.points]),
    [['main', 40], ['branch', 15], ['decisions', 10], ['qa', 15], ['evidence', 20]],
  );
  assert.ok(r.packChecks.every((c) => c.ok), JSON.stringify(r.packChecks.filter((c) => !c.ok)));
  assert.ok(r.expectations.every((c) => c.ok), JSON.stringify(r.expectations.filter((c) => !c.ok)));
});

test('a missing stop or a fallback leading to changes cannot earn full decision credit', () => {
  const absent = edit(w => drop(w, ['pause']));
  assert.equal(cat(score(absent), 'decisions'), 5);
  const unsafe = edit(w => { w.edges.find(e => e.to === 'pause')!.to = 'n4'; });
  assert.equal(cat(score(unsafe), 'decisions'), 5);
  const generic = edit(w => { byId(w, 'pause').title = 'Done'; });
  assert.equal(cat(score(generic), 'decisions'), 5);
});

test('asking the job owner on an unknown cause cannot stand in for assigning a timed-out test', () => {
  const w = perfect();
  w.nodes.push(node('ask', 'action', 'Ask the job owner to confirm the failure reason', { action: 'read' }));
  w.edges.find(e => e.to === 'pause')!.to = 'ask';
  w.edges.push({ id: 'ask-owner', from: 'ask', to: 'pause', label: null });
  const decisions = score(w).categories.find(c => c.id === 'decisions')!.items;
  assert.match(decisions.find(i => i.id === 'flaky')!.detail, /^d2 /);
  drop(w, ['d2', 't3']);
  w.edges.push({ id: 'only', from: 't1', to: 't2', label: null });
  const report = score(w);
  assert.equal(cat(report, 'decisions'), 5);
  assert.equal(report.categories.find(c => c.id === 'branch')!.items.find(i => i.id === 'assign')!.ok, false);
});

test('a single decision cannot satisfy both the cause and flaky checks', () => {
  const w = edit(w => {
    drop(w, ['d2']);
    w.edges.push({ id: 'q', from: 't1', to: 't2', label: null }, { id: 'a', from: 'd1', to: 't3', label: 'Assign' });
  });
  assert.equal(cat(score(w), 'decisions'), 5);
});

test('a missing flaky sub-branch loses the quarantine/assign steps and the flaky decision', () => {
  const w = edit((w) => {
    drop(w, ['d2', 't2', 't3']);
    w.edges.push({ id: 'x1', from: 't1', to: 'e', label: null });
  });
  const r = score(w);
  assert.equal(cat(r, 'branch'), 5);
  assert.equal(cat(r, 'decisions'), 5);
  assert.equal(r.total, 85);
});

test('a missing timeout branch loses the branch, both decisions and the Q&A link', () => {
  const w = edit((w) => {
    drop(w, ['d1', 't1', 'd2', 't2', 't3']);
    w.edges.push({ id: 'x1', from: 'n3', to: 'n4', label: null });
  });
  const r = score(w);
  assert.equal(cat(r, 'branch'), 0);
  assert.equal(cat(r, 'decisions'), 0);
  assert.equal(cat(r, 'qa'), 13);
  assert.equal(cat(r, 'main'), 40);
  assert.equal(r.total, 73);
});

test('steps folded into one combined node do not count as a flaky decision', () => {
  const w = edit((w) => {
    drop(w, ['d2', 't3']);
    byId(w, 't2').title = 'If the test is flaky, click **Quarantine**; otherwise assign it to the owning team';
    w.edges.push({ id: 'x1', from: 't1', to: 't2', label: null });
  });
  const r = score(w);
  assert.equal(cat(r, 'branch'), 5);
  assert.equal(cat(r, 'decisions'), 5);
});

test('swapped asker and answerer lose 8 of the 15 Q&A points', () => {
  const w = edit((w) => {
    const k = w.knowledge[0];
    if (k) [k.asker, k.answerer] = [k.answerer, k.asker];
  });
  const r = score(w);
  assert.equal(cat(r, 'qa'), 7);
  assert.equal(r.total, 92);
});

test('a generic asker ("them") loses the asker points only', () => {
  const w = edit((w) => {
    const k = w.knowledge[0];
    if (k) k.asker = 'them';
  });
  assert.equal(cat(score(w), 'qa'), 11);
});

test('out-of-order steps lose one step (5 points)', () => {
  const w = edit((w) => {
    w.edges = w.edges.filter((e) => !['n4', 'n5', 'n6'].includes(e.from));
    w.edges.push({ id: 'x1', from: 'n4', to: 'n6', label: null }, { id: 'x2', from: 'n6', to: 'n5', label: null }, { id: 'x3', from: 'n5', to: 'n7', label: null });
  });
  const r = score(w);
  assert.equal(cat(r, 'main'), 35);
  assert.equal(r.total, 95);
  const item = r.categories[0]?.items.find((i) => !i.ok);
  assert.match(item?.detail ?? '', /out of order/);
});

test('a missing main step and a logs step without the OOM check nearby each lose 5', () => {
  const w = edit((w) => {
    drop(w, ['n7']);
    w.edges.push({ id: 'x1', from: 'n6', to: 'n8', label: null });
    const n3 = byId(w, 'n3');
    n3.expect = 'The log opens.';
    n3.why = null;
    byId(w, 'd1').question = 'Which kind of failure is it?';
    byId(w, 'd1').title = 'Which kind of failure?';
    const e = w.edges.find((x) => x.from === 'd1' && x.to === 'n4');
    if (e) e.label = 'Memory';
  });
  const r = score(w);
  assert.equal(cat(r, 'main'), 30, formatReport(r));
});

test('evidence gaps lose the matching share of the evidence points', () => {
  const w = edit((w) => {
    byId(w, 'n4').evidence = [];
    byId(w, 'n6').evidence = [ev('click', { t: clickT(7), clickId: 'c7' })];
  });
  const r = score(w);
  const steps = w.nodes.filter((n) => n.type === 'action' || n.type === 'check').length;
  const expected = Math.round((8 * ((steps - 1) / steps) + 6 * ((steps - 2) / steps) + 6) * 10) / 10;
  assert.equal(cat(r, 'evidence'), expected);
  assert.equal(r.total, Math.round((80 + expected) * 10) / 10);
});

test('invented labels, quotes, click ids, missing frames and small-talk steps are caught', () => {
  const w = edit((w) => {
    const n6 = byId(w, 'n6');
    n6.target = { label: 'Apply changes', role: null };
    n6.evidence.push(speech('m-save', 'restart the kubernetes cluster before deploying'), ev('click', { clickId: 'c99', t: 9999 }));
    byId(w, 'n7').evidence[0] = click(8, 'f999');
    w.nodes.splice(1, 0, node('chat', 'action', 'Ask whether everyone can see your screen', { evidence: [speech('m-hello')] }));
    w.edges = w.edges.filter((e) => e.from !== 's');
    w.edges.push({ id: 'x1', from: 's', to: 'chat', label: null }, { id: 'x2', from: 'chat', to: 'n1', label: null });
  });
  const r = score(w);
  const items = Object.fromEntries((r.categories.find((c) => c.id === 'evidence')?.items ?? []).map((i) => [i.id, i]));
  assert.equal(items['frames-exist']?.ok, false);
  assert.equal(items['labels']?.ok, false);
  assert.equal(items['grounded']?.ok, false);
  assert.match(items['grounded']?.detail ?? '', /small talk/);
  assert.match(items['grounded']?.detail ?? '', /c99/);
  assert.match(items['grounded']?.detail ?? '', /kubernetes/);
  assert.ok((cat(r, 'evidence') ?? 20) < 20);
  assert.equal(cat(r, 'main'), 40);
});

test('an unlabelled decision edge costs that decision', () => {
  const w = edit((w) => {
    const e = w.edges.find((x) => x.from === 'd2' && x.to === 't3');
    if (e) e.label = '';
  });
  assert.equal(cat(score(w), 'decisions'), 5);
});

test('a pack with no frames folder loses the frame-existence points', () => {
  const r = score(perfect(), null);
  assert.equal(cat(r, 'evidence'), 18);
});

test('the score survives a malformed workflow.json', () => {
  const r = scorePack({ workflow: { nodes: 'x', edges: [{}], knowledge: null }, skillMd: null, frameFiles: null }, truth);
  assert.equal(r.total, 0);
  assert.equal(r.packChecks.find((c) => c.id === 'schema')?.ok, false);
  assert.equal(r.packChecks.find((c) => c.id === 'skill-md')?.ok, false);
});

test('terms match whole words, phrases and * prefixes', () => {
  assert.equal(norm('Click **Re-run** on #build-alerts'), ' click re run on build alerts ');
  assert.ok(termHit(norm('Open the Logs tab'), 'logs'));
  assert.ok(!termHit(norm('Open the login page'), 'log'));
  assert.ok(termHit(norm('It was OOMKilled'), 'oom*'));
  assert.ok(matchTerms('Set Memory limit (MB) to 4096', [['memory'], ['4096', '4 096']]));
  assert.ok(!matchTerms('Set Memory limit (MB)', [['memory'], ['4096']]));
});

test('the plan logs exactly 11 clicks on the video clock and never stores typed characters', () => {
  const clicks = plan.timeline.filter((e) => e.type === 'click');
  assert.equal(clicks.length, 11);
  for (const e of plan.timeline) assert.equal(TimelineEvent.safeParse(e).success, true, JSON.stringify(e));
  for (let i = 1; i < clicks.length; i++) assert.ok((clicks[i]?.t ?? 0) > (clicks[i - 1]?.t ?? 0));
  assert.ok(clicks.every((c) => c.t > 0 && c.t < plan.durationSec - 1));
  assert.deepEqual(
    clicks.map((c) => (c.type === 'click' ? c.control?.name : null)),
    ['#build-alerts', 'Build #1842 failed on main', 'Logs', 'Tests', 'Settings', 'Memory limit (MB)', 'Save', 'Re-run', 'Summary', 'Reply', 'Send'],
  );
  const apps = plan.timeline.filter((e) => e.type === 'focus').map((e) => (e.type === 'focus' ? e.app : null));
  assert.deepEqual(apps, ['Teamspace', 'Teamspace', 'BuildBoard', 'Teamspace']);
  const typing = plan.timeline.filter((e) => e.type === 'typing');
  assert.deepEqual(
    typing.map((e) => Object.keys(e).sort()),
    typing.map(() => ['app', 'chars', 'durationSec', 't', 'type']),
  );
  assert.deepEqual(plan.timeline.filter((e) => e.type === 'key').map((e) => (e.type === 'key' ? e.combo : '')), ['Cmd+A', 'Cmd+Tab']);
  assert.deepEqual(truth.clicks.map((c) => c.step), ['open-build', 'open-build', 'logs', 'tests', 'settings', 'memory', 'save', 'rerun', 'passed', 'reply', 'reply']);
});

test('speech never overlaps and the cursor reaches each click target', () => {
  for (let i = 1; i < plan.lines.length; i++) assert.ok((plan.lines[i]?.start ?? 0) >= (plan.lines[i - 1]?.end ?? 0));
  for (const c of plan.clicks) {
    const r = positions[c.target as TargetId];
    const s = stateAt(plan, c.t);
    assert.ok(r && s.cursor.x >= r.x && s.cursor.x <= r.x + r.w && s.cursor.y >= r.y && s.cursor.y <= r.y + r.h, c.target);
    assert.ok(stateAt(plan, c.t + 0.1).ripple);
  }
  assert.equal(stateAt(plan, clickT(2) - 0.1).app, 'teamspace');
  assert.equal(stateAt(plan, clickT(2) + 1).app, 'buildboard');
  assert.equal(stateAt(plan, plan.passedAt + 0.1).bb.status, 'passed');
  assert.equal(stateAt(plan, clickT(7) + 1).bb.memory, '4096');
});

test('the meeting VTT uses Teams voice tags and continuation cues', () => {
  const cues = toCues(plan.lines.map((l) => ({ speaker: l.speaker === 'maya' ? 'Maya Chen' : 'Alex Rivera', start: l.start, end: l.end, text: l.text })));
  const vtt = formatVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt, /<v Alex Rivera>What if it's not memory but a timeout\?<\/v>/);
  assert.match(vtt, /^[0-9a-f-]{36}\/\d+-1$/m);
  assert.ok(cues.length > plan.lines.length);
  const parts = splitUtterance({ speaker: 'Maya Chen', start: 10, end: 22, text: 'One thing. Another thing here. And a third one to finish.' });
  assert.ok(parts.length >= 2);
  assert.equal(parts[0]?.start, 10);
  assert.equal(parts.at(-1)?.end, 22);
});

test('the live mix keeps Maya on the left and Alex on the right; the meeting mix has both on both', () => {
  const tone = (n: number) => Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 7) * 12000));
  const { stereo, mixed } = mixTracks([
    { start: 0.1, pcm: tone(4800), channel: 'left' },
    { start: 0.4, pcm: tone(4800), channel: 'right' },
  ], 0.6);
  assert.ok(channelLevel(stereo, 0, 0.1, 0.2) > -20 && channelLevel(stereo, 1, 0.1, 0.2) < -60);
  assert.ok(channelLevel(stereo, 1, 0.4, 0.5) > -20 && channelLevel(stereo, 0, 0.4, 0.5) < -60);
  assert.equal(channelLevel(mixed, 0, 0, 0.6).toFixed(3), channelLevel(mixed, 1, 0, 0.6).toFixed(3));
});
