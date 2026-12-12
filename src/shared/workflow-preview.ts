// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small, label-free maps for the Library. Only the visible cards need a layout.
import { LOW_CONFIDENCE } from '../core/graph.ts';
import type { Workflow, WorkflowNode } from '../core/schemas.ts';
import { nodeKind } from './workflow-trace.ts';

export interface WorkflowPreview {
  kinds: ReturnType<typeof nodeKind>[];
  edges: [number, number][];
}

type Diagram = {
  nodes: (Parameters<typeof nodeKind>[0] & Pick<WorkflowNode, 'id'>)[];
  edges: { from: string; to: string }[];
};

/** Prefer the text summary to a truncated, unreadable or misleading map. */
export function workflowPreview({ nodes, edges }: Diagram): WorkflowPreview | null {
  if (!nodes.length || nodes.length > 24 || !edges.length || edges.length > 40) return null;
  const ids = new Map(nodes.map((n, i) => [n.id, i]));
  if (ids.size !== nodes.length) return null;
  const links: WorkflowPreview['edges'] = [];
  for (const edge of edges) {
    const a = ids.get(edge.from);
    const b = ids.get(edge.to);
    if (a === undefined || b === undefined || a === b) return null;
    links.push([a, b]);
  }
  return { kinds: nodes.map(nodeKind), edges: links };
}

export function workflowOverview(wf: Pick<Workflow, 'nodes' | 'edges'>) {
  const work = wf.nodes.filter(n => n.type !== 'start' && n.type !== 'end');
  const decisions = work.filter(n => n.type === 'decision').length;
  const confidence = work.length ? work.reduce((sum, n) => sum + n.confidence, 0) / work.length : 1;
  return {
    preview: workflowPreview(wf),
    steps: work.length - decisions,
    decisions,
    confidence: Math.round(confidence * 100) / 100,
    lowConfidence: work.filter(n => !n.confirmed && n.confidence < LOW_CONFIDENCE).length,
  };
}
