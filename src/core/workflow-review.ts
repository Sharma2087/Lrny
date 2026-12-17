// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The approved text the reviewer can compare with a later take. Evidence and confidence may grow without changing an instruction.
import { speechCitation } from './transcript-speakers.ts';
import { workflowAccess } from './service-access.ts';
import { nodeConfidence } from './graph.ts';
import { approveWorkflow } from './review.ts';
import type { Evidence, TranscriptSegment, Workflow, WorkflowNode } from './schemas.ts';

export const REVIEW_BASELINE = 'review-baseline.json';
export type ReviewFields = Record<string, string>;
export interface ReviewBaseline {
  version: number;
  steps: { id: string; title: string; fields: ReviewFields }[];
  workflow: ReviewFields;
}
export interface FieldChange { label: string; before: string; after: string }
export interface ReviewChanges {
  version: number;
  added: string[];
  removed: string[];
  edited: { id: string; fields: FieldChange[] }[];
  workflow: FieldChange[];
}

export interface ReviewPosition { queue: string[]; index: number; outcomes: Record<string, string>; version: number }

/** Return to the same step after an answer. Revisit invalidated checks, including steps previously approved together. */
export function afterQuestionReview(position: ReviewPosition | undefined, before: Workflow, after: Workflow): ReviewPosition | undefined {
  if (!position || position.version !== before.version || before.slug !== after.slug) return;
  const steps = reviewableSteps(after);
  const ids = new Set(steps.map(s => s.id));
  const prior = reviewableSteps(before);
  if (ids.size !== prior.length || prior.some(s => !ids.has(s.id))) return;
  const confirmed = new Set(prior.filter(s => s.confirmed).map(s => s.id));
  const reopened = new Set(steps.filter(s => !s.confirmed && confirmed.has(s.id)).map(s => s.id));
  const outcomes = { ...position.outcomes };
  for (const id of reopened) delete outcomes[id];
  const past = position.queue.slice(0, position.index).filter(id => !reopened.has(id));
  const rest = position.queue.slice(position.index);
  const revisit = [...reopened].filter(id => !rest.includes(id));
  return { version: after.version, index: past.length, queue: [...past, ...rest, ...revisit], outcomes };
}

export const reviewableSteps = (wf: Workflow) => wf.nodes.filter((n) => n.type !== 'start' && n.type !== 'end');

function destination(wf: Workflow, id: string): string {
  const n = wf.nodes.find((step) => step.id === id);
  return n ? n.title + ' (' + id + ')' : id;
}

function stepFields(n: WorkflowNode, wf: Workflow): ReviewFields {
  return {
    Title: n.title, Type: n.type, Question: n.question ?? '', Instruction: n.detail ?? '',
    ...((n.serviceUse || n.surfaces?.length || n.serviceAlternatives?.length) ? {
      'Service access': [n.serviceUse, ...(n.serviceAlternatives ?? [])].filter(v => v != null).map(v => [v.service, v.tool, v.component, v.scope, ...v.operations].filter(Boolean).join(' · ')).join(' / '),
      'Recorded interfaces': (n.surfaces ?? []).map(s => s.value).join(', '),
    } : {}),
    App: n.app ?? '', Screen: n.screen ?? '', Target: n.target?.label ?? '', Role: n.target?.role ?? '',
    Action: n.action ?? '', Value: n.value ?? '', Example: n.example ?? '', Reason: n.why ?? '', Expected: n.expect ?? '',
    'Next steps': wf.edges.filter((e) => e.from === n.id).map((e) => [e.label, destination(wf, e.to)].filter(Boolean).join(' → ')).join('\n'),
    Knowledge: wf.knowledge.filter((k) => k.nodeIds.includes(n.id)).map((k) => [k.question, k.answer ?? k.text, k.answerer].filter(Boolean).join(' · ')).join('\n'),
  };
}

export function reviewBaseline(wf: Workflow): ReviewBaseline {
  return {
    version: wf.version,
    steps: reviewableSteps(wf).map((n) => ({ id: n.id, title: n.title, fields: stepFields(n, wf) })),
    workflow: {
      Title: wf.title, Summary: wf.summary, Goal: wf.goal, 'When to use': wf.whenToUse.join('\n'), Rules: wf.rules.join('\n'),
      Apps: wf.apps.join(', '),
      Parameters: wf.parameters.map((p) => [p.name, p.description, ...p.examples].filter(Boolean).join(' · ')).join('\n'),
      Knowledge: wf.knowledge.map((k) => [k.kind, k.question, k.answer, k.text, k.asker, k.answerer, ...k.nodeIds].filter(Boolean).join(' · ')).join('\n'),
      'First step': wf.edges.filter((e) => wf.nodes.find((n) => n.id === e.from)?.type === 'start').map((e) => destination(wf, e.to)).join('\n'),
    },
  };
}

function changes(before: ReviewFields, after: ReviewFields): FieldChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).map((k) => ({ label: k, before: before[k] ?? '', after: after[k] ?? '' }));
}

export function compareReview(base: ReviewBaseline, wf: Workflow): ReviewChanges {
  const now = reviewBaseline(wf);
  const old = new Map(base.steps.map((s) => [s.id, s]));
  const ids = new Set(now.steps.map((s) => s.id));
  return {
    version: base.version,
    added: now.steps.filter((s) => !old.has(s.id)).map((s) => s.id),
    removed: base.steps.filter((s) => !ids.has(s.id)).map((s) => s.title),
    edited: now.steps.flatMap((s) => {
      const was = old.get(s.id);
      const fields = was ? changes(was.fields, s.fields) : [];
      return fields.length ? [{ id: s.id, fields }] : [];
    }),
    workflow: changes(base.workflow, now.workflow),
  };
}

/** A check belongs to the instruction the person saw, including its branch destinations and linked answers. */
export function resetEditedChecks(before: Workflow, after: Workflow): Workflow {
  if (before === after || !after.nodes.some(n => n.confirmed)) return after;
  const changes = compareReview(reviewBaseline(before), after);
  const changed = new Set([...changes.added, ...changes.edited.map(n => n.id)]);
  if (!after.nodes.some(n => n.confirmed && changed.has(n.id))) return after;
  return { ...after, nodes: after.nodes.map(n => {
    if (!n.confirmed || !changed.has(n.id)) return n;
    const next = { ...n, confirmed: false };
    return { ...next, confidence: nodeConfidence(next) };
  }) };
}

/** Editing an approved access contract requires a new explicit workflow approval before publication. */
export function reviewAfterEdit(before: Workflow, after: Workflow): Workflow {
  if (before.status === 'draft') return resetEditedChecks(before, after);
  if (before === after || JSON.stringify(workflowAccess(before)) === JSON.stringify(workflowAccess(after))) return after;
  return resetEditedChecks(before, { ...after, status: 'draft', approvedAt: null });
}

type Speech = Pick<TranscriptSegment, 'start' | 'end' | 'text' | 'speaker'>;


/** Only a cited quote or a single speaker at the cited moment can attribute speech to a person. */
export function evidenceSpeaker(ev: Evidence, transcript: readonly Speech[]): string | null {
  if (ev.kind !== 'speech' && ev.kind !== 'qa') return null;
  return speechCitation(transcript, ev.t, ev.quote)?.speaker ?? null;
}

export function reviewSpeakers(wf: Workflow, transcripts: Map<string, readonly Speech[]>): Record<string, (string | null)[]> {
  const sources = [...new Set(wf.sources.map((s) => s.recordingId))];
  return Object.fromEntries(reviewableSteps(wf).map((n) => [n.id, n.evidence.map((e) => {
    const id = e.recordingId ?? (sources.length === 1 ? sources[0] : null);
    return id ? evidenceSpeaker(e, transcripts.get(id) ?? []) : null;
  })]));
}

/** Confirmations and workflow approval do not invalidate a rehearsal of the same instructions. */
export function sameRehearsalInputs(before: Workflow, after: Workflow): boolean {
  const inputs = (wf: Workflow) => ({
    ...wf, status: null, version: null, approvedAt: null, updatedAt: null,
    nodes: wf.nodes.map((n) => ({ ...n, confidence: null, confirmed: null })),
  });
  return JSON.stringify(inputs(before)) === JSON.stringify(inputs(after));
}

/** UI approval is for the exact revision whose steps the reviewer checked. CLI approval is explicit separately. */
export function approveReviewedWorkflow(wf: Workflow, expectedVersion: number): Workflow {
  if (wf.version !== expectedVersion) throw new Error('This workflow changed since you opened it. Review the latest version before approving.');
  if (wf.status !== 'approved' && reviewableSteps(wf).some((s) => !s.confirmed)) throw new Error('Review the remaining steps before approving this workflow.');
  return approveWorkflow(wf);
}
