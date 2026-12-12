// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Merging another recording of the same task into an existing workflow. The model only aligns nodes; code merges,
// adds support counts and compounds confidence. A merge that changes anything a person reviewed (steps, fields,
// knowledge, rules) turns an approved workflow back into a draft; pooled evidence and support counts don't.
import { contentKey as norm } from '../util/content-key.ts';
import { unionSurfaces, cleanUse } from '../service-access.ts';
import { compareReview, reviewBaseline } from '../workflow-review.ts';
import { nodeConfidence, outEdges, reachableFrom, repairGraph, validateGraph } from '../graph.ts';
import type { LLMProvider } from '../llm/types.ts';
import { AlignResult, Workflow, type AlignResult as AlignResultT, type Workflow as WorkflowT, type WorkflowNode } from '../schemas.ts';
import { ALIGN_SYSTEM } from './prompts.ts';

function nodeLine(n: WorkflowNode): string {
  const target = n.target?.label ? ` [${n.target.role ?? 'control'} “${n.target.label}”]` : '';
  return `${n.id} (${n.type}) ${n.title}${target}${n.app ? ` — ${n.app}` : ''}${n.question ? ` — decides: ${n.question}` : ''}`;
}

export async function alignWorkflows(provider: LLMProvider, existing: WorkflowT, incoming: WorkflowT, signal?: AbortSignal): Promise<{ align: AlignResultT; inputTokens: number; outputTokens: number; cached: boolean }> {
  const prompt = [
    `EXISTING workflow “${existing.title}”: ${existing.summary}`,
    ...existing.nodes.map(nodeLine),
    '',
    `NEW draft “${incoming.title}”: ${incoming.summary}`,
    ...incoming.nodes.map(nodeLine),
    '',
    `Return a pair for every NEW node id: ${incoming.nodes.map((n) => n.id).join(', ')}.`,
  ].join('\n');
  const r = await provider.generate({ system: ALIGN_SYSTEM, prompt, images: [], schema: AlignResult, schemaName: 'align_nodes', signal });
  return { align: r.value, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, cached: r.cached };
}

export interface MergeResult {
  workflow: WorkflowT;
  added: string[];
  matched: number;
  /** Questions the new recording answered differently: both answers are kept and a person reviews them. */
  changedAnswers: number;
  /** New steps that didn't rejoin the existing path (another way of doing a step): kept as notes, not steps. */
  notPlaced: number;
}

/** What a person reviews: everything but evidence, support counts, confidence and ids. */
function reviewedContent(w: WorkflowT): string {
  return JSON.stringify({
    nodes: w.nodes.map(({ evidence: _e, support: _s, confidence: _c, confirmed: _f, ...rest }) => rest),
    edges: w.edges.map((e) => [e.from, e.to, e.label]),
    knowledge: w.knowledge.map((k) => [k.kind, k.text, k.question, k.answer]),
    apps: w.apps,
    rules: w.rules,
    whenToUse: w.whenToUse,
    parameters: w.parameters,
  });
}

export function mergeWorkflows(existing: WorkflowT, incoming: WorkflowT, align: AlignResultT, now = new Date()): MergeResult {
  const wf: WorkflowT = structuredClone(existing);
  const before = reviewedContent(wf);
  const existingIds = new Set(wf.nodes.map((n) => n.id));
  const startId = wf.nodes.find((n) => n.type === 'start')?.id;
  const endId = wf.nodes.find((n) => n.type === 'end')?.id;
  const map = new Map<string, string>();
  for (const p of align.pairs) if (p.existingId && existingIds.has(p.existingId)) map.set(p.newId, p.existingId);
  for (const n of incoming.nodes) {
    if (n.type === 'start' && startId) map.set(n.id, startId);
    if (n.type === 'end' && endId && !map.has(n.id)) map.set(n.id, endId);
  }

  // Matched steps: pool the evidence, count the support (once per recording), fill gaps.
  const repeat = incoming.sources.length > 0 && incoming.sources.every((s) => wf.sources.some((x) => x.recordingId === s.recordingId && x.taskId === s.taskId));
  let matched = 0;
  for (const n of incoming.nodes) {
    const id = map.get(n.id);
    if (!id) continue;
    const target = wf.nodes.find((x) => x.id === id);
    if (!target || target.type === 'start' || target.type === 'end') continue;
    matched++;
    if (!repeat) target.support += 1;
    for (const ev of n.evidence) {
      if (!target.evidence.some((e) => e.recordingId === ev.recordingId && e.kind === ev.kind && e.frameId === ev.frameId && e.clickId === ev.clickId && e.quote === ev.quote)) target.evidence.push(ev);
    }
    for (const k of ['detail', 'app', 'screen', 'target', 'action', 'value', 'example', 'why', 'expect', 'question'] as const) {
      if (target[k] === null && n[k] !== null) (target as Record<string, unknown>)[k] = n[k];
    }
    const surfaces = unionSurfaces(target.surfaces, n.surfaces);
    target.surfaces = surfaces.length ? surfaces : null;
    const uses = new Map<string, NonNullable<WorkflowNode['serviceUse']>>();
    for (const value of [target.serviceUse, ...(target.serviceAlternatives ?? []), n.serviceUse, ...(n.serviceAlternatives ?? [])]) {
      const clean = cleanUse(value);
      if (clean) uses.set(JSON.stringify(clean), clean);
    }
    const [primary, ...alternatives] = uses.values();
    target.serviceUse = primary ?? null;
    target.serviceAlternatives = alternatives.length ? alternatives : null;
    target.confidence = nodeConfidence(target);
  }

  // New steps get fresh ids and are spliced in along the incoming edges.
  const added: string[] = [];
  let counter = wf.nodes.length + 1;
  for (const n of incoming.nodes) {
    if (map.has(n.id)) continue;
    let id = n.id;
    while (existingIds.has(id) || [...map.values()].includes(id)) id = `n${counter++}`;
    map.set(n.id, id);
    existingIds.add(id);
    wf.nodes.push({ ...structuredClone(n), id, support: 1, confirmed: false, confidence: nodeConfidence(n) });
    added.push(id);
  }
  const addedSet = new Set(added);
  let eCounter = wf.edges.length + 1;
  const hasEdge = (from: string, to: string) => wf.edges.some((e) => e.from === from && e.to === to);
  for (const e of incoming.edges) {
    const from = map.get(e.from);
    const to = map.get(e.to);
    if (!from || !to || from === to || hasEdge(from, to)) continue;
    if (!addedSet.has(from) && !addedSet.has(to)) continue;
    wf.edges.push({ id: `e${eCounter++}`, from, to, label: e.label });
  }
  // An existing non-decision step that now has two next steps: if the new step leads back to the old next step,
  // the new step is an insertion — drop the old shortcut. Otherwise keep the old path.
  for (const n of wf.nodes) {
    if (n.type === 'decision' || addedSet.has(n.id)) continue;
    const outs = outEdges(wf, n.id);
    if (outs.length < 2) continue;
    const oldOut = outs.filter((e) => !addedSet.has(e.to));
    const newOut = outs.filter((e) => addedSet.has(e.to));
    for (const ne of newOut) {
      const reach = reachableFrom(wf, ne.to);
      const shortcut = oldOut.find((o) => reach.has(o.to));
      if (shortcut) wf.edges = wf.edges.filter((e) => e !== shortcut);
      else wf.edges = wf.edges.filter((e) => e !== ne);
    }
  }
  // New steps the existing path no longer reaches (another take did a step another way) would be re-attached by the
  // graph repair at the end of the workflow, as if they came after it. They become notes on the step they branched
  // from instead, for a person to turn into a decision if it matters.
  const reachable = startId ? reachableFrom(wf, startId) : new Set(wf.nodes.map((n) => n.id));
  const orphans = wf.nodes.filter((n) => addedSet.has(n.id) && !reachable.has(n.id));
  for (const o of orphans) {
    const from = incoming.edges.find((e) => map.get(e.to) === o.id && !addedSet.has(map.get(e.from) ?? ''));
    const anchor = from ? map.get(from.from) : undefined;
    wf.knowledge.push({ id: `k${wf.knowledge.length + 1}`, kind: 'tip', text: `Another recording did this differently here: “${o.title}”${o.detail ? ` — ${o.detail}` : ''}.`, question: null, answer: null, asker: null, answerer: null, t: null, nodeIds: anchor && anchor !== startId ? [anchor] : [], quote: null, recordingId: incoming.sources[0]?.recordingId ?? null });
  }
  const orphanIds = new Set(orphans.map((o) => o.id));
  wf.nodes = wf.nodes.filter((n) => !orphanIds.has(n.id));
  wf.edges = wf.edges.filter((e) => !orphanIds.has(e.from) && !orphanIds.has(e.to));
  for (const id of orphanIds) added.splice(added.indexOf(id), 1);

  const repaired = repairGraph(wf);
  wf.nodes = repaired.nodes;
  wf.edges = repaired.edges;

  let changedAnswers = 0;
  const nextKnowledgeId = () => {
    let n = wf.knowledge.length + 1;
    while (wf.knowledge.some((x) => x.id === `k${n}`)) n++;
    return `k${n}`;
  };
  for (const k of incoming.knowledge) {
    const nodeIds = k.nodeIds.map((id) => map.get(id)).filter((x): x is string => Boolean(x));
    const same = wf.knowledge.filter(x => x.kind === k.kind &&
      norm(x.question ?? x.text) === norm(k.question ?? k.text) &&
      (!nodeIds.length || !x.nodeIds.length || x.nodeIds.some(id => nodeIds.includes(id))));
    if (!same.length) {
      wf.knowledge.push({ ...k, id: nextKnowledgeId(), nodeIds });
      continue;
    }
    if (!k.answer) continue; // already known; nothing new
    const answered = same.filter((x) => x.answer);
    if (!answered.length) {
      // The question was open: this recording answers it.
      const open = same[0] as (typeof same)[number];
      wf.knowledge[wf.knowledge.indexOf(open)] = { ...k, id: open.id, nodeIds: [...new Set([...open.nodeIds, ...nodeIds])] };
      continue;
    }
    // Answered differently than most recently: kept (newest last), since a later meeting may have changed the answer.
    if (norm(answered[answered.length - 1]?.answer) !== norm(k.answer)) {
      changedAnswers++;
      wf.knowledge.push({ ...k, id: nextKnowledgeId(), nodeIds });
    }
  }
  for (const p of incoming.parameters) {
    const cur = wf.parameters.find((x) => x.name === p.name);
    if (cur) cur.examples = [...new Set([...cur.examples, ...p.examples])];
    else wf.parameters.push(p);
  }
  const union = (a: string[], b: string[]) => [...a, ...b.filter((x) => !a.some((y) => norm(y) === norm(x)))];
  wf.whenToUse = union(wf.whenToUse, incoming.whenToUse);
  wf.rules = union(wf.rules, incoming.rules);
  wf.apps = union(wf.apps, incoming.apps);
  wf.sources = [...wf.sources, ...incoming.sources.filter((s) => !wf.sources.some((x) => x.recordingId === s.recordingId && x.taskId === s.taskId))];
  // A later recording cannot inherit a person's checkmark on wording or branches it changed.
  if (wf.nodes.some((n) => n.confirmed)) {
    const changed = new Set(compareReview(reviewBaseline(existing), wf).edited.map((n) => n.id));
    for (const n of wf.nodes) if (n.confirmed && changed.has(n.id)) {
      n.confirmed = false;
      n.confidence = nodeConfidence(n);
    }
  }
  if (wf.status === 'approved' && reviewedContent(wf) !== before) {
    wf.status = 'draft';
    wf.approvedAt = null;
  }
  wf.version += 1;
  wf.updatedAt = now.toISOString();
  const errors = validateGraph(wf).filter((i) => i.severity === 'error');
  if (errors.length) throw new Error(`Merged workflow is invalid: ${errors.map((i) => i.message).join(' ')}`);
  return { workflow: Workflow.parse(wf), added, matched, changedAnswers, notPlaced: orphans.length };
}
