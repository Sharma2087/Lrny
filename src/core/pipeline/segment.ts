// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 7 (reasoning): the tasks in the recording and every question with its answer, asker and answerer.
// Logs above 120k characters are processed in overlapping windows; tasks with the same title merge and Q&A ids are remapped.
import { speechCitation } from '../transcript-speakers.ts';
import { contentKey as norm } from '../util/content-key.ts';
import type { LLMProvider } from '../llm/types.ts';
import { SegmentResult, type SegQA, type SegTask, type Session, type TranscriptSegment } from '../schemas.ts';
import { addUsage, fmtT, type PipelineContext } from './context.ts';
import { renderLine, type EvidenceLine } from './evidence.ts';
import { SEGMENT_SYSTEM } from './prompts.ts';

export const MAX_SEGMENT_CHARS = 120_000;
const WINDOW_CHARS = 100_000;
const OVERLAP_CHARS = 20_000;

/** Splits rendered lines into overlapping windows of whole lines. */
export function splitWindows(lines: readonly string[], maxChars = MAX_SEGMENT_CHARS, windowChars = WINDOW_CHARS, overlapChars = OVERLAP_CHARS): string[][] {
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= maxChars) return [lines.slice()];
  const windows: string[][] = [];
  let start = 0;
  while (start < lines.length) {
    let size = 0;
    let end = start;
    while (end < lines.length && size + (lines[end] as string).length + 1 <= windowChars) size += (lines[end++] as string).length + 1;
    if (end === start) end = start + 1;
    windows.push(lines.slice(start, end));
    if (end >= lines.length) break;
    // Step back by the overlap so a task crossing the boundary is seen whole in one window.
    let back = 0;
    let next = end;
    while (next > start + 1 && back < overlapChars) back += (lines[--next] as string).length + 1;
    start = next;
  }
  return windows;
}

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'from', 'it', 'its']);
const words = (s: string) => new Set(norm(s).split(' ').filter((w) => w && !STOP.has(w)));

/** Overlapping windows name the same task slightly differently ("Triage a failed build" / "Triage and resolve a failed build"). */
export function similarTitles(a: string, b: string): boolean {
  // Opposite conditions often have almost every word in common.
  const conditions = (title: string) => norm(title).match(/\b(?:no|not|never|without|unless|except)\b|[<>]=?|[≤≥]|[+-]?\d+(?:\.\d+)?/gu) ?? [];
  if (JSON.stringify(conditions(a)) !== JSON.stringify(conditions(b))) return false;
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter) >= 0.6;
}

/** Bumped when the window merge changes, so cached segment results are re-merged. */
export const SEGMENT_MERGE_VERSION = 'merge-3';

/** Merges per-window results: same-title tasks become one (union of spans); Q&A deduplicated and renumbered. */
export function mergeSegments(parts: readonly SegmentResult[]): SegmentResult {
  const tasks: SegTask[] = [];
  const qa: SegQA[] = [];

  for (const part of parts) {
    // Only merge across windows with overlapping times. Distinct procedures in a single result
    // can have the same name, especially repeat demonstrations on different systems.
    const priorTasks = tasks.slice();
    const priorQuestions = qa.slice();
    const remap = new Map<string, string>();
    for (const t of part.tasks) {
      const k = norm(t.title);
      const existing = priorTasks.find(x => overlapRatio(x, t) > 0 && norm(x.title) === k)
        ?? priorTasks.find(x => overlapRatio(x, t) > 0 && similarTitles(x.title, t.title));
      if (existing) {
        priorTasks.splice(priorTasks.indexOf(existing), 1);
        existing.start = Math.min(existing.start, t.start);
        existing.end = Math.max(existing.end, t.end);
        if (existing.mode !== t.mode) existing.mode = 'mixed';
        existing.trigger ??= t.trigger;
        remap.set(t.id, existing.id);
      } else {
        const id = `t${tasks.length + 1}`;
        const copy = { ...t, id };
        tasks.push(copy);
        remap.set(t.id, id);
      }
    }
    for (const item of part.qa) {
      const taskId = item.taskId ? (remap.get(item.taskId) ?? null) : null;
      const dup = priorQuestions.find(x => x.taskId === taskId && Math.abs(x.t - item.t) < 1 &&
        x.asker === item.asker && norm(x.question) === norm(item.question) &&
        (!x.answer || !item.answer || (norm(x.answer) === norm(item.answer) && x.answerer === item.answerer)));
      if (dup) {
        if (!dup.answer && item.answer) Object.assign(dup, { answer: item.answer, answerer: item.answerer, answerT: item.answerT });
        priorQuestions.splice(priorQuestions.indexOf(dup), 1);
        continue;
      }
      qa.push({ ...item, id: `q${qa.length + 1}`, taskId });
    }
  }
  return { tasks: tasks.sort((a, b) => a.start - b.start), qa: qa.sort((a, b) => a.t - b.t) };
}

function overlapRatio(a: SegTask, b: SegTask): number {
  const inter = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const shorter = Math.max(1e-6, Math.min(a.end - a.start, b.end - b.start));
  return inter / shorter;
}

const SOURCE_LINE: Record<Session['source'], string> = {
  live: 'Source: a live recording with a click log.',
  import: 'Source: an imported video (no click log; FRAME lines come from detected screen changes).',
  link: 'Source: a web page (a video or meeting) played from a link and recorded by VisualLearner (no click log; FRAME lines come from detected screen changes).',
};

export function segmentHeader(session: Session): string {
  const people = session.participants.map((p) => `${p.name}${p.role === 'me' ? ' (the person who recorded)' : ''}`).join(', ');
  return [
    `Recording: “${session.title}”`,
    session.notes ? `What it is about (from the person who recorded): ${session.notes}` : null,
    people ? `Participants: ${people}` : null,
    SOURCE_LINE[session.source],
  ]
    .filter(Boolean)
    .join('\n');
}

/** Speaker names and verbatim answers come from the same transcript as graph citations. */
export function groundQuestion(q: SegQA, transcript: readonly TranscriptSegment[]): SegQA {
  const question = speechCitation(transcript, q.t, q.question);
  const answer = question && q.answer && q.answerT !== null && q.answerT >= q.t
    ? speechCitation(transcript, q.answerT, q.answer) : null;
  return {
    ...q, asker: question?.speaker ?? null, answerer: answer?.speaker ?? null,
    answer: answer ? q.answer : null, answerT: answer ? q.answerT : null,
  };
}

export async function segmentRecording(ctx: PipelineContext, provider: LLMProvider, lines: readonly EvidenceLine[], transcript: readonly TranscriptSegment[]): Promise<SegmentResult> {
  const rendered = lines.map(renderLine);
  const windows = splitWindows(rendered);
  const parts: SegmentResult[] = [];
  for (const [i, w] of windows.entries()) {
    ctx.emit({ type: 'progress', stage: 'segment', done: i, total: windows.length });
    const span = windows.length > 1 ? `\nThis is part ${i + 1} of ${windows.length} of a long log (parts overlap); report tasks and questions in this part.\n` : '';
    const r = await provider.generate({
      system: SEGMENT_SYSTEM,
      prompt: `${segmentHeader(ctx.session)}\n${span}\nEVIDENCE LOG\n${w.join('\n')}`,
      images: [],
      schema: SegmentResult,
      schemaName: 'segment_recording',
      signal: ctx.signal,
    });
    addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
    ctx.emit({ type: 'usage', ...ctx.usage });
    let unsupported = 0;
    const qa = r.value.qa.map(q => {
      const checked = groundQuestion(q, transcript);
      if (q.answer && !checked.answer) unsupported++;
      return checked;
    });
    if (unsupported) ctx.warn('segment', `Left ${unsupported} answer(s) open because the words or timing could not be verified.`, 'Check the transcript before using these answers.');
    parts.push({ ...r.value, qa });
  }
  ctx.emit({ type: 'progress', stage: 'segment', done: windows.length, total: windows.length });
  const merged = mergeSegments(parts);
  const duration = ctx.session.media.durationSec ?? Infinity;
  for (const t of merged.tasks) {
    t.start = Math.max(0, Math.min(duration, t.start, t.end));
    t.end = Math.min(duration, Math.max(t.start, t.end));
  }
  ctx.emit({ type: 'log', message: `Found ${merged.tasks.length} task(s): ${merged.tasks.map((t) => `${t.title} [${fmtT(t.start)}–${fmtT(t.end)}]`).join('; ')}` });
  return merged;
}
