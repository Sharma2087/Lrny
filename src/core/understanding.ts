// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What Lrny knows about a workflow, what it assumed, and what it needs from its owner — one view built from
// the workflow, its automation brief and dry run, and the questions on file. Pure, shared with the renderer.
import type { Automation, DryRunResult, Fact, OwnerQuestion, Workflow, WorkflowNode } from './schemas.ts';

/** Confidence in words. Shown with the reason, never as a bare percentage. */
export type Band = 'likely' | 'unsure' | 'guess';
export const BAND_LABEL: Record<Band, string> = { likely: 'Likely', unsure: 'Unsure', guess: 'A guess' };

export function confidenceBand(confidence: number | null | undefined): Band {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return 'guess';
  return confidence >= 0.75 ? 'likely' : confidence >= 0.45 ? 'unsure' : 'guess';
}

/** Where a step stands for an agent: clear, walked on an assumption, waiting for its owner, or not rehearsed yet. */
export type Readiness = 'ready' | 'assumed' | 'needs-you' | 'unknown';

export interface Assumed {
  /** Stable within one view: the question's id, or "walk:<node>". */
  id: string;
  nodeId: string | null;
  text: string;
  confidence: number | null;
  band: Band;
  /** Why it had to assume (the dry run's note, or why the question matters). */
  because: string | null;
  /** The open question whose answer settles it, when there is one. */
  questionId: string | null;
  from: OwnerQuestion['source'];
}

export interface KnownAnswer {
  questionId: string;
  nodeId: string | null;
  question: string;
  answer: string;
  /** The answer was the asker's own assumption, confirmed by a person. */
  confirmedAssumption: boolean;
  by: string | null;
  at: string | null;
}

export interface Understanding {
  steps: { total: number; ready: number; assumed: number; needsYou: number; unknown: number; confirmed: number };
  /** Q&A, tips and warnings taken from the recordings (who asked, who answered). */
  knowledge: number;
  answers: KnownAnswer[];
  assumed: Assumed[];
  /** Open questions, the ones about a step an agent is blocked on first. */
  needs: OwnerQuestion[];
  readiness: Record<string, Readiness>;
  /** The dry run's verdict, adjusted for answers given since; unknown without a current dry run. */
  verdict: 'ready' | 'needs-answers' | 'not-ready' | 'unknown';
}

const isStep = (n: WorkflowNode) => n.type === 'action' || n.type === 'check' || n.type === 'decision';

/** A rehearsal covers every branch. Keep the least certain result for a
 * repeated step, including when opening a brief from an older version. */
export function assessRehearsal(wf: Workflow, run: DryRunResult) {
  const steps = wf.nodes.filter(isStep);
  const nodes = new Map(steps.map(n => [n.id, n]));
  const worst = new Map<string, DryRunResult['walkthrough'][number]>();
  const rank = { ready: 0, unclear: 1, blocked: 2 };
  for (const entry of run.walkthrough) {
    const node = nodes.get(entry.nodeId);
    if (!node) continue;
    if (node.serviceAlternatives?.length) {
      worst.set(node.id, { ...entry, outcome: 'blocked', note: 'Recordings disagree about the service or target. Resolve access before continuing.', assumption: null, confidence: null });
      continue;
    }
    const prior = worst.get(entry.nodeId);
    if (!prior || rank[entry.outcome] > rank[prior.outcome]) worst.set(entry.nodeId, entry);
  }
  const missing = steps.filter(n => !worst.has(n.id)).map(n => n.id);
  const walkthrough = [...worst.values()];
  let verdict = run.verdict;
  if (!walkthrough.length || (verdict === 'ready' && missing.length)) verdict = 'not-ready';
  if (verdict === 'ready' && (run.gaps.length || walkthrough.some(w => w.outcome !== 'ready'))) verdict = 'needs-answers';
  return { run: { ...run, walkthrough, verdict }, missing };
}

/**
 * `current` = the brief was written for this version of the workflow. An older dry run still shows its assumptions
 * (they are the latest ones on file), but no step counts as ready on its word.
 */
export function understand(wf: Workflow, automation: Automation | null, questions: readonly OwnerQuestion[], current = true): Understanding {
  const steps = wf.nodes.filter(isStep);
  const ids = new Set(steps.map((n) => n.id));
  const open = questions.filter((q) => q.status === 'open');
  const answered = questions.filter((q) => q.status === 'answered');
  const briefAt = automation?.createdAt ?? '';
  // A step with an answer newer than the dry run is settled, whatever the dry run said about it.
  const settled = new Set(answered.filter((q) => q.nodeId && (q.answeredAt ?? '') > briefAt).map((q) => q.nodeId as string));
  const openByNode = new Map<string, OwnerQuestion>();
  for (const q of open) if (q.nodeId && ids.has(q.nodeId) && !openByNode.has(q.nodeId)) openByNode.set(q.nodeId, q);

  const assumed: Assumed[] = [];
  const assumedNodes = new Set<string>();
  for (const q of open) {
    if (!q.assumption) continue;
    assumed.push({ id: q.id, nodeId: q.nodeId, text: q.assumption, confidence: q.confidence, band: confidenceBand(q.confidence), because: q.why, questionId: q.id, from: q.source });
    if (q.nodeId) assumedNodes.add(q.nodeId);
  }
  const assessment = automation?.dryRun ? assessRehearsal(wf, automation.dryRun) : null;
  const walk = new Map((assessment?.run.walkthrough ?? []).map((w) => [w.nodeId, w] as const));
  for (const w of walk.values()) {
    if (w.outcome !== 'unclear' || !w.assumption || !ids.has(w.nodeId) || assumedNodes.has(w.nodeId) || settled.has(w.nodeId)) continue;
    assumed.push({ id: `walk:${w.nodeId}`, nodeId: w.nodeId, text: w.assumption, confidence: w.confidence, band: confidenceBand(w.confidence), because: w.note, questionId: openByNode.get(w.nodeId)?.id ?? null, from: 'dry-run' });
    assumedNodes.add(w.nodeId);
  }
  // The shakiest first: that is where a wrong guess is most likely.
  assumed.sort((a, b) => (a.confidence ?? 0) - (b.confidence ?? 0));

  const readiness: Record<string, Readiness> = {};
  for (const n of steps) {
    const w = walk.get(n.id);
    const q = openByNode.get(n.id);
    if (n.serviceAlternatives?.length) readiness[n.id] = 'needs-you';
    else if (current && assessment && !w && !q) readiness[n.id] = 'unknown';
    else if (settled.has(n.id) && !q && w?.outcome !== 'blocked') readiness[n.id] = 'ready';
    else if (w?.outcome === 'blocked') readiness[n.id] = 'needs-you';
    // An assumption from the question itself, or from the dry run's walk of the same step: an agent goes on.
    else if (assumedNodes.has(n.id)) readiness[n.id] = 'assumed';
    else if (q) readiness[n.id] = 'needs-you';
    else if (w?.outcome === 'unclear') readiness[n.id] = 'assumed';
    else if (n.confirmed || (current && w?.outcome === 'ready')) readiness[n.id] = 'ready';
    else readiness[n.id] = 'unknown';
  }
  const count = (r: Readiness) => steps.filter((n) => readiness[n.id] === r).length;

  const rank = (q: OwnerQuestion) => (q.nodeId && readiness[q.nodeId] === 'needs-you' ? 0 : q.assumption ? 2 : 1);
  const needs = [...open].sort((a, b) => rank(a) - rank(b) || (a.confidence ?? 0) - (b.confidence ?? 0));

  const dry = assessment?.run.verdict;
  // Confirming an instruction doesn't rehearse the branch or establish access.
  let verdict: Understanding['verdict'] = open.length ? 'needs-answers' : 'unknown';
  if (assessment && current) {
    if (dry === 'not-ready') verdict = 'not-ready';
    else if (open.length || count('needs-you') || count('assumed') || dry === 'needs-answers') verdict = 'needs-answers';
    else verdict = 'ready';
  }

  return {
    steps: { total: steps.length, ready: count('ready'), assumed: count('assumed'), needsYou: count('needs-you'), unknown: count('unknown'), confirmed: steps.filter((n) => n.confirmed).length },
    knowledge: wf.knowledge.length,
    answers: answered.map((q) => ({
      questionId: q.id,
      nodeId: q.nodeId,
      question: q.question,
      answer: q.answer ?? '',
      confirmedAssumption: Boolean(q.assumption) && same(q.assumption, q.answer),
      by: q.answeredBy,
      at: q.answeredAt,
    })),
    assumed,
    needs,
    readiness,
    verdict,
  };
}

const same = (a: string | null, b: string | null) => (a ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === (b ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** A project's understanding: its workflows' together, plus where its facts stand. */
export interface ProjectUnderstanding {
  workflows: number;
  steps: Understanding['steps'];
  /** Workflows a dry run found ready, with nothing open. */
  readyWorkflows: number;
  answers: number;
  assumed: number;
  needs: number;
  facts: { approved: number; drafts: number; flagged: number };
}

export function understandProject(parts: readonly Understanding[], facts: readonly Fact[]): ProjectUnderstanding {
  const steps = { total: 0, ready: 0, assumed: 0, needsYou: 0, unknown: 0, confirmed: 0 };
  for (const u of parts) for (const k of Object.keys(steps) as (keyof typeof steps)[]) steps[k] += u.steps[k];
  return {
    workflows: parts.length,
    steps,
    readyWorkflows: parts.filter((u) => u.verdict === 'ready').length,
    answers: parts.reduce((n, u) => n + u.answers.length, 0),
    assumed: parts.reduce((n, u) => n + u.assumed.length, 0),
    needs: parts.reduce((n, u) => n + u.needs.length, 0),
    facts: {
      approved: facts.filter((f) => f.status === 'approved').length,
      drafts: facts.filter((f) => f.status === 'draft').length,
      flagged: facts.filter((f) => f.status !== 'rejected' && f.flags.length > 0).length,
    },
  };
}

/** One workflow's line in a project's automation overview. */
export interface WorkflowReadiness {
  slug: string;
  title: string;
  status: Workflow['status'];
  /** A brief and dry run exist for the current version of the workflow. */
  rehearsed: boolean;
  verdict: Understanding['verdict'];
  steps: Understanding['steps'];
  assumed: Assumed[];
  /** Titles of the steps the assumptions are about, by node id. */
  assumedSteps: Record<string, string>;
  open: number;
  answers: number;
}

export function workflowReadiness(wf: Workflow, automation: Automation | null, questions: readonly OwnerQuestion[]): WorkflowReadiness {
  const current = automation !== null && automation.workflowVersion === wf.version;
  const u = understand(wf, automation, questions, current);
  return { slug: wf.slug, title: wf.title, status: wf.status, rehearsed: current && automation?.dryRun != null, verdict: u.verdict, steps: u.steps, assumed: u.assumed, assumedSteps: Object.fromEntries(u.assumed.flatMap((a) => { const n = a.nodeId ? wf.nodes.find((x) => x.id === a.nodeId) : undefined; return n ? [[n.id, n.type === 'decision' ? n.question || n.title : n.title]] : []; })), open: u.needs.length, answers: u.answers.length };
}
