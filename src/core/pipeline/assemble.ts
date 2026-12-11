// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 10 (code): turn a verified draft into a workflow.json — attach evidence (dropping references that don't exist),
// compute confidence 1 - Π(1 - w·c), add qa evidence to the steps an answer refines, repair and validate the graph.
import { cleanUse, surfaceReader } from '../service-access.ts';
import { blankNode, nodeConfidence, repairGraph, validateGraph, type GraphLike } from '../graph.ts';
import {
  WORKFLOW_SCHEMA,
  Workflow,
  type ClickEvent,
  type DraftEvidence,
  type DraftWorkflow,
  type Evidence,
  type FrameInfo,
  type FocusEvent,
  type Knowledge,
  type SegQA,
  type SegTask,
  type Workflow as WorkflowT,
  type WorkflowEdge,
  type WorkflowNode,
} from '../schemas.ts';

/** A draft's graph in workflow form (no evidence checks) — for validating drafts before the critic. */
export function draftGraph(d: DraftWorkflow): GraphLike {
  const nodes = d.nodes.map((n) => toNode(n, []));
  const edges: WorkflowEdge[] = d.edges.map((e, i) => ({ id: `e${i + 1}`, from: e.from, to: e.to, label: e.label }));
  return { nodes, edges };
}

function toNode(n: DraftWorkflow['nodes'][number], evidence: Evidence[]): WorkflowNode {
  const node: WorkflowNode = {
    ...blankNode(n.id, n.type, n.title.trim() || (n.type === 'start' ? 'Start' : n.type === 'end' ? 'Done' : 'Step')),
    serviceUse: cleanUse(n.serviceUse),
    detail: n.detail,
    app: n.app,
    screen: n.screen,
    target: n.targetLabel || n.targetRole ? { label: n.targetLabel, role: n.targetRole } : null,
    action: n.action,
    value: n.value,
    example: n.example,
    why: n.why,
    expect: n.expect,
    question: n.question,
    evidence,
  };
  node.confidence = nodeConfidence(node);
  return node;
}

export interface AssembleInputs {
  recordingId: string;
  recordingTitle: string;
  task: SegTask;
  draft: DraftWorkflow;
  clicks: readonly ClickEvent[];
  focus?: readonly FocusEvent[];
  frames: readonly FrameInfo[];
  qa: readonly SegQA[];
  slug: string;
  now?: Date;
}

export interface AssembleResult {
  workflow: WorkflowT;
  fixes: string[];
  dropped: number;
}

export function assembleWorkflow(inp: AssembleInputs): AssembleResult {
  const frameIds = new Set(inp.frames.map((f) => f.id));
  const clicksById = new Map(inp.clicks.map((c) => [c.id, c] as const));
  const qaById = new Map(inp.qa.map((q) => [q.id, q] as const));
  const beforeOf = new Map(inp.frames.filter((f) => f.kind === 'before' && f.clickId).map((f) => [f.clickId as string, f.id] as const));
  let dropped = 0;

  // Evidence: keep only references that exist; a click without a valid frame gets its before frame; never invent.
  const cleanEvidence = (evs: readonly DraftEvidence[]): Evidence[] => {
    const out: Evidence[] = [];
    for (const ev of evs) {
      const frameId = ev.frameId && frameIds.has(ev.frameId.replace(/-zoom$/, '')) ? ev.frameId.replace(/-zoom$/, '') : null;
      const clickId = ev.clickId && clicksById.has(ev.clickId) ? ev.clickId : null;
      const qaId = ev.qaId && qaById.has(ev.qaId) ? ev.qaId : null;
      const quote = ev.quote?.trim() ? ev.quote.trim() : null;
      let kind = ev.kind;
      if (kind === 'click' && !clickId) kind = frameId ? 'screen' : quote ? 'speech' : kind;
      if (kind === 'qa' && !qaId) kind = quote ? 'speech' : kind;
      if (kind === 'screen' && !frameId) kind = quote ? 'speech' : kind;
      const valid = (kind === 'click' && clickId) || (kind === 'qa' && qaId) || (kind === 'screen' && frameId) || (kind === 'speech' && quote);
      if (!valid) {
        dropped++;
        continue;
      }
      const t = ev.t ?? (clickId ? (clicksById.get(clickId)?.t ?? null) : qaId ? (qaById.get(qaId)?.t ?? null) : null);
      out.push({
        kind,
        grade: ev.grade,
        t,
        frameId: frameId ?? (kind === 'click' && clickId ? (beforeOf.get(clickId) ?? null) : null),
        clickId,
        qaId,
        quote,
        recordingId: inp.recordingId,
      });
    }
    return out;
  };

  const readSurfaces = surfaceReader(inp.clicks, inp.frames, inp.focus ?? []);
  const nodes = inp.draft.nodes.map(n => {
    const node = toNode(n, n.type === 'start' || n.type === 'end' ? [] : cleanEvidence(n.evidence));
    node.surfaces = readSurfaces(node.evidence);
    if (!node.evidence.length) node.serviceUse = null;
    return node;
  });
  const edges: WorkflowEdge[] = inp.draft.edges.map((e, i) => ({ id: `e${i + 1}`, from: e.from, to: e.to, label: e.label?.trim() || null }));

  // Knowledge: the segment's Q&A provenance (asker, answerer, verbatim text) is authoritative.
  const nodeIds = new Set(nodes.map((n) => n.id));
  const knowledge: Knowledge[] = [];
  const usedQa = new Set<string>();
  for (const [i, k] of inp.draft.knowledge.entries()) {
    const q = k.qaId ? qaById.get(k.qaId) : undefined;
    if (q) usedQa.add(q.id);
    knowledge.push({
      id: `k${i + 1}`,
      kind: q ? 'qa' : k.kind,
      text: k.text,
      question: q?.question ?? k.question,
      answer: q?.answer ?? k.answer,
      asker: q?.asker ?? k.asker,
      answerer: q?.answerer ?? k.answerer,
      t: q?.t ?? k.t,
      nodeIds: k.nodeIds.filter((id) => nodeIds.has(id)),
      quote: k.quote,
      recordingId: inp.recordingId,
    });
  }
  for (const q of inp.qa) {
    if (usedQa.has(q.id) || !q.answer) continue;
    const linked = nodes.filter((n) => n.evidence.some((e) => e.qaId === q.id)).map((n) => n.id);
    knowledge.push({
      id: `k${knowledge.length + 1}`,
      kind: 'qa',
      text: q.answer,
      question: q.question,
      answer: q.answer,
      asker: q.asker,
      answerer: q.answerer,
      t: q.t,
      nodeIds: linked,
      quote: null,
      recordingId: inp.recordingId,
    });
    usedQa.add(q.id);
  }

  // An answered question adds qa evidence to the steps it refines.
  for (const k of knowledge) {
    if (k.kind !== 'qa' || !k.answer) continue;
    const q = inp.qa.find((x) => x.question === k.question);
    if (!q) continue;
    for (const id of k.nodeIds) {
      const n = nodes.find((x) => x.id === id);
      if (!n || n.type === 'start' || n.type === 'end' || n.evidence.some((e) => e.qaId === q.id)) continue;
      n.evidence.push({ kind: 'qa', grade: 'high', t: q.answerT ?? q.t, frameId: null, clickId: null, qaId: q.id, quote: (q.answer ?? k.answer).slice(0, 200), recordingId: inp.recordingId });
    }
  }
  for (const n of nodes) n.confidence = nodeConfidence(n);

  const repaired = repairGraph({ nodes, edges });
  const now = (inp.now ?? new Date()).toISOString();
  const used = new Set<string>();
  for (const n of repaired.nodes) for (const v of [n.title, n.value, n.detail, n.expect]) for (const m of (v ?? '').matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) used.add(m[1] as string);
  const parameters = inp.draft.parameters.filter((p) => p.name.trim()).map((p) => ({ ...p, name: p.name.replace(/[{}\s]/g, '') }));
  for (const name of used) if (!parameters.some((p) => p.name === name)) parameters.push({ name, description: name.replace(/_/g, ' '), examples: [] });

  const wf: WorkflowT = {
    schema: WORKFLOW_SCHEMA,
    slug: inp.slug,
    title: inp.draft.title.trim() || inp.task.title,
    summary: inp.draft.summary.trim() || inp.task.goal,
    goal: inp.draft.goal.trim() || inp.task.goal,
    whenToUse: inp.draft.whenToUse.filter((s) => s.trim()),
    status: 'draft',
    version: 1,
    createdAt: now,
    updatedAt: now,
    approvedAt: null,
    apps: [...new Set([...inp.draft.apps, ...repaired.nodes.map((n) => n.app).filter((a): a is string => Boolean(a))])],
    parameters,
    rules: inp.draft.rules.filter((s) => s.trim()),
    nodes: repaired.nodes,
    edges: repaired.edges,
    knowledge,
    sources: [{ recordingId: inp.recordingId, title: inp.recordingTitle, taskId: inp.task.id, start: inp.task.start, end: inp.task.end, mode: inp.task.mode }],
  };
  const issues = validateGraph(wf).filter((i) => i.severity === 'error');
  if (issues.length) throw new Error(`The assembled workflow is still invalid after repair: ${issues.map((i) => i.message).join(' ')}`);
  return { workflow: Workflow.parse(wf), fixes: repaired.fixes, dropped };
}
