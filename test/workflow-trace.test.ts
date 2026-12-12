// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeKind, tracePath } from '../src/shared/workflow-trace.ts';

const map = {
  nodes: [{ id: 's', type: 'start' }, { id: 'q', type: 'decision' }, { id: 'a', type: 'action' }, { id: 'z', type: 'end' }] as const,
  edges: [
    { id: '1', from: 's', to: 'q', label: null },
    { id: '2', from: 'q', to: 'a', label: 'Yes' },
    { id: '3', from: 'q', to: 'a', label: 'Maybe' },
    { id: '4', from: 'q', to: 'z', label: 'No' },
    { id: '5', from: 'a', to: 'z', label: null },
  ],
};
test('trace exposes real choices, distinguishes parallel edges, backtracks and stops at the end', () => {
  const flow = { ...map, nodes: [...map.nodes] };
  const before = structuredClone(flow);
  const branch = tracePath(flow, ['1'])!;
  assert.deepEqual(branch.choices.map(e => e.label), ['Yes', 'Maybe', 'No']);
  assert.deepEqual([...tracePath(flow, ['1', '3'])!.taken], ['1', '3']);
  assert.equal(tracePath(flow, ['1', '2', '5'])?.complete, true);
  assert.equal(tracePath(flow, ['1', '4'])?.choices.length, 0);
  assert.equal(tracePath(flow, ['1'])?.current.id, 'q');
  assert.deepEqual(tracePath(flow, ['1', '3', '5'])?.route.map(e => e.label), [null, 'Maybe', null]);
  assert.equal(tracePath({ ...flow, edges: [...map.edges, { ...map.edges[2]!, id: '2' }] }, ['1','2']), null);
  assert.deepEqual(flow, before);
});
test('a changed, cyclic or incomplete map never silently jumps to another step', () => {
  const flow = { nodes: [...map.nodes], edges: [...map.edges.slice(0, 4),
    { id: 'back', from: 'a', to: 'q', label: null }, { id: 'gone', from: 'a', to: 'missing', label: null }] };
  assert.equal(tracePath(flow, ['1', '3'])?.complete, false);
  assert.deepEqual(tracePath(flow, ['1', '3'])?.choices, []);
  for (const path of [['1', '2', 'back'], ['1', '2', 'gone'], ['1', '4', '2'], ['1', '5'], ['3']]) assert.equal(tracePath(flow, path), null);
  assert.equal(tracePath({ ...flow, nodes: [] }, []), null);
  assert.equal(tracePath({ ...flow, nodes: [...flow.nodes, { id:'s2', type:'start' }] }, []), null);
});
test('map labels preserve decisions and checks even when the step has an action', () => {
  assert.equal(nodeKind({type:'decision', action:'read'}), 'decision');
  assert.equal(nodeKind({type:'check', action:'type'}), 'check');
  assert.equal(nodeKind({type:'action', action:'key'}), 'input');
  assert.equal(nodeKind({type:'action', action:'navigate'}), 'open');
  assert.equal(nodeKind({type:'action', action:null}), 'action');
});
test('only an unambiguous service operation fills in a missing gesture', () => {
  const n = {type: 'action', action: null, serviceUse: {tool:null, component:null, service:'Calendar', scope:null, operations:['write']}} as const;
  const serviceUse = { ...n.serviceUse, operations: [...n.serviceUse.operations] };
  assert.equal(nodeKind({...n, serviceUse}), 'write');
  assert.equal(nodeKind({...n, serviceUse, action:'type'}), 'input');
  assert.equal(nodeKind({...n, serviceUse, serviceAlternatives:[serviceUse]}), 'action');
  assert.equal(nodeKind({...n, serviceUse:{...serviceUse, operations:['read','write']}}), 'action');
});
