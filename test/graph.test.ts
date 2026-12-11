// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confidenceOf, immediatePostDominators, nodeConfidence, readingOrder, repairGraph, structure, validateGraph } from '../src/core/graph.ts';
import { edge, node, workflow } from './helpers.ts';

// start → a → d? → (x: b1 → b2) | (y: c1) → join → end
const diamond = () =>
  workflow(
    [node('start', 'start'), node('a'), node('d', 'decision', 'Memory or timeout?'), node('b1'), node('b2'), node('c1'), node('join'), node('end', 'end')],
    [edge('start', 'a'), edge('a', 'd'), edge('d', 'b1', 'Memory'), edge('b1', 'b2'), edge('d', 'c1', 'Timeout'), edge('b2', 'join'), edge('c1', 'join'), edge('join', 'end')],
  );

test('a well-formed graph validates clean', () => {
  assert.deepEqual(validateGraph(diamond()).filter((i) => i.severity === 'error'), []);
});

test('validation finds every kind of structural problem', () => {
  const wf = workflow(
    [node('start', 'start'), node('a'), node('d', 'decision'), node('lost'), node('end', 'end')],
    [edge('start', 'a'), edge('a', 'd'), edge('d', 'end', null), edge('a', 'ghost'), edge('a', 'end')],
  );
  const codes = new Set(validateGraph(wf).map((i) => i.code));
  for (const c of ['dangling-edge', 'decision-branches', 'decision-unlabelled', 'unreachable', 'dead-end', 'multiple-next'] as const) assert.ok(codes.has(c), c);
});

test('immediate post-dominator of a decision is its join point', () => {
  const ip = immediatePostDominators(diamond());
  assert.equal(ip.get('d'), 'join');
  assert.equal(ip.get('b1'), 'b2');
  assert.equal(ip.get('end'), null);
});

test('structure nests branches and resumes at the join', () => {
  const items = structure(diamond());
  assert.deepEqual(
    items.map((i) => (i.kind === 'goto' ? 'goto' : `${i.number}:${i.node.id}`)),
    ['1:a', '2:d', '3:join'],
  );
  const d = items[1];
  assert.ok(d && d.kind === 'decision');
  assert.deepEqual(
    d.branches.map((b) => [b.label, b.items.map((i) => (i.kind === 'goto' ? 'goto' : `${i.number}:${i.node.id}`))]),
    [
      ['Memory', ['2a.1:b1', '2a.2:b2']],
      ['Timeout', ['2b.1:c1']],
    ],
  );
  assert.deepEqual(readingOrder(diamond()).map((n) => n.id), ['start', 'a', 'd', 'b1', 'b2', 'c1', 'join', 'end']);
});

test('branches that end separately have no join', () => {
  const wf = workflow(
    [node('start', 'start'), node('d', 'decision'), node('x'), node('y'), node('end', 'end'), node('end-2', 'end')],
    [edge('start', 'd'), edge('d', 'x', 'X'), edge('d', 'y', 'Y'), edge('x', 'end'), edge('y', 'end-2')],
  );
  const items = structure(wf);
  assert.equal(items.length, 1);
  const d = items[0];
  assert.ok(d?.kind === 'decision');
  assert.equal(d.branches.length, 2);
});

test('repair fixes dangling edges, unreachable steps, dead ends and malformed decisions', () => {
  const wf = workflow(
    [node('a'), node('b'), node('orphan'), node('d', 'decision', 'Which?'), node('e')],
    [edge('a', 'b'), edge('b', 'd'), edge('d', 'e', 'only'), edge('b', 'nowhere')],
  );
  const r = repairGraph(wf);
  const errors = validateGraph(r).filter((i) => i.severity === 'error');
  assert.deepEqual(errors, []);
  assert.ok(r.nodes.some((n) => n.type === 'start'));
  assert.ok(r.nodes.some((n) => n.type === 'end'));
  assert.equal(r.nodes.find((n) => n.id === 'd')?.type, 'check', 'a one-branch decision becomes a check');
  assert.ok(r.fixes.length >= 4);
});

test('repair splices an unreachable chain after the step before it', () => {
  const wf = workflow(
    [node('start', 'start'), node('a'), node('b'), node('c'), node('end', 'end')],
    [edge('start', 'a'), edge('a', 'c'), edge('c', 'end')],
  );
  const r = repairGraph(wf);
  assert.deepEqual(validateGraph(r).filter((i) => i.severity === 'error'), []);
  assert.deepEqual(readingOrder(r).map((n) => n.id), ['start', 'a', 'b', 'c', 'end']);
});

test('repair labels unlabelled decision branches', () => {
  const wf = workflow(
    [node('start', 'start'), node('d', 'decision'), node('x'), node('y'), node('end', 'end')],
    [edge('start', 'd'), edge('d', 'x', 'Flaky'), edge('d', 'y'), edge('x', 'end'), edge('y', 'end')],
  );
  const r = repairGraph(wf);
  assert.equal(r.edges.find((e) => e.from === 'd' && e.to === 'y')?.label, 'Otherwise');
});

test('confidence is 1 - Π(1 - w·c)', () => {
  assert.equal(confidenceOf([]), 0);
  assert.equal(confidenceOf([{ kind: 'click', grade: 'high' }]), 0.9);
  // click high (0.9) and speech medium (0.5 × 0.6 = 0.3): 1 - 0.1 × 0.7 = 0.93
  assert.equal(confidenceOf([{ kind: 'click', grade: 'high' }, { kind: 'speech', grade: 'medium' }]), 0.93);
  assert.equal(nodeConfidence({ type: 'action', evidence: [], confirmed: true }), 1);
  assert.equal(nodeConfidence({ type: 'start', evidence: [], confirmed: false }), 1);
});
