// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Merging another take into an existing workflow: cases found in review (answers, side paths, repeats, approval).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeWorkflows } from '../src/core/pipeline/merge.ts';
import type { Knowledge } from '../src/core/schemas.ts';
import { edge, node, workflow } from './helpers.ts';

const ev = (rec: string) => [{ kind: 'click' as const, grade: 'high' as const, t: 1, frameId: 'f1', clickId: 'c1', qaId: null, quote: null, recordingId: rec }];
const qa = (id: string, question: string, answer: string | null, rec: string): Knowledge => ({ id, kind: 'qa', text: answer ?? question, question, answer, asker: 'A', answerer: answer ? 'B' : null, t: 1, nodeIds: [], quote: null, recordingId: rec });
const pairs = (...ids: string[]) => ({ sameTask: true, pairs: ids.map((id) => ({ newId: id, existingId: id })) });
const line = (rec: string) => [node('start', 'start'), node('n1', 'action', 'A', { evidence: ev(rec) }), node('end', 'end')];
const lineEdges = [edge('start', 'n1'), edge('n1', 'end')];

test('an open question gets the answer a later recording gave', () => {
  const base = workflow(line('r1'), lineEdges, { knowledge: [qa('k1', "What if it's a timeout?", null, 'r1')] });
  const inc = workflow(line('r2'), lineEdges, { knowledge: [qa('k1', "What if it's a timeout?", 'Check the Tests tab', 'r2')] });
  const r = mergeWorkflows(base, inc, pairs('start', 'n1', 'end'));
  assert.deepEqual(r.workflow.knowledge.map((k) => [k.id, k.answer]), [['k1', 'Check the Tests tab']]);
});

test('an answer that changed back is kept as the newest', () => {
  const base = workflow(line('r1'), lineEdges, { knowledge: [qa('k1', 'Limit?', '4096', 'r1'), qa('k2', 'Limit?', '8192', 'r2')] });
  const inc = workflow(line('r3'), lineEdges, { knowledge: [qa('k1', 'Limit?', '4096', 'r3')] });
  const r = mergeWorkflows(base, inc, pairs('start', 'n1', 'end'));
  assert.deepEqual(r.workflow.knowledge.map((k) => k.answer), ['4096', '8192', '4096']);
  assert.equal(r.changedAnswers, 1);
});

test('a step done another way (not rejoining the path) becomes a note, not an extra step at the end', () => {
  const base = workflow([node('start', 'start'), node('n1', 'action', 'A', { evidence: ev('r1') }), node('n2', 'action', 'B', { evidence: ev('r1') }), node('end', 'end')], [edge('start', 'n1'), edge('n1', 'n2'), edge('n2', 'end')]);
  const inc = workflow([node('start', 'start'), node('n1', 'action', 'A', { evidence: ev('r2') }), node('x', 'action', 'X instead of B', { evidence: ev('r2') }), node('end', 'end')], [edge('start', 'n1'), edge('n1', 'x'), edge('x', 'end')]);
  const r = mergeWorkflows(base, inc, { sameTask: true, pairs: [{ newId: 'start', existingId: 'start' }, { newId: 'n1', existingId: 'n1' }, { newId: 'x', existingId: null }, { newId: 'end', existingId: 'end' }] });
  assert.deepEqual(r.workflow.edges.map((e) => `${e.from}->${e.to}`), ['start->n1', 'n1->n2', 'n2->end']);
  assert.equal(r.notPlaced, 1);
  assert.deepEqual(r.added, []);
  const note = r.workflow.knowledge.find((k) => k.kind === 'tip');
  assert.match(note?.text ?? '', /X instead of B/);
  assert.deepEqual(note?.nodeIds, ['n1']);
});

test('merging the same recording again does not count its support twice', () => {
  const src = (rec: string) => ({ sources: [{ recordingId: rec, title: rec, taskId: 't1', start: 0, end: 1, mode: 'shown' as const }] });
  const base = workflow(line('r1'), lineEdges, src('r1'));
  const inc = workflow(line('r2'), lineEdges, src('r2'));
  const once = mergeWorkflows(base, inc, pairs('start', 'n1', 'end')).workflow;
  const twice = mergeWorkflows(once, inc, pairs('start', 'n1', 'end')).workflow;
  assert.equal(once.nodes[1]?.support, twice.nodes[1]?.support);
});

test('an approved workflow goes back to review when a merge changes what a person reviewed', () => {
  const approved = { status: 'approved' as const, approvedAt: '2026-01-02T00:00:00.000Z', version: 2 };
  const base = workflow([node('start', 'start'), node('n1', 'action', 'Set limit', { evidence: ev('r1') }), node('end', 'end')], lineEdges, approved);
  const filled = workflow([node('start', 'start'), node('n1', 'action', 'Set limit', { evidence: ev('r2'), value: '99999' }), node('end', 'end')], lineEdges);
  assert.equal(mergeWorkflows(base, filled, pairs('start', 'n1', 'end')).workflow.status, 'draft', 'a value filled in');
  const rule = workflow([node('start', 'start'), node('n1', 'action', 'Set limit', { evidence: ev('r2') }), node('end', 'end')], lineEdges, { rules: ['Never re-run the build'] });
  assert.equal(mergeWorkflows(base, rule, pairs('start', 'n1', 'end')).workflow.status, 'draft', 'a new rule');
  const same = workflow([node('start', 'start'), node('n1', 'action', 'Set limit', { evidence: ev('r2') }), node('end', 'end')], lineEdges);
  assert.equal(mergeWorkflows(base, same, pairs('start', 'n1', 'end')).workflow.status, 'approved', 'only more evidence: still approved');
});

test('a new conflicting answer sends a previously confirmed step back to the reviewer', () => {
  const base = workflow(line('r1'), lineEdges, { status: 'approved', knowledge: [{ ...qa('k1', 'Limit?', '4096', 'r1'), nodeIds: ['n1'] }] });
  base.nodes[1]!.confirmed = true;
  base.nodes[1]!.confidence = 1;
  const inc = workflow(line('r2'), lineEdges, { knowledge: [{ ...qa('k2', 'Limit?', '8192', 'r2'), nodeIds: ['n1'] }] });
  const merged = mergeWorkflows(base, inc, pairs('start', 'n1', 'end'));
  assert.equal(merged.changedAnswers, 1);
  assert.equal(merged.workflow.status, 'draft');
  assert.equal(merged.workflow.nodes[1]!.confirmed, false);
});
