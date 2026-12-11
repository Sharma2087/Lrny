// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Pure review edits on a workflow, shared by the renderer, main and tests.
// Every edit returns a new Workflow (inputs are never mutated) and touches it: updatedAt = now, version + 1.
// An edit that changes nothing returns the same object, so callers can skip saving.
import { cleanUse } from './service-access.ts';
import { inEdges, nodeById, nodeConfidence, outEdges, reachableFrom, startNode, validateGraph, type GraphIssue } from './graph.ts';
import type { Workflow, WorkflowEdge, WorkflowNode } from './schemas.ts';

export type Now = Date | string | number;

export interface NodePatch {
  serviceUse?: WorkflowNode['serviceUse'];
  /** A blank title is ignored: every step needs one. */
  title?: string;
  detail?: string | null;
  app?: string | null;
  screen?: string | null;
  /** Partial: a missing key keeps the current value; null clears the whole target. */
  target?: { label?: string | null; role?: string | null } | null;
  value?: string | null;
  example?: string | null;
  why?: string | null;
  expect?: string | null;
  question?: string | null;
}

const TEXT_FIELDS = ['detail', 'app', 'screen', 'value', 'example', 'why', 'expect', 'question'] as const;

function iso(now: Now = new Date()): string {
  return (now instanceof Date ? now : new Date(now)).toISOString();
}

/** Trimmed text, or null when empty. */
function clean(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = v.trim();
  return t ? t : null;
}

export function touch(wf: Workflow, now?: Now): Workflow {
  return { ...wf, updatedAt: iso(now), version: wf.version + 1 };
}

// ---------------------------------------------------------------------------
// Steps and branches
// ---------------------------------------------------------------------------

export function updateNode(wf: Workflow, nodeId: string, patch: NodePatch, now?: Now): Workflow {
  const node = nodeById(wf, nodeId);
  if (!node) return wf;
  const next: WorkflowNode = { ...node };
  if (patch.title !== undefined) {
    const t = patch.title.trim();
    if (t) next.title = t;
  }
  for (const key of TEXT_FIELDS) {
    const v = patch[key];
    if (v !== undefined) next[key] = clean(v);
  }
  if (patch.serviceUse !== undefined) {
    next.serviceUse = cleanUse(patch.serviceUse);
    next.serviceAlternatives = null;
  }
  if (patch.target !== undefined) {
    if (patch.target === null) next.target = null;
    else {
      const label = patch.target.label !== undefined ? clean(patch.target.label) : (node.target?.label ?? null);
      const role = patch.target.role !== undefined ? clean(patch.target.role) : (node.target?.role ?? null);
      next.target = label === null && role === null ? null : { label, role };
    }
  }
  if (sameContent(node, next)) return wf;
  return touch({ ...wf, nodes: wf.nodes.map((n) => (n.id === nodeId ? next : n)) }, now);
}

function sameContent(a: WorkflowNode, b: WorkflowNode): boolean {
  if (a.title !== b.title || JSON.stringify(a.serviceUse) !== JSON.stringify(b.serviceUse) || JSON.stringify(a.serviceAlternatives) !== JSON.stringify(b.serviceAlternatives)) return false;
  if (TEXT_FIELDS.some((k) => a[k] !== b[k])) return false;
  return (a.target?.label ?? null) === (b.target?.label ?? null) && (a.target?.role ?? null) === (b.target?.role ?? null) && (a.target === null) === (b.target === null);
}

/** Sets a branch condition (or any edge label). Blank → null, which validation flags on a decision. */
export function updateEdgeLabel(wf: Workflow, edgeId: string, label: string | null, now?: Now): Workflow {
  const edge = wf.edges.find((e) => e.id === edgeId);
  if (!edge) return wf;
  const next = clean(label);
  if (next === edge.label) return wf;
  return touch({ ...wf, edges: wf.edges.map((e) => (e.id === edgeId ? { ...e, label: next } : e)) }, now);
}

/**
 * Deletes a step and reconnects the graph: each incoming edge (keeping its label, so a branch condition survives)
 * is redirected to each successor. Deleting a decision keeps only its first branch; steps that were reachable only
 * through the other branches are removed too. Start and end are never deleted.
 */
export function deleteNode(wf: Workflow, nodeId: string, now?: Now): Workflow {
  const node = nodeById(wf, nodeId);
  if (!node || node.type === 'start' || node.type === 'end') return wf;

  const start = startNode(wf);
  const before = start ? reachableFrom(wf, start.id) : new Set<string>();
  const preds = inEdges(wf, nodeId).filter((e) => e.from !== nodeId);
  let succs = outEdges(wf, nodeId).filter((e) => e.to !== nodeId);
  if (node.type === 'decision') succs = succs.slice(0, 1);

  const usedIds = new Set(wf.edges.map((e) => e.id));
  const freshId = (): string => {
    let i = wf.edges.length + 1;
    while (usedIds.has(`e${i}`)) i++;
    usedIds.add(`e${i}`);
    return `e${i}`;
  };

  const nodes = wf.nodes.filter((n) => n.id !== nodeId);
  // Reconnected edges take the place of the incoming edge, so branch order (and "the first branch") is stable.
  const edges: WorkflowEdge[] = [];
  for (const e of wf.edges) {
    if (e.from === nodeId) continue;
    if (e.to !== nodeId) {
      edges.push(e);
      continue;
    }
    if (!preds.includes(e)) continue;
    const fromNode = nodeById(wf, e.from);
    succs.forEach((s, i) => {
      if (e.from === s.to) return;
      const clash = (x: WorkflowEdge) => x.from === e.from && x.to === s.to && (fromNode?.type !== 'decision' || (x.label ?? null) === (e.label ?? null));
      if (edges.some(clash) || wf.edges.some((x) => x !== e && x.to !== nodeId && x.from !== nodeId && clash(x))) return;
      edges.push({ id: i === 0 ? e.id : freshId(), from: e.from, to: s.to, label: e.label });
    });
  }

  // Drop what became unreachable because of this delete (the other branches of a deleted decision).
  const removed = new Set<string>([nodeId]);
  if (start) {
    const after = reachableFrom({ nodes, edges }, start.id);
    const lost = nodes.filter((n) => n.type !== 'start' && before.has(n.id) && !after.has(n.id));
    const endsLeft = nodes.filter((n) => n.type === 'end' && after.has(n.id)).length;
    for (const n of lost) if (n.type !== 'end' || endsLeft > 0) removed.add(n.id);
  }
  return touch(
    {
      ...wf,
      nodes: nodes.filter((n) => !removed.has(n.id)),
      edges: edges.filter((e) => !removed.has(e.from) && !removed.has(e.to)),
      knowledge: wf.knowledge.map((k) => (k.nodeIds.some((id) => removed.has(id)) ? { ...k, nodeIds: k.nodeIds.filter((id) => !removed.has(id)) } : k)),
    },
    now,
  );
}

/** Which steps a delete would remove (the step itself plus, for a decision, the steps only in its other branches). */
export function deletionImpact(wf: Workflow, nodeId: string): { removed: WorkflowNode[]; keptBranch: string | null } {
  const after = deleteNode(wf, nodeId, wf.updatedAt);
  if (after === wf) return { removed: [], keptBranch: null };
  const left = new Set(after.nodes.map((n) => n.id));
  const node = nodeById(wf, nodeId);
  const first = node?.type === 'decision' ? outEdges(wf, nodeId)[0] : undefined;
  return { removed: wf.nodes.filter((n) => !left.has(n.id)), keptBranch: first ? (first.label ?? null) : null };
}

/** A person checked this step: confirmed, and confidence becomes 1. */
export function confirmNode(wf: Workflow, nodeId: string, now?: Now): Workflow {
  return setConfirmed(wf, nodeId, true, now);
}

/** Undo a confirmation: confidence falls back to what the evidence supports. */
export function unconfirmNode(wf: Workflow, nodeId: string, now?: Now): Workflow {
  return setConfirmed(wf, nodeId, false, now);
}

function setConfirmed(wf: Workflow, nodeId: string, confirmed: boolean, now?: Now): Workflow {
  const node = nodeById(wf, nodeId);
  if (!node || node.type === 'start' || node.type === 'end' || node.confirmed === confirmed) return wf;
  const next: WorkflowNode = { ...node, confirmed };
  next.confidence = nodeConfidence(next);
  return touch({ ...wf, nodes: wf.nodes.map((n) => (n.id === nodeId ? next : n)) }, now);
}

// ---------------------------------------------------------------------------
// Approval and live validation
// ---------------------------------------------------------------------------

/** The live validation shown while editing. */
export function issues(wf: Workflow): GraphIssue[] {
  return validateGraph(wf);
}

export function blockingIssues(wf: Workflow): GraphIssue[] {
  return issues(wf).filter((i) => i.severity === 'error');
}

export function canApprove(wf: Workflow): boolean {
  return blockingIssues(wf).length === 0;
}

/** Issues per node id (edge issues count for the edge's source step). */
export function issuesByNode(wf: Workflow, list: GraphIssue[] = issues(wf)): Map<string, GraphIssue[]> {
  const map = new Map<string, GraphIssue[]>();
  for (const i of list) {
    const id = i.nodeId ?? (i.edgeId ? (wf.edges.find((e) => e.id === i.edgeId)?.from ?? null) : null);
    if (!id) continue;
    const arr = map.get(id) ?? [];
    arr.push(i);
    map.set(id, arr);
  }
  return map;
}

/** Marks the workflow approved. Throws (with how to fix it) while the graph has errors. */
export function approveWorkflow(wf: Workflow, now: Now = new Date()): Workflow {
  if (wf.status === 'approved') return wf;
  const blocking = blockingIssues(wf);
  if (blocking.length) {
    const first = blocking[0] as GraphIssue;
    const more = blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : '';
    throw new Error(`This workflow can't be approved yet: ${first.message}${more} Fix the problems shown in the workflow, then approve again.`);
  }
  return touch({ ...wf, status: 'approved', approvedAt: iso(now) }, now);
}
