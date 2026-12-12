// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A preview is just a sequence of edge IDs. It has no execution, approval or persistence API.
import type { WorkflowNode, WorkflowEdge } from '../core/schemas.ts';

type MapData = { nodes: Pick<WorkflowNode, 'id' | 'type'>[]; edges: WorkflowEdge[] };

export function tracePath(map: MapData, history: readonly string[]) {
  const nodes = new Map(map.nodes.map(n => [n.id, n]));
  const edges = new Map(map.edges.map(e => [e.id, e]));
  if (nodes.size !== map.nodes.length || edges.size !== map.edges.length) return null;
  const route: WorkflowEdge[] = [];
  const starts = map.nodes.filter(n => n.type === 'start');
  const start = starts[0];
  if (!start || starts.length !== 1) return null;
  let current = start;
  const visited = new Set([start.id]);
  const taken = new Set<string>();
  for (const id of history) {
    const edge = edges.get(id);
    if (!edge || current.type === 'end' || edge.from !== current.id || visited.has(edge.to)) return null;
    const dest = nodes.get(edge.to);
    if (!dest) return null;
    route.push(edge);
    taken.add(id);
    visited.add(dest.id);
    current = dest;
  }
  const complete = current.type === 'end';
  const choices = complete ? [] : map.edges.filter(e => e.from === current.id && nodes.has(e.to) && !visited.has(e.to));
  return { current, visited, taken, choices, complete, route };
}

export function nodeKind(n: Pick<WorkflowNode, 'type' | 'action'> & Partial<Pick<WorkflowNode,'serviceUse' | 'serviceAlternatives'>>) {
  if (n.type !== 'action') return n.type;
  // Legacy or described steps may have a single explicit operation but no UI gesture.
  const ops = n.serviceUse?.operations;
  if ((!n.action || n.action === 'other') && !n.serviceAlternatives?.length && ops?.length === 1) {
    const op = ops[0];
    if (op && op !== 'unknown') return op;
  }
  switch (n.action) {
    case 'read': return 'read';
    case 'type': case 'key': return 'input';
    case 'open': case 'navigate': return 'open';
    case 'wait': return 'wait';
    default: return 'action';
  }
}
