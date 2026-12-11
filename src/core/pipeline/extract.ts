// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stages 8 and 9 (reasoning): extract one task's workflow graph from its evidence, then a critic pass that checks
// every step against the evidence. Code supplies the facts the critic needs (uncited clicks, graph issues).
import { join } from 'node:path';
import { validateGraph } from '../graph.ts';
import type { LLMImage, LLMProvider } from '../llm/types.ts';
import {
  DraftWorkflow,
  VerifyResult,
  type ClickEvent,
  type DraftWorkflow as DraftWorkflowT,
  type FrameInfo,
  type FramePerception,
  type SegQA,
  type SegTask,
  type VerifyChange,
} from '../schemas.ts';
import { addUsage, fmtT, type PipelineContext } from './context.ts';
import { linesInSpan, renderEvidence, type EvidenceLine } from './evidence.ts';
import { draftGraph } from './assemble.ts';
import { EXTRACT_SYSTEM, VERIFY_SYSTEM } from './prompts.ts';

export const MAX_TASK_IMAGES = 10;
export const SPAN_PAD = 8;

export interface TaskInputs {
  task: SegTask;
  lines: EvidenceLine[];
  clicks: ClickEvent[];
  frames: FrameInfo[];
  qa: SegQA[];
}

export function taskInputs(task: SegTask, lines: readonly EvidenceLine[], clicks: readonly ClickEvent[], frames: readonly FrameInfo[], qa: readonly SegQA[]): TaskInputs {
  const lo = task.start - SPAN_PAD;
  const hi = task.end + SPAN_PAD;
  return {
    task,
    lines: linesInSpan(lines, task.start, task.end, SPAN_PAD),
    clicks: clicks.filter((c) => c.t >= lo && c.t <= hi),
    frames: frames.filter((f) => f.t >= lo && f.t <= hi),
    qa: qa.filter((x) => x.taskId === task.id || (x.taskId === null && x.t >= lo && x.t <= hi)),
  };
}

/** At most `max` images: click-before frames and frames showing alerts first, spread evenly in time within a class. */
export function selectTaskImages(frames: readonly FrameInfo[], perceptions: ReadonlyMap<string, FramePerception>, max = MAX_TASK_IMAGES, prefer: 'before' | 'after' = 'before'): FrameInfo[] {
  const rank = (f: FrameInfo) => {
    const alerts = (perceptions.get(f.id)?.alerts.length ?? 0) > 0;
    if (f.kind === prefer) return 0;
    if (alerts) return 1;
    if (f.kind === 'after' || f.kind === 'before') return 2;
    if (f.kind === 'change') return 3;
    return 4;
  };
  const classes = new Map<number, FrameInfo[]>();
  for (const f of [...frames].sort((a, b) => a.t - b.t)) classes.set(rank(f), [...(classes.get(rank(f)) ?? []), f]);
  const chosen: FrameInfo[] = [];
  for (const r of [...classes.keys()].sort((a, b) => a - b)) {
    const pool = classes.get(r) ?? [];
    const room = max - chosen.length;
    if (room <= 0) break;
    chosen.push(...spread(pool, room));
  }
  return chosen.sort((a, b) => a.t - b.t);
}

export function spread<T>(items: readonly T[], n: number): T[] {
  if (items.length <= n) return items.slice();
  if (n <= 0) return [];
  if (n === 1) return [items[Math.floor(items.length / 2)] as T];
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(items[Math.round((i * (items.length - 1)) / (n - 1))] as T);
  return out;
}

function clickList(inputs: TaskInputs): string {
  if (!inputs.clicks.length) return 'CLICKS: none recorded (imported video) — rely on FRAME lines and narration.';
  return [
    'CLICKS (id, time, control, app — window, frames):',
    ...inputs.clicks.map((c) => {
      const fs = inputs.frames.filter((f) => f.clickId === c.id);
      const label = c.control?.name ? `${c.control.role ?? 'control'} “${c.control.name}”` : 'unlabelled';
      return `${c.id} ${fmtT(c.t)} ${label} — ${c.app ?? '?'} — “${c.window ?? ''}” — ${fs.map((f) => `${f.kind} ${f.id}`).join(', ') || 'no frames'}`;
    }),
  ].join('\n');
}

function qaList(qa: readonly SegQA[]): string {
  if (!qa.length) return 'Q&A: none.';
  return ['Q&A (verbatim):', ...qa.map((x) => `${x.id} [${fmtT(x.t)}] ${x.asker ?? '?'} asked: “${x.question}” → ${x.answerer ?? '?'} answered${x.answerT !== null ? ` [${fmtT(x.answerT)}]` : ''}: ${x.answer ? `“${x.answer}”` : '(no answer)'}`)].join('\n');
}

function imageList(work: string, frames: readonly FrameInfo[]): { images: LLMImage[]; text: string } {
  return {
    images: frames.map((f) => ({ id: f.id, path: join(work, f.file), mediaType: 'image/jpeg' as const })),
    text: ['Images attached (in order): ' + frames.map((f) => `${f.id} (${f.kind}${f.clickId ? ` ${f.clickId}` : ''}, ${fmtT(f.t)})`).join(', ')].join('\n'),
  };
}

function taskHeader(ctx: PipelineContext, t: SegTask): string {
  return [
    `Recording: “${ctx.session.title}”${ctx.session.notes ? ` — about: ${ctx.session.notes}` : ''}`,
    `TASK ${t.id}: ${t.title}`,
    `Goal: ${t.goal}`,
    `Trigger: ${t.trigger ?? 'not stated'}`,
    `Span: ${fmtT(t.start)}–${fmtT(t.end)}; mode: ${t.mode}`,
  ].join('\n');
}

export async function extractTask(ctx: PipelineContext, provider: LLMProvider, inputs: TaskInputs, perceptions: ReadonlyMap<string, FramePerception>): Promise<DraftWorkflowT> {
  const chosen = selectTaskImages(inputs.frames, perceptions, Math.min(MAX_TASK_IMAGES, provider.capabilities.maxImages));
  const imgs = imageList(ctx.work, chosen);
  const prompt = [
    taskHeader(ctx, inputs.task),
    '',
    clickList(inputs),
    '',
    qaList(inputs.qa),
    '',
    imgs.text,
    '',
    `EVIDENCE LOG (task span ±${SPAN_PAD} s)`,
    renderEvidence(inputs.lines),
  ].join('\n');
  const r = await provider.generate({ system: EXTRACT_SYSTEM, prompt, images: imgs.images, schema: DraftWorkflow, schemaName: 'workflow_graph', signal: ctx.signal });
  addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
  ctx.emit({ type: 'usage', ...ctx.usage });
  return r.value;
}

/** Clicks in the task span that no node cites, excluding clicks with no control label and no visible change. */
export function uncitedClicks(draft: DraftWorkflowT, inputs: TaskInputs, perceptions: ReadonlyMap<string, FramePerception>): ClickEvent[] {
  const cited = new Set<string>();
  const citedFrames = new Set<string>();
  for (const n of draft.nodes)
    for (const ev of n.evidence) {
      if (ev.clickId) cited.add(ev.clickId);
      if (ev.frameId) citedFrames.add(ev.frameId);
    }
  return inputs.clicks.filter((c) => {
    if (cited.has(c.id)) return false;
    const fs = inputs.frames.filter((f) => f.clickId === c.id);
    if (fs.some((f) => citedFrames.has(f.id))) return false;
    const changed = fs.some((f) => f.kind === 'after' && perceptions.get(f.id)?.changed);
    return Boolean(c.control?.name) || changed;
  });
}

export async function verifyTask(
  ctx: PipelineContext,
  provider: LLMProvider,
  draft: DraftWorkflowT,
  inputs: TaskInputs,
  perceptions: ReadonlyMap<string, FramePerception>,
): Promise<{ draft: DraftWorkflowT; changes: VerifyChange[] }> {
  const uncited = uncitedClicks(draft, inputs, perceptions);
  const issues = validateGraph(draftGraph(draft)).filter((i) => i.severity === 'error');
  const chosen = selectTaskImages(inputs.frames, perceptions, Math.min(MAX_TASK_IMAGES, provider.capabilities.maxImages), 'after');
  const imgs = imageList(ctx.work, chosen);
  const prompt = [
    taskHeader(ctx, inputs.task),
    '',
    'DRAFT WORKFLOW (JSON)',
    JSON.stringify(draft, null, 1),
    '',
    uncited.length ? `UNCITED CLICKS (meaningful clicks no step cites):\n${uncited.map((c) => `${c.id} ${fmtT(c.t)} ${c.control?.role ?? 'control'} “${c.control?.name ?? '?'}” in ${c.app ?? '?'}`).join('\n')}` : 'UNCITED CLICKS: none.',
    '',
    issues.length ? `GRAPH ISSUES:\n${issues.map((i) => `- ${i.message}`).join('\n')}` : 'GRAPH ISSUES: none.',
    '',
    clickList(inputs),
    '',
    qaList(inputs.qa),
    '',
    imgs.text,
    '',
    `EVIDENCE LOG (task span ±${SPAN_PAD} s)`,
    renderEvidence(inputs.lines),
  ].join('\n');
  const r = await provider.generate({ system: VERIFY_SYSTEM, prompt, images: imgs.images, schema: VerifyResult, schemaName: 'verified_workflow', signal: ctx.signal });
  addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
  ctx.emit({ type: 'usage', ...ctx.usage });
  return { draft: r.value.workflow, changes: r.value.changes };
}
