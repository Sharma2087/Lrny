// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Helpers shared by the SKILL.md, references and index renderers: step numbers, labels, parameters, times.
import { immediatePostDominators, nodeById, outEdges, structure, type StepItem } from '../graph.ts';
import type { Evidence, Parameter, Workflow, WorkflowNode } from '../schemas.ts';
import { formatTime } from '../../shared/time.ts';
import { oneLine } from './sanitize.ts';

export interface StepLayout {
  items: StepItem[];
  /** nodeId → step number ("3", "3a.1", …) as shown in SKILL.md. */
  numbers: Map<string, string>;
  ipdom: Map<string, string | null>;
}

export function layoutSteps(wf: Workflow): StepLayout {
  const items = structure(wf);
  const numbers = new Map<string, string>();
  const visit = (list: StepItem[]) => {
    for (const it of list) {
      if (it.kind === 'goto') continue;
      numbers.set(it.node.id, it.number);
      if (it.kind === 'decision') for (const b of it.branches) visit(b.items);
    }
  };
  visit(items);
  return { items, numbers, ipdom: immediatePostDominators(wf) };
}

/** Steps that agents act on (everything except start and end). */
export function stepNodes(wf: Workflow): WorkflowNode[] {
  return wf.nodes.filter((n) => n.type !== 'start' && n.type !== 'end');
}

export interface WorkflowStats {
  steps: number;
  decisions: number;
  /** Mean confidence over action/check/decision nodes, 0..1. */
  confidence: number;
  lowConfidence: number;
}

export function workflowStats(wf: Workflow, low: number): WorkflowStats {
  const steps = stepNodes(wf);
  const mean = steps.length ? steps.reduce((s, n) => s + n.confidence, 0) / steps.length : 1;
  return {
    steps: steps.length,
    decisions: steps.filter((n) => n.type === 'decision').length,
    confidence: Math.round(mean * 1000) / 1000,
    lowConfidence: steps.filter((n) => !n.confirmed && n.confidence < low).length,
  };
}

const GENERIC_END = /^(end|done|finish|finished|complete|completed)\.?$/i;

/** A terminal can be a handoff or an unresolved stop. Never imply the task succeeded. */
export function branchEnding(node: WorkflowNode): string {
  const title = oneLine(node.title);
  return title && !GENERIC_END.test(title) ? sentence(title) + ' End this path here.' : 'End this path here.';
}

const LOWER_FIRST = /^(a|an|the|yes|no|not|it|its|there|this|that|these|those|they|we|you|none|some|any|only|both|either|neither|nothing|something)\b/;

/** "If OOMKilled:" — keeps a label that already starts with If/When/Otherwise/Else. */
export function branchLabel(label: string): string {
  const t = oneLine(label).replace(/[.:]+$/, '');
  if (!t) return 'Otherwise:';
  if (/^(if|when|otherwise|else|unless)\b/i.test(t)) return t.charAt(0).toUpperCase() + t.slice(1) + ':';
  const lowered = LOWER_FIRST.test(t.charAt(0).toLowerCase() + t.slice(1)) && /^[A-Z]([a-z]|\s)/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
  return `If ${lowered}:`;
}

/** Adds a full stop unless the text already ends with punctuation. */
export function sentence(text: string): string {
  return !text || /[.!?…:;]$/.test(text) ? text : `${text}.`;
}

export function decisionQuestion(node: WorkflowNode): string {
  const q = oneLine(node.question);
  if (q) return q;
  return oneLine(node.title).replace(/^decide\s*(→|->|:)?\s*/i, '') || oneLine(node.title);
}

const VERBS: Record<string, string> = {
  click: 'Click',
  double_click: 'Double-click',
  right_click: 'Right-click',
  type: 'Type into',
  select: 'Select from',
  key: 'Press in',
  scroll: 'Scroll in',
  open: 'Open',
  navigate: 'Go to',
  wait: 'Wait for',
  read: 'Read',
};

export function actionVerb(action: WorkflowNode['action']): string | null {
  return action ? (VERBS[action] ?? null) : null;
}

export function whereOf(node: WorkflowNode): string {
  return [oneLine(node.app), oneLine(node.screen)].filter(Boolean).join(' › ');
}

export function percent(x: number): string {
  return `${Math.round(Math.max(0, Math.min(1, x)) * 100)}%`;
}

export function isLowConfidence(node: WorkflowNode, low: number): boolean {
  return node.type !== 'start' && node.type !== 'end' && !node.confirmed && node.confidence < low;
}

/** Replaces {{name}} with the parameter's first example (one concrete trajectory). */
export function fillParameters(text: string, params: readonly Parameter[]): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, name: string) => {
    const p = params.find((x) => x.name === name || x.name === `{{${name}}}`);
    return p?.examples[0] ?? m;
  });
}

export function hasParameter(text: string | null): boolean {
  return !!text && /\{\{\s*[^{}]+?\s*\}\}/.test(text);
}

/** The concrete value a step used in the recording. */
export function concreteValue(node: WorkflowNode, params: readonly Parameter[]): string | null {
  if (node.example) return node.example;
  if (node.value) return fillParameters(node.value, params);
  return null;
}

export function paramToken(name: string): string {
  const bare = name.replace(/^\{\{\s*|\s*\}\}$/g, '');
  return `{{${bare}}}`;
}

export function time(t: number | null | undefined): string {
  return t === null || t === undefined || !Number.isFinite(t) ? '' : formatTime(t);
}

/** Step references like "step 3" / "steps 2a.1, 4"; titles for steps outside the numbered walk. */
export function stepRefs(nodeIds: readonly string[], wf: Workflow, numbers: Map<string, string>): string {
  const parts: string[] = [];
  for (const id of nodeIds) {
    const num = numbers.get(id);
    if (num) parts.push(num);
    else {
      const n = nodeById(wf, id);
      if (n && n.type !== 'start' && n.type !== 'end') parts.push(`“${oneLine(n.title)}”`);
    }
  }
  if (!parts.length) return '';
  return `${parts.length > 1 ? 'steps' : 'step'} ${parts.join(', ')}`;
}

/** The pack-relative path of a cited frame. */
export function framePath(recordingId: string, frameId: string, zoom = false): string {
  return `frames/${recordingId}/${frameId}${zoom ? '-zoom' : ''}.jpg`;
}

/** A single path segment that is safe to join under a folder. */
export function isSafeSegment(s: string | null | undefined): s is string {
  return !!s && s.length <= 200 && !/[/\\\u0000:]/.test(s) && s !== '.' && s !== '..' && !s.startsWith('.');
}

export function evidenceLine(ev: Evidence): string {
  const parts = [`${ev.kind} (${ev.grade})`];
  const t = time(ev.t);
  if (t) parts.push(`at ${t}`);
  if (ev.recordingId) parts.push(`recording ${ev.recordingId}`);
  if (ev.frameId) parts.push(`frame ${ev.frameId}`);
  if (ev.clickId) parts.push(`click ${ev.clickId}`);
  if (ev.qaId) parts.push(`Q&A ${ev.qaId}`);
  return parts.join(', ');
}

/** The first node a walk of branch items leads to once its items are done (null after a decision or goto). */
export function branchTerminal(wf: Workflow, items: StepItem[], firstTarget: string): string | null {
  const last = items[items.length - 1];
  if (!last) return firstTarget;
  if (last.kind === 'step') return outEdges(wf, last.node.id)[0]?.to ?? null;
  return null;
}
