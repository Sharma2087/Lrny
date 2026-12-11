// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Workflow graph utilities shared by assemble, review, export and the renderer.
// The graph is start → action / check / decision → end; decisions have ≥ 2 labelled edges.
import { EVIDENCE_WEIGHT, GRADE_VALUE } from './constants.ts';
import type { Evidence, NodeType, WorkflowEdge, WorkflowNode } from './schemas.ts';

export interface GraphLike {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface GraphIssue {
  code:
    | 'no-start'
    | 'multiple-starts'
    | 'no-end'
    | 'duplicate-node'
    | 'dangling-edge'
    | 'self-loop'
    | 'unreachable'
    | 'dead-end'
    | 'decision-branches'
    | 'decision-unlabelled'
    | 'multiple-next'
    | 'end-has-next'
    | 'start-has-prev'
    | 'cycle';
  severity: 'error' | 'warning';
  nodeId: string | null;
  edgeId: string | null;
  message: string;
}

// ---------------------------------------------------------------------------
// Basics
// ---------------------------------------------------------------------------

export function outEdges(g: GraphLike, id: string): WorkflowEdge[] {
  return g.edges.filter((e) => e.from === id);
}

export function inEdges(g: GraphLike, id: string): WorkflowEdge[] {
  return g.edges.filter((e) => e.to === id);
}

export function nodeById(g: GraphLike, id: string): WorkflowNode | undefined {
  return g.nodes.find((n) => n.id === id);
}

export function startNode(g: GraphLike): WorkflowNode | undefined {
  return g.nodes.find((n) => n.type === 'start');
}

export function reachableFrom(g: GraphLike, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.edges) if (e.from === id && !seen.has(e.to)) stack.push(e.to);
  }
  return seen;
}

/** Nodes from which some end node can be reached. */
export function reachesEnd(g: GraphLike): Set<string> {
  const seen = new Set<string>();
  const stack = g.nodes.filter((n) => n.type === 'end').map((n) => n.id);
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.edges) if (e.to === id && !seen.has(e.from)) stack.push(e.from);
  }
  return seen;
}

export function hasCycle(g: GraphLike): boolean {
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(id, 1);
    for (const e of g.edges) if (e.from === id && visit(e.to)) return true;
    state.set(id, 2);
    return false;
  };
  return g.nodes.some((n) => visit(n.id));
}

export function newEdgeId(g: GraphLike): string {
  const used = new Set(g.edges.map((e) => e.id));
  let i = g.edges.length + 1;
  while (used.has(`e${i}`)) i++;
  return `e${i}`;
}

export function newNodeId(g: GraphLike, prefix = 'n'): string {
  const used = new Set(g.nodes.map((n) => n.id));
  let i = g.nodes.length + 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

export function blankNode(id: string, type: NodeType, title: string): WorkflowNode {
  return {
    id,
    type,
    title,
    detail: null,
    app: null,
    screen: null,
    target: null,
    action: null,
    value: null,
    example: null,
    why: null,
    expect: null,
    question: null,
    serviceUse: null,
    surfaces: null,
    serviceAlternatives: null,
    evidence: [],
    confidence: type === 'start' || type === 'end' ? 1 : 0,
    support: 1,
    confirmed: false,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateGraph(g: GraphLike): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const add = (code: GraphIssue['code'], message: string, nodeId: string | null = null, edgeId: string | null = null, severity: GraphIssue['severity'] = 'error') =>
    issues.push({ code, severity, nodeId, edgeId, message });

  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (ids.has(n.id)) add('duplicate-node', `Two steps share the id ${n.id}.`, n.id);
    ids.add(n.id);
  }
  const starts = g.nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) add('no-start', 'The workflow has no start.');
  if (starts.length > 1) add('multiple-starts', 'The workflow has more than one start.', starts[1]?.id ?? null);
  if (!g.nodes.some((n) => n.type === 'end')) add('no-end', 'The workflow has no end.');

  for (const e of g.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) add('dangling-edge', `A connection points to a step that does not exist (${e.from} → ${e.to}).`, null, e.id);
    else if (e.from === e.to) add('self-loop', 'A step is connected to itself.', e.from, e.id);
  }

  for (const n of g.nodes) {
    const outs = outEdges(g, n.id).filter((e) => ids.has(e.to));
    if (n.type === 'decision') {
      if (outs.length < 2) add('decision-branches', `Decision “${n.title}” needs at least two branches.`, n.id);
      for (const e of outs) if (!e.label || !e.label.trim()) add('decision-unlabelled', `A branch of “${n.title}” has no condition.`, n.id, e.id);
    } else if (n.type === 'end') {
      if (outs.length) add('end-has-next', 'An end step has a next step.', n.id);
    } else {
      if (outs.length === 0) add('dead-end', `“${n.title}” leads nowhere.`, n.id);
      if (outs.length > 1) add('multiple-next', `“${n.title}” has more than one next step but is not a decision.`, n.id);
    }
    if (n.type === 'start' && inEdges(g, n.id).length) add('start-has-prev', 'The start has an incoming connection.', n.id, null, 'warning');
  }

  const start = starts[0];
  if (start) {
    const reach = reachableFrom(g, start.id);
    for (const n of g.nodes) if (!reach.has(n.id)) add('unreachable', `“${n.title}” cannot be reached from the start.`, n.id);
  }
  const toEnd = reachesEnd(g);
  for (const n of g.nodes) {
    if (n.type !== 'end' && !toEnd.has(n.id) && outEdges(g, n.id).length > 0) add('dead-end', `“${n.title}” never reaches an end.`, n.id);
  }
  if (hasCycle(g)) add('cycle', 'The workflow loops back on itself.', null, null, 'warning');
  return issues;
}

export function isValidGraph(g: GraphLike): boolean {
  return validateGraph(g).every((i) => i.severity !== 'error');
}

// ---------------------------------------------------------------------------
// Repair: dangling edges, unreachable nodes, dead ends, malformed decisions
// ---------------------------------------------------------------------------

export function repairGraph(input: GraphLike): GraphLike & { fixes: string[] } {
  const fixes: string[] = [];
  const seenIds = new Set<string>();
  const nodes: WorkflowNode[] = [];
  for (const n of input.nodes) {
    if (seenIds.has(n.id)) {
      fixes.push(`dropped duplicate step id ${n.id}`);
      continue;
    }
    seenIds.add(n.id);
    nodes.push({ ...n });
  }
  const g: GraphLike = { nodes, edges: [] };

  // Edges: drop dangling, self loops and duplicates; give every edge an id.
  const pairs = new Set<string>();
  for (const e of input.edges) {
    if (!seenIds.has(e.from) || !seenIds.has(e.to)) {
      fixes.push(`dropped dangling connection ${e.from} → ${e.to}`);
      continue;
    }
    if (e.from === e.to) {
      fixes.push(`dropped self-loop on ${e.from}`);
      continue;
    }
    const key = `${e.from}\u0000${e.to}`;
    if (pairs.has(key)) continue;
    pairs.add(key);
    g.edges.push({ ...e, id: e.id && !g.edges.some((x) => x.id === e.id) ? e.id : newEdgeId(g) });
  }

  // Exactly one start.
  let starts = nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) {
    const s = blankNode(uniqueId(g, 'start'), 'start', 'Start');
    const firstRoot = nodes.find((n) => inEdges(g, n.id).length === 0 && n.type !== 'end') ?? nodes[0];
    nodes.unshift(s);
    if (firstRoot) g.edges.push({ id: newEdgeId(g), from: s.id, to: firstRoot.id, label: null });
    fixes.push('added a start');
    starts = [s];
  }
  for (const extra of starts.slice(1)) {
    extra.type = 'check';
    fixes.push(`turned extra start ${extra.id} into a check`);
  }
  const start = starts[0] as WorkflowNode;
  for (const e of inEdges(g, start.id)) {
    g.edges = g.edges.filter((x) => x !== e);
    fixes.push(`removed connection into the start from ${e.from}`);
  }

  // At least one end; ends have no next step.
  let end = nodes.find((n) => n.type === 'end');
  if (!end) {
    end = blankNode(uniqueId(g, 'end'), 'end', 'Done');
    nodes.push(end);
    fixes.push('added an end');
  }
  for (const n of nodes.filter((x) => x.type === 'end')) {
    const outs = outEdges(g, n.id);
    if (outs.length) {
      g.edges = g.edges.filter((e) => e.from !== n.id);
      fixes.push(`removed next steps after end ${n.id}`);
    }
  }

  // Non-decisions with several next steps: labelled → decision, otherwise keep the first.
  for (const n of nodes) {
    if (n.type === 'decision' || n.type === 'end') continue;
    const outs = outEdges(g, n.id);
    if (outs.length <= 1) continue;
    if (n.type !== 'start' && outs.filter((e) => e.label && e.label.trim()).length >= 2) {
      n.type = 'decision';
      if (!n.question) n.question = n.title;
      fixes.push(`turned ${n.id} into a decision`);
    } else {
      const keep = outs[0] as WorkflowEdge;
      g.edges = g.edges.filter((e) => e.from !== n.id || e === keep);
      fixes.push(`kept only the first next step of ${n.id}`);
    }
  }

  // Splice unreachable chains into the main path, in array order.
  for (let guard = 0; guard < nodes.length + 2; guard++) {
    const reach = reachableFrom(g, start.id);
    const unreachable = nodes.filter((n) => !reach.has(n.id));
    if (!unreachable.length) break;
    const unSet = new Set(unreachable.map((n) => n.id));
    const root = unreachable.find((n) => !inEdges(g, n.id).some((e) => unSet.has(e.from))) ?? (unreachable[0] as WorkflowNode);
    const rootIdx = nodes.indexOf(root);
    let anchor: WorkflowNode = start;
    for (let i = rootIdx - 1; i >= 0; i--) {
      const c = nodes[i] as WorkflowNode;
      if (reach.has(c.id) && c.type !== 'end' && c.type !== 'decision') {
        anchor = c;
        break;
      }
    }
    const oldNext = outEdges(g, anchor.id)[0];
    if (oldNext) g.edges = g.edges.filter((e) => e !== oldNext);
    g.edges.push({ id: newEdgeId(g), from: anchor.id, to: root.id, label: null });
    // Follow the chain to its tail and reconnect the anchor's old next step.
    let tail = root;
    const chainSeen = new Set<string>([root.id]);
    for (;;) {
      const nxt = outEdges(g, tail.id)[0];
      if (!nxt || chainSeen.has(nxt.to) || !unSet.has(nxt.to) || tail.type === 'decision') break;
      chainSeen.add(nxt.to);
      tail = nodeById(g, nxt.to) as WorkflowNode;
    }
    if (oldNext && outEdges(g, tail.id).length === 0 && tail.type !== 'end') {
      g.edges.push({ id: newEdgeId(g), from: tail.id, to: oldNext.to, label: null });
    }
    fixes.push(`connected unreachable step ${root.id} after ${anchor.id}`);
  }

  // Decisions need ≥ 2 labelled branches.
  for (const n of nodes) {
    if (n.type !== 'decision') continue;
    const outs = outEdges(g, n.id);
    if (outs.length < 2) {
      n.type = 'check';
      if (n.question && !n.detail) n.detail = n.question;
      for (const e of outs) e.label = null;
      fixes.push(`turned decision ${n.id} with ${outs.length} branch(es) into a check`);
      continue;
    }
    outs.forEach((e, i) => {
      if (!e.label || !e.label.trim()) {
        e.label = i === outs.length - 1 ? 'Otherwise' : `Option ${i + 1}`;
        fixes.push(`labelled a branch of ${n.id}`);
      }
    });
  }

  // Dead ends: non-end steps with no next step go to the first end.
  for (const n of nodes) {
    if (n.type === 'end' || outEdges(g, n.id).length) continue;
    g.edges.push({ id: newEdgeId(g), from: n.id, to: end.id, label: null });
    fixes.push(`connected dead end ${n.id} to the end`);
  }
  // Loops with no way out: give the last node of the loop a path to the end.
  const toEnd = reachesEnd(g);
  for (const n of nodes) {
    if (n.type === 'end' || toEnd.has(n.id)) continue;
    if (n.type === 'decision') g.edges.push({ id: newEdgeId(g), from: n.id, to: end.id, label: 'Otherwise' });
    else {
      g.edges = g.edges.filter((e) => e.from !== n.id);
      g.edges.push({ id: newEdgeId(g), from: n.id, to: end.id, label: null });
    }
    fixes.push(`gave ${n.id} a way to the end`);
    break;
  }
  return { nodes, edges: g.edges, fixes };
}

function uniqueId(g: GraphLike, base: string): string {
  if (!g.nodes.some((n) => n.id === base)) return base;
  return newNodeId(g, base);
}

// ---------------------------------------------------------------------------
// Post-dominators and the nested step structure ("Decide → If …")
// ---------------------------------------------------------------------------

const EXIT = '\u0000exit';

/** Immediate post-dominator of every node (null when only the virtual exit post-dominates it). */
export function immediatePostDominators(g: GraphLike): Map<string, string | null> {
  const ids = g.nodes.map((n) => n.id);
  const succ = new Map<string, string[]>();
  for (const id of ids) succ.set(id, []);
  for (const e of g.edges) succ.get(e.from)?.push(e.to);
  for (const n of g.nodes) if (n.type === 'end' || (succ.get(n.id) ?? []).length === 0) succ.get(n.id)?.push(EXIT);
  const all = [...ids, EXIT];
  const pdom = new Map<string, Set<string>>();
  pdom.set(EXIT, new Set([EXIT]));
  for (const id of ids) pdom.set(id, new Set(all));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      const ss = succ.get(id) ?? [];
      let inter: Set<string> | null = null;
      for (const s of ss) {
        const ps = pdom.get(s) ?? new Set<string>();
        if (inter === null) inter = new Set(ps);
        else {
          const prev: Set<string> = inter;
          inter = new Set([...prev].filter((x) => ps.has(x)));
        }
      }
      const next = new Set(inter ?? []);
      next.add(id);
      const cur = pdom.get(id) as Set<string>;
      if (next.size !== cur.size || [...next].some((x) => !cur.has(x))) {
        pdom.set(id, next);
        changed = true;
      }
    }
  }
  const result = new Map<string, string | null>();
  for (const id of ids) {
    const strict = [...(pdom.get(id) as Set<string>)].filter((x) => x !== id);
    // The immediate post-dominator is the strict post-dominator that every other strict post-dominator post-dominates.
    let ipdom: string | null = null;
    for (const c of strict) {
      const cp = pdom.get(c) as Set<string>;
      if (strict.every((o) => cp.has(o))) {
        ipdom = c;
        break;
      }
    }
    result.set(id, ipdom === EXIT ? null : ipdom);
  }
  return result;
}

export type StepItem =
  | { kind: 'step'; node: WorkflowNode; number: string }
  | { kind: 'decision'; node: WorkflowNode; number: string; branches: Branch[] }
  | { kind: 'goto'; nodeId: string; number: string | null };

export interface Branch {
  label: string;
  edge: WorkflowEdge;
  items: StepItem[];
}

/**
 * Walks the graph from the start into nested blocks: each decision holds its branches, and the walk resumes at the
 * decision's immediate post-dominator (the join point). Start and end nodes are omitted. Numbers are "3", "3a.1", …
 */
export function structure(g: GraphLike): StepItem[] {
  const start = startNode(g);
  if (!start) return [];
  const ipdom = immediatePostDominators(g);
  const numbered = new Map<string, string>();
  const visited = new Set<string>();

  const walk = (from: string | null, stopAt: string | null, prefix: string): StepItem[] => {
    const items: StepItem[] = [];
    let cur = from;
    let count = 0;
    while (cur && cur !== stopAt) {
      const node = nodeById(g, cur);
      if (!node) break;
      if (visited.has(cur)) {
        items.push({ kind: 'goto', nodeId: cur, number: numbered.get(cur) ?? null });
        break;
      }
      visited.add(cur);
      if (node.type === 'end') break;
      if (node.type === 'start') {
        cur = outEdges(g, cur)[0]?.to ?? null;
        continue;
      }
      count++;
      const number = prefix ? `${prefix}.${count}` : `${count}`;
      numbered.set(cur, number);
      if (node.type === 'decision') {
        const join = ipdom.get(cur) ?? null;
        const outs = outEdges(g, cur);
        const branches: Branch[] = outs.map((edge, i) => ({
          label: edge.label || `Option ${i + 1}`,
          edge,
          items: walk(edge.to, join, `${number}${String.fromCharCode(97 + (i % 26))}`),
        }));
        items.push({ kind: 'decision', node, number, branches });
        cur = join;
      } else {
        items.push({ kind: 'step', node, number });
        cur = outEdges(g, cur)[0]?.to ?? null;
      }
    }
    return items;
  };
  return walk(start.id, null, '');
}

/** Nodes in reading order (the order of structure()), then any the walk missed. */
export function readingOrder(g: GraphLike): WorkflowNode[] {
  const out: WorkflowNode[] = [];
  const seen = new Set<string>();
  const visit = (items: StepItem[]) => {
    for (const it of items) {
      if (it.kind === 'goto') continue;
      if (!seen.has(it.node.id)) {
        seen.add(it.node.id);
        out.push(it.node);
      }
      if (it.kind === 'decision') for (const b of it.branches) visit(b.items);
    }
  };
  visit(structure(g));
  const start = startNode(g);
  const rest = g.nodes.filter((n) => !seen.has(n.id) && n !== start);
  return [...(start ? [start] : []), ...out, ...rest.filter((n) => n.type !== 'end'), ...rest.filter((n) => n.type === 'end')];
}

// ---------------------------------------------------------------------------
// Confidence
// ---------------------------------------------------------------------------

/** 1 - Π(1 - w·c) over the evidence; w by kind (click .9, qa .9, screen .8, speech .5), c by grade. */
export function confidenceOf(evidence: readonly Pick<Evidence, 'kind' | 'grade'>[]): number {
  let miss = 1;
  for (const ev of evidence) miss *= 1 - EVIDENCE_WEIGHT[ev.kind] * GRADE_VALUE[ev.grade];
  return Math.round((1 - miss) * 1000) / 1000;
}

export function nodeConfidence(n: Pick<WorkflowNode, 'type' | 'evidence' | 'confirmed'>): number {
  if (n.type === 'start' || n.type === 'end' || n.confirmed) return 1;
  return confidenceOf(n.evidence);
}

export const LOW_CONFIDENCE = 0.6;
