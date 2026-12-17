// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateEdgeLabel, updateNode } from '../src/core/review.ts';
import { afterQuestionReview, resetEditedChecks, approveReviewedWorkflow, compareReview, evidenceSpeaker, reviewBaseline, reviewSpeakers, sameRehearsalInputs } from '../src/core/workflow-review.ts';
import { blankNode } from '../src/core/graph.ts';
import { triageWorkflow } from './export-fixture.test.ts';
import type { Evidence } from '../src/core/schemas.ts';

test('the review comparison reports the changed fields, new steps, removed titles and workflow rules', () => {
  const before = triageWorkflow();
  const after = structuredClone(before);
  const edited = after.nodes.find((s) => s.type === 'action')!;
  edited.expect = 'A different result';
  const removed = after.nodes.find((s) => s.type === 'decision')!;
  after.nodes = after.nodes.filter((s) => s !== removed);
  after.nodes.push(blankNode('new', 'action', 'Run checks'));
  after.rules.push('Keep a copy');
  const d = compareReview(reviewBaseline(before), after);
  assert.deepEqual(d.added, ['new']);
  assert.deepEqual(d.removed, [removed.title]);
  assert.equal(d.edited.find((s) => s.id === edited.id)?.fields.find((f) => f.label === 'Expected')?.after, edited.expect);
  assert.ok(d.workflow.some((f) => f.label === 'Rules' && f.after.endsWith('Keep a copy')));
});

test('evidence, checkmarks, support, timestamps and version churn are excluded from text changes', () => {
  const wf = triageWorkflow();
  const base = reviewBaseline(wf);
  for (const n of wf.nodes) { n.evidence = []; n.confirmed = true; n.confidence = 1; n.support += 1; }
  wf.version++;
  assert.deepEqual(compareReview(base, wf), { version: base.version, added: [], removed: [], edited: [], workflow: [] });
});

test('attaches a speaker only to the correct recording and unambiguous evidence', () => {
  const ev: Evidence = { kind: 'speech', quote: 'Check the log', t: 2, grade: 'high', recordingId: 'rec1', frameId: null, clickId: null, qaId: null };
  const lines = [{ start: 1, end: 4, text: 'Yes, check the log.', speaker: 'Alex' }];
  assert.equal(evidenceSpeaker(ev, lines), 'Alex');
  assert.equal(evidenceSpeaker({ ...ev, t: 30 }, lines), null);
  assert.equal(evidenceSpeaker({ ...ev, t: null }, lines), 'Alex');
  assert.equal(evidenceSpeaker({ ...ev, kind: 'screen' }, lines), null);
  assert.equal(evidenceSpeaker({ ...ev, quote: 'heck' }, lines), null);
  assert.equal(evidenceSpeaker({ ...ev, quote: 'Unrelated text' }, lines), null);
  assert.equal(evidenceSpeaker(ev, [...lines, { ...lines[0]!, speaker: 'Jamie' }]), null);
  const wf = triageWorkflow();
  const node = wf.nodes.find((n) => n.type === 'action')!;
  node.evidence = [ev, { ...ev, recordingId: 'rec2' }];
  assert.deepEqual(reviewSpeakers(wf, new Map([['rec1', lines]]))[node.id], ['Alex', null]);
});

test('branch destinations with the same visible name still compare by identity', () => {
  const wf = triageWorkflow();
  const [one, two] = wf.nodes.filter((n) => n.type === 'action');
  two!.title = one!.title;
  const outgoing = wf.edges.find((e) => e.from !== wf.nodes[0]!.id && e.to === two!.id)!;
  const base = reviewBaseline(wf);
  outgoing.to = one!.id;
  assert.ok(compareReview(base, wf).edited.find((n) => n.id === outgoing.from)?.fields.some((f) => f.label === 'Next steps'));
});

test('checkmarks and approval keep a rehearsal current, an instruction edit does not', () => {
  const before = triageWorkflow();
  const changed = structuredClone(before);
  changed.status = 'approved'; changed.version++; changed.approvedAt = changed.updatedAt;
  changed.nodes[1]!.confirmed = true; changed.nodes[1]!.confidence = 1;
  assert.equal(sameRehearsalInputs(before, changed), true);
  changed.nodes[1]!.value = 'A different value';
  assert.equal(sameRehearsalInputs(before, changed), false);
});

test('the approval endpoint refuses skipped steps and a newer revision even if all checks were saved', () => {
  const wf = triageWorkflow();
  assert.throws(() => approveReviewedWorkflow(wf, wf.version), /remaining steps/);
  for (const n of wf.nodes) n.confirmed = true;
  assert.throws(() => approveReviewedWorkflow(wf, wf.version - 1), /changed since/);
  assert.equal(approveReviewedWorkflow(wf, wf.version).status, 'approved');
});

test('ordinary draft edits reset prior checks on the instruction and affected decision branches', () => {
  const original = triageWorkflow();
  const checked = { ...original, nodes: original.nodes.map(n => ({ ...n, confirmed: n.type !== 'start' && n.type !== 'end' })) };
  const action = checked.nodes.find(n => n.type === 'action')!;
  const branch = checked.edges.find(e => checked.nodes.find(n => n.id === e.from)?.type === 'decision')!;
  const edited = resetEditedChecks(checked, updateEdgeLabel(updateNode(checked, action.id, { detail: 'Different instruction' }), branch.id, 'Different condition'));
  assert.equal(edited.nodes.find(n => n.id === action.id)?.confirmed, false);
  assert.equal(edited.nodes.find(n => n.id === branch.from)?.confirmed, false);
  assert.ok(edited.nodes.some(n => n.confirmed));
  assert.throws(() => approveReviewedWorkflow(edited, edited.version), /remaining steps/);
});

test('saving an answer preserves the review cursor and reschedules invalidated single and group checks', () => {
  const before = triageWorkflow();
  const [single, skipped, current, grouped] = before.nodes.filter(s => s.type !== 'start' && s.type !== 'end');
  assert.ok(single && skipped && current && grouped);
  single.confirmed = grouped.confirmed = true;
  const position = {
    version: before.version, queue: [single.id, skipped.id, current.id], index: 2,
    outcomes: { [single.id]: 'confirmed', [skipped.id]: 'skipped' },
  };
  const after = structuredClone(before);
  after.version++;
  assert.deepEqual(afterQuestionReview(position, before, after), { ...position, version: after.version });
  after.nodes.forEach(n => { n.confirmed = false; });
  assert.deepEqual(afterQuestionReview(position, before, after), {
    version: after.version, queue: [skipped.id, current.id, single.id, grouped.id], index: 1,
    outcomes: { [skipped.id]: 'skipped' },
  });
  assert.equal(afterQuestionReview(position, after, after), undefined);
  after.nodes = after.nodes.filter(n => n.id !== current.id);
  assert.equal(afterQuestionReview(position, before, after), undefined);
});
