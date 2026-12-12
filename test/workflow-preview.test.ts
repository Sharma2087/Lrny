// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowPreview, workflowOverview } from '../src/shared/workflow-preview.ts';
import { edge, node, workflow } from './helpers.ts';

test('Library thumbnails keep the real branches without copying identifiers, labels or evidence', () => {
  const wf = workflow([
    node('source', 'start'), node('route', 'decision', 'Private?'),
    node('entry', 'action', 'Write value', { action: 'type', value: 'Private' }),
    node('stop', 'end'),
  ], [edge('source', 'route'), edge('route', 'entry', 'Internal'), edge('route', 'stop', 'External'), edge('entry', 'stop')]);
  const before = structuredClone(wf);
  assert.deepEqual(workflowPreview(wf), {
    kinds: ['start', 'decision', 'input', 'end'],
    edges: [[0, 1], [1, 2], [1, 3], [2, 3]],
  });
  assert.deepEqual(wf, before);
});

test('An incomplete or oversized preview falls back to the workflow summary', () => {
  const nodes = [node('s', 'start'), node('e', 'end')];
  const edges = [edge('s', 'e')];
  assert.equal(workflowPreview({ nodes, edges: [] }), null);
  assert.equal(workflowPreview({ nodes: [...nodes, node('s')], edges }), null);
  assert.equal(workflowPreview({ nodes, edges: [edge('s', 'missing')] }), null);
  assert.equal(workflowPreview({ nodes, edges: [edge('s', 's')] }), null);
  assert.equal(workflowPreview({ nodes, edges: Array(41).fill(edges[0]) }), null);
  const many = workflow([...nodes, ...Array.from({ length: 23 }, (_, i) => node(String(i)))], edges);
  assert.equal(workflowOverview(many).preview, null);
  assert.equal(workflowOverview(many).steps, 23);
});

test('Confirmed steps leave the review count without inflating mean model confidence', () => {
  const wf = workflow([
    node('s', 'start'), node('a', 'action', 'A', { confidence: 0.3, confirmed: true }),
    node('b', 'decision', 'B', { confidence: 0.3 }), node('c', 'check', 'C', { confidence: 0.6 }),
    node('e', 'end'),
  ], []);
  assert.deepEqual(workflowOverview(wf), { preview: null, steps: 2, decisions: 1, confidence: 0.4, lowConfidence: 1 });
});
