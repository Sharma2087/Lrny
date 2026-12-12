// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 10 (code): turn a verified draft into a workflow.json — attach evidence (dropping references that don't exist),
// compute confidence 1 - Π(1 - w·c), add qa evidence to the steps an answer refines, repair and validate the graph.
import { speechCitation } from '../transcript-speakers.ts';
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
  type TranscriptSegment,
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
  transcript?: readonly TranscriptSegment[];
  slug: string;
  now?: Date;
}

export interface AssembleResult {
  workflow: WorkflowT;
  fixes: string[];
  dropped: number;
}

function answerEvidence(q: SegQA, grade: Evidence['grade'], recordingId: string): Evidence {
  return { kind: 'qa', grade, t: q.answerT, frameId: null, clickId: null, qaId: q.id, quote: q.answer, recordingId };
}

export function assembleWorkflow(inp: AssembleInputs): AssembleResult {
  const framesById = new Map(inp.frames.map(f => [f.id, f]));
  const clicksById = new Map(inp.clicks.map((c) => [c.id, c] as const));
  // A recording may cover independent procedures. Only carry unassigned answers if
  // the task actually cites them and the question was asked during that task.
  const scoped = inp.qa.filter(q => q.taskId === inp.task.id ||
    (q.taskId === null && q.t >= inp.task.start && q.t <= inp.task.end));
  const qaById = new Map(scoped.map((q) => [q.id, q] as const));
  const beforeOf = new Map(inp.frames.filter((f) => f.kind === 'before' && f.clickId).map((f) => [f.clickId as string, f.id] as const));
  let dropped = 0;

  // Evidence: keep only references that exist; a click without a valid frame gets its before frame; never invent.
  const cleanEvidence = (evs: readonly DraftEvidence[]): Evidence[] => {
    const out: Evidence[] = [];
    const seen = new Set<string>();
    // One click and its before image are a single observation, even when cited in reverse order.
    const citedClicks = new Set(evs.filter(e => e.kind === 'click' && e.clickId && clicksById.has(e.clickId)).map(e => e.clickId));
    for (const ev of evs) {
      if (ev.kind === 'qa') {
        const q = ev.qaId ? qaById.get(ev.qaId) : undefined;
        if (!q?.answer?.trim() || seen.has('qa:' + q.id)) {
          dropped++;
          continue;
        }
        seen.add('qa:' + q.id);
        out.push(answerEvidence(q, ev.grade, inp.recordingId));
        continue;
      }
      const cited = ev.frameId ? framesById.get(ev.frameId.replace(/-zoom$/, '')) : undefined;
      const click = ev.kind === 'click' && ev.clickId ? clicksById.get(ev.clickId) : undefined;
      const frame = !click && ev.kind !== 'speech' ? cited : undefined;
      const quote = !click && !frame ? ev.quote?.trim() || null : null;
      // A cross-app navigation can have a different destination. Only the actual before
      // frame describes the click. An after frame stands on its own, with its own clock.
      if (frame && ((ev.clickId && clicksById.has(ev.clickId) && ev.clickId !== frame.clickId) ||
        (frame.kind === 'before' && frame.clickId && citedClicks.has(frame.clickId)))) {
        dropped++;
        continue;
      }
      if (!frame && !click && (!quote || (inp.transcript && (ev.t === null || !speechCitation(inp.transcript, ev.t, quote))))) {
        dropped++;
        continue;
      }
      const kind = click ? 'click' : frame ? 'screen' : 'speech';
      const t = click?.t ?? frame?.t ?? ev.t;
      const clickId = click?.id ?? null;
      const frameId = click ? beforeOf.get(click.id) ?? null : frame?.id ?? null;
      // The same observation cannot provide independent support twice. Zoom
      // crops, duplicate model citations and repeated quotes share a source.
      const key = kind === 'click' ? 'click:' + clickId : kind === 'screen' ? 'frame:' + frameId : JSON.stringify([t, quote]);
      if (seen.has(key)) {
        dropped++;
        continue;
      }
      seen.add(key);
      out.push({
        kind,
        grade: ev.grade,
        t,
        frameId,
        clickId,
        qaId: null,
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
  const links = new Map<string, Set<string>>();
  const link = (id: string, steps: string[]) => {
    const ids = links.get(id) ?? new Set<string>();
    for (const step of steps) if (nodeIds.has(step)) ids.add(step);
    links.set(id, ids);
  };
  for (const k of inp.draft.knowledge) {
    if (k.kind === 'qa' || k.qaId) {
      // Repeated wording isn't an identity. An unkeyed quote can only resolve
      // to one exact exchange. Never publish the extractor's substitute answer.
      const matches = k.qaId ? [] : scoped.filter(q => q.question === k.question && q.answer === k.answer && q.t === k.t);
      const q = k.qaId ? qaById.get(k.qaId) : matches.length === 1 ? matches[0] : null;
      if (q) link(q.id, k.nodeIds);
      else dropped++;
      continue;
    }
    // A claimed quotation is stronger than an unquoted inference. Never turn
    // a rejected quotation (e.g. "approved for production") into project advice.
    if (k.quote && inp.transcript && (k.t === null || !speechCitation(inp.transcript, k.t, k.quote))) {
      dropped++;
      continue;
    }
    knowledge.push({
      id: `k${knowledge.length + 1}`, kind: k.kind, text: k.text, question: null, answer: null,
      asker: null, answerer: null, t: k.t, nodeIds: k.nodeIds.filter(id => nodeIds.has(id)),
      quote: k.quote, recordingId: inp.recordingId,
    });
  }
  for (const n of nodes) for (const e of n.evidence) if (e.qaId) link(e.qaId, [n.id]);
  for (const q of scoped) {
    if (!links.has(q.id) && q.taskId === null) continue;
    const linked = [...(links.get(q.id) ?? [])];
    const answer = q.answer?.trim() ? q.answer : null;
    knowledge.push({
      id: `k${knowledge.length + 1}`, kind: 'qa', text: answer ?? q.question, question: q.question,
      answer, asker: q.asker, answerer: answer ? q.answerer : null, t: q.t,
      nodeIds: linked, quote: null, recordingId: inp.recordingId,
    });
    if (!answer) continue;
    for (const id of linked) {
      const n = nodes.find(x => x.id === id);
      if (!n || n.type === 'start' || n.type === 'end' || n.evidence.some(e => e.qaId === q.id)) continue;
      n.evidence.push(answerEvidence(q, 'high', inp.recordingId));
    }
  }
  for (const n of nodes) n.confidence = nodeConfidence(n);

  const repaired = repairGraph({ nodes, edges });
  const now = (inp.now ?? new Date()).toISOString();
  const used = new Set<string>();
  for (const n of repaired.nodes) for (const v of [n.title, n.value, n.detail, n.expect]) for (const m of (v ?? '').matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) used.add(m[1] as string);
  const parameters = inp.draft.parameters.filter((p) => p.name.trim()).map((p) => ({ ...p, name: p.name.replace(/[{}\s]/g, '') }));
  for (const name of used) if (!parameters.some((p) => p.name === name)) parameters.push({ name, description: name.replace(/_/g, ' '), examples: [] });

  const whenToUse = inp.draft.whenToUse.filter(s => s.trim());
  if (!whenToUse.length && inp.task.trigger?.trim()) whenToUse.push(inp.task.trigger.trim());
  const wf: WorkflowT = {
    schema: WORKFLOW_SCHEMA,
    slug: inp.slug,
    title: inp.draft.title.trim() || inp.task.title,
    summary: inp.draft.summary.trim() || inp.task.goal,
    goal: inp.draft.goal.trim() || inp.task.goal,
    whenToUse,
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
