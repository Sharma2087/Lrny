// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Tests for the pure review edits in src/core/review.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankNode, confidenceOf, structure, validateGraph } from '../src/core/graph.ts';
import {
  approveWorkflow,
  blockingIssues,
  canApprove,
  confirmNode,
  deleteNode,
  deletionImpact,
  issues,
  issuesByNode,
  unconfirmNode,
  updateEdgeLabel,
  updateNode,
} from '../src/core/review.ts';
import { WORKFLOW_SCHEMA, type Evidence, type Workflow, type WorkflowEdge, type WorkflowNode } from '../src/core/schemas.ts';

const T0 = '2026-10-01T10:00:00.000Z';
const NOW = new Date('2026-10-21T09:30:00.000Z');

function ev(kind: Evidence['kind'], grade: Evidence['grade']): Evidence {
  return { kind, grade, t: 1, frameId: null, clickId: null, qaId: null, quote: null, recordingId: 'r1' };
}

function node(id: string, type: WorkflowNode['type'], title: string, evidence: Evidence[] = []): WorkflowNode {
  const n = blankNode(id, type, title);
  n.evidence = evidence;
  n.confidence = type === 'start' || type === 'end' ? 1 : confidenceOf(evidence);
  return n;
}

function edge(id: string, from: string, to: string, label: string | null = null): WorkflowEdge {
  return { id, from, to, label };
}

/**
 * start → open → logs → d1 "Memory or timeout?"
 *   OOMKilled → settings → save ─┐
 *   Timeout   → tests → d2 "Flaky?" ─ Flaky → quarantine ─┐
 *                                  └ Not flaky → assign ──┤
 *                                                         └→ reply → end
 */
function fixture(): Workflow {
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'triage-a-failed-build',
    title: 'Triage a failed build',
    summary: 'Find why a build failed and fix it.',
    goal: 'Get the build green again.',
    whenToUse: ['A build failed'],
    status: 'draft',
    version: 3,
    createdAt: T0,
    updatedAt: T0,
    approvedAt: null,
    apps: ['Teamspace', 'BuildBoard'],
    parameters: [{ name: 'memory_limit', description: 'Memory limit in MB', examples: ['4096'] }],
    rules: [],
    nodes: [
      node('start', 'start', 'Start'),
      node('open', 'action', 'Open the alert', [ev('click', 'high')]),
      node('logs', 'action', 'Open the **Logs** tab', [ev('click', 'high'), ev('screen', 'high')]),
      node('d1', 'decision', 'Memory or timeout?', [ev('speech', 'high')]),
      node('settings', 'action', 'Set **Memory limit (MB)** to {{memory_limit}}', [ev('click', 'high')]),
      node('save', 'action', 'Click **Save**', [ev('click', 'high')]),
      node('tests', 'action', 'Open the **Tests** tab', [ev('speech', 'medium')]),
      node('d2', 'decision', 'Is the test flaky?', [ev('qa', 'medium')]),
      node('quarantine', 'action', 'Click **Quarantine**', [ev('speech', 'low')]),
      node('assign', 'action', 'Assign it to the owning team', [ev('speech', 'medium')]),
      node('reply', 'action', 'Reply in **#builds**', [ev('click', 'medium')]),
      node('end', 'end', 'Done'),
    ],
    edges: [
      edge('e1', 'start', 'open'),
      edge('e2', 'open', 'logs'),
      edge('e3', 'logs', 'd1'),
      edge('e4', 'd1', 'settings', 'OOMKilled'),
      edge('e5', 'settings', 'save'),
      edge('e6', 'save', 'reply'),
      edge('e7', 'd1', 'tests', 'Timeout'),
      edge('e8', 'tests', 'd2'),
      edge('e9', 'd2', 'quarantine', 'Flaky'),
      edge('e10', 'd2', 'assign', 'Not flaky'),
      edge('e11', 'quarantine', 'reply'),
      edge('e12', 'assign', 'reply'),
      edge('e13', 'reply', 'end'),
    ],
    knowledge: [
      {
        id: 'k1',
        kind: 'qa',
        text: 'Timeouts: check the Tests tab.',
        question: "What if it's not memory but a timeout?",
        answer: 'Open the Tests tab; quarantine it if flaky, otherwise assign it.',
        asker: 'Alex',
        answerer: 'Maya',
        t: 95,
        nodeIds: ['d1', 'tests', 'd2', 'quarantine', 'assign'],
        quote: null,
        recordingId: 'r1',
      },
      {
        id: 'k2',
        kind: 'tip',
        text: 'Exit code 137 means out of memory.',
        question: null,
        answer: null,
        asker: null,
        answerer: null,
        t: 40,
        nodeIds: ['logs', 'settings'],
        quote: null,
        recordingId: 'r1',
      },
    ],
    sources: [],
  };
}

const ids = (wf: Workflow) => wf.nodes.map((n) => n.id);
const findEdge = (wf: Workflow, from: string, to: string) => wf.edges.filter((e) => e.from === from && e.to === to);

test('the fixture is a valid graph', () => {
  assert.deepEqual(issues(fixture()), []);
  assert.deepEqual(issues(fixture()), validateGraph(fixture()));
  assert.equal(canApprove(fixture()), true);
});

test('updateNode edits fields, touches the workflow and never mutates', () => {
  const wf = fixture();
  const snapshot = structuredClone(wf);
  const next = updateNode(
    wf,
    'settings',
    { title: '  Set the memory limit  ', target: { label: 'Memory limit (MB)', role: 'text field' }, value: '{{memory_limit}}', example: '4096', why: 'The job ran out of memory.', expect: 'The field shows 4096.' },
    NOW,
  );
  assert.deepEqual(wf, snapshot);
  assert.notEqual(next, wf);
  const n = next.nodes.find((x) => x.id === 'settings');
  assert.equal(n?.title, 'Set the memory limit');
  assert.deepEqual(n?.target, { label: 'Memory limit (MB)', role: 'text field' });
  assert.equal(n?.value, '{{memory_limit}}');
  assert.equal(n?.example, '4096');
  assert.equal(n?.why, 'The job ran out of memory.');
  assert.equal(n?.expect, 'The field shows 4096.');
  assert.equal(next.version, 4);
  assert.equal(next.updatedAt, NOW.toISOString());
  assert.equal(next.nodes.find((x) => x.id === 'open'), wf.nodes.find((x) => x.id === 'open'));
});

test('updateNode cleans text: blank → null, blank title ignored, partial target merge', () => {
  let wf = updateNode(fixture(), 'save', { target: { label: 'Save', role: 'button' }, detail: 'x', app: 'BuildBoard', screen: 'Settings', question: null }, NOW);
  wf = updateNode(wf, 'save', { title: '   ', detail: '   ', target: { role: '  ' } }, NOW);
  const n = wf.nodes.find((x) => x.id === 'save');
  assert.equal(n?.title, 'Click **Save**');
  assert.equal(n?.detail, null);
  assert.deepEqual(n?.target, { label: 'Save', role: null });
  assert.equal(n?.app, 'BuildBoard');
  assert.equal(n?.screen, 'Settings');
  wf = updateNode(wf, 'save', { target: { label: '' } }, NOW);
  assert.equal(wf.nodes.find((x) => x.id === 'save')?.target, null);
  const cleared = updateNode(updateNode(wf, 'save', { target: { label: 'Save' } }), 'save', { target: null });
  assert.equal(cleared.nodes.find((x) => x.id === 'save')?.target, null);
});

test('updateNode returns the same object when nothing changes or the step is unknown', () => {
  const wf = fixture();
  assert.equal(updateNode(wf, 'save', { title: 'Click **Save**', why: '' }), wf);
  assert.equal(updateNode(wf, 'nope', { title: 'x' }), wf);
  assert.equal(updateNode(wf, 'save', {}), wf);
});

test('updateEdgeLabel sets branch conditions and validation follows live', () => {
  const wf = fixture();
  const next = updateEdgeLabel(wf, 'e7', '  Timed out  ', NOW);
  assert.equal(next.edges.find((e) => e.id === 'e7')?.label, 'Timed out');
  assert.equal(wf.edges.find((e) => e.id === 'e7')?.label, 'Timeout');
  assert.equal(next.version, wf.version + 1);
  assert.equal(updateEdgeLabel(next, 'e7', 'Timed out'), next);
  assert.equal(updateEdgeLabel(wf, 'missing', 'x'), wf);

  const blank = updateEdgeLabel(wf, 'e7', '   ', NOW);
  assert.equal(blank.edges.find((e) => e.id === 'e7')?.label, null);
  const found = issues(blank);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.code, 'decision-unlabelled');
  assert.equal(found[0]?.edgeId, 'e7');
  assert.equal(canApprove(blank), false);
  assert.deepEqual(issuesByNode(blank).get('d1')?.map((i) => i.code), ['decision-unlabelled']);
});

test('deleteNode reconnects a plain step and keeps the incoming edge id', () => {
  const wf = fixture();
  const snapshot = structuredClone(wf);
  const next = deleteNode(wf, 'logs', NOW);
  assert.deepEqual(wf, snapshot);
  assert.ok(!ids(next).includes('logs'));
  assert.deepEqual(findEdge(next, 'open', 'd1').map((e) => e.id), ['e2']);
  assert.equal(next.edges.filter((e) => e.from === 'logs' || e.to === 'logs').length, 0);
  assert.deepEqual(next.knowledge.find((k) => k.id === 'k2')?.nodeIds, ['settings']);
  assert.equal(next.version, wf.version + 1);
  assert.deepEqual(issues(next), []);
});

test('deleteNode keeps the branch condition of the incoming edge', () => {
  const next = deleteNode(fixture(), 'tests', NOW);
  const e = findEdge(next, 'd1', 'd2');
  assert.equal(e.length, 1);
  assert.equal(e[0]?.label, 'Timeout');
  assert.equal(e[0]?.id, 'e7');
  assert.deepEqual(issues(next), []);

  // The first step of a branch going away leaves the condition pointing at the join.
  const settingsGone = deleteNode(deleteNode(fixture(), 'settings'), 'save');
  assert.deepEqual(findEdge(settingsGone, 'd1', 'reply').map((x) => x.label), ['OOMKilled']);
  assert.deepEqual(issues(settingsGone), []);
  const top = structure(settingsGone).find((i) => i.kind === 'decision');
  assert.ok(top && top.kind === 'decision');
  assert.deepEqual(top.branches.map((b) => [b.label, b.items.length]), [['OOMKilled', 0], ['Timeout', 2]]);
});

test('deleting a decision keeps its first branch and drops steps only in the others', () => {
  const wf = fixture();
  const next = deleteNode(wf, 'd1', NOW);
  assert.deepEqual(ids(next), ['start', 'open', 'logs', 'settings', 'save', 'reply', 'end']);
  const e = findEdge(next, 'logs', 'settings');
  assert.equal(e.length, 1);
  assert.equal(e[0]?.id, 'e3');
  assert.equal(e[0]?.label, null);
  assert.ok(next.edges.every((x) => ids(next).includes(x.from) && ids(next).includes(x.to)));
  assert.deepEqual(next.knowledge.find((k) => k.id === 'k1')?.nodeIds, []);
  assert.deepEqual(issues(next), []);

  const impact = deletionImpact(wf, 'd1');
  assert.deepEqual(impact.removed.map((n) => n.id), ['d1', 'tests', 'd2', 'quarantine', 'assign']);
  assert.equal(impact.keptBranch, 'OOMKilled');
});

test('deleting a nested decision reconnects with the outer branch label', () => {
  const next = deleteNode(fixture(), 'd2', NOW);
  assert.deepEqual(findEdge(next, 'tests', 'quarantine').map((e) => e.label), [null]);
  assert.ok(!ids(next).includes('assign'));
  assert.ok(ids(next).includes('reply'));
  assert.deepEqual(issues(next), []);

  const branchFirst = deleteNode(deleteNode(fixture(), 'tests'), 'd2', NOW);
  assert.deepEqual(findEdge(branchFirst, 'd1', 'quarantine').map((e) => e.label), ['Timeout']);
  assert.deepEqual(issues(branchFirst), []);
});

test('deleting into the join from a decision keeps both labelled branches', () => {
  // d2's "Flaky" branch is a single step; deleting it points "Flaky" straight at the join.
  const next = deleteNode(fixture(), 'quarantine', NOW);
  assert.deepEqual(findEdge(next, 'd2', 'reply').map((e) => e.label), ['Flaky']);
  assert.deepEqual(issues(next), []);
});

test('start and end are never deleted; unknown ids are a no-op', () => {
  const wf = fixture();
  assert.equal(deleteNode(wf, 'start'), wf);
  assert.equal(deleteNode(wf, 'end'), wf);
  assert.equal(deleteNode(wf, 'missing'), wf);
  assert.deepEqual(deletionImpact(wf, 'start'), { removed: [], keptBranch: null });
});

test('confirmNode raises confidence to 1 and unconfirmNode restores the evidence score', () => {
  const wf = fixture();
  const before = wf.nodes.find((n) => n.id === 'quarantine');
  assert.ok(before && before.confidence < 0.6);
  const next = confirmNode(wf, 'quarantine', NOW);
  const n = next.nodes.find((x) => x.id === 'quarantine');
  assert.equal(n?.confirmed, true);
  assert.equal(n?.confidence, 1);
  assert.equal(next.version, wf.version + 1);
  assert.equal(before.confirmed, false);
  assert.equal(confirmNode(next, 'quarantine'), next);
  assert.equal(confirmNode(wf, 'start'), wf);
  const back = unconfirmNode(next, 'quarantine', NOW);
  assert.equal(back.nodes.find((x) => x.id === 'quarantine')?.confidence, confidenceOf(before.evidence));
  assert.equal(back.nodes.find((x) => x.id === 'quarantine')?.confirmed, false);
});

test('approveWorkflow marks it approved and refuses a broken graph with a fix', () => {
  const wf = fixture();
  const ok = approveWorkflow(wf, NOW);
  assert.equal(ok.status, 'approved');
  assert.equal(ok.approvedAt, NOW.toISOString());
  assert.equal(ok.updatedAt, NOW.toISOString());
  assert.equal(ok.version, wf.version + 1);
  assert.equal(wf.status, 'draft');
  assert.equal(approveWorkflow(ok, NOW), ok);
  assert.equal(approveWorkflow(wf, '2026-10-21T09:30:00Z').approvedAt, NOW.toISOString());

  const broken = updateEdgeLabel(wf, 'e9', '');
  assert.equal(blockingIssues(broken).length, 1);
  assert.throws(() => approveWorkflow(broken, NOW), /can't be approved yet.*Fix the problems/);
});

test('edits on an approved workflow keep it approved', () => {
  const approved = approveWorkflow(fixture(), NOW);
  const edited = updateNode(approved, 'save', { expect: 'A “Saved” toast appears.' }, NOW);
  assert.equal(edited.status, 'approved');
  assert.equal(edited.version, approved.version + 1);
});
