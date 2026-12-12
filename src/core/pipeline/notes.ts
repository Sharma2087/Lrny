// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage "notes" (reasoning): decisions, action items with owners, and the facts, rules and risks that were stated.
// Who spoke comes from the transcript (code). Long logs use the same overlapping windows as segment; items repeated
// in two windows are kept once.
import { speechCitation } from '../transcript-speakers.ts';
import { contentKey as norm } from '../util/content-key.ts';
import type { LLMProvider } from '../llm/types.ts';
import { NOTES_SCHEMA, NotesResult, type MeetingNotes, type SegmentResult, type Session, type SpeakerStat, type TranscriptSegment } from '../schemas.ts';
import { addUsage, fmtT, type PipelineContext } from './context.ts';
import { renderLine, type EvidenceLine } from './evidence.ts';
import { NOTES_SYSTEM } from './prompts.ts';
import { segmentHeader, splitWindows } from './segment.ts';

/** Talk time per named speaker. Unnamed channels take the participant's name for that channel. */
export function speakerStats(segments: readonly TranscriptSegment[], participants: Session['participants']): SpeakerStat[] {
  const byName = new Map<string, SpeakerStat>();
  const lastEnd = new Map<string, number>();
  for (const s of [...segments].sort((a,b) => a.start - b.start)) {
    let name = s.speaker?.trim();
    if (!name && (s.channel === 'left' || s.channel === 'right')) {
      const assigned = participants.filter(p => p.channel === s.channel && p.name.trim());
      if (assigned.length === 1) name = assigned[0]!.name.trim();
    }
    if (!name) continue;
    const stat = byName.get(name) ?? { name, seconds: 0, turns: 0, firstT: s.start };
    const end = lastEnd.get(name) ?? s.start;
    stat.seconds += Math.max(0, s.end - Math.max(end, s.start));
    lastEnd.set(name, Math.max(end, s.end));
    stat.turns++;
    stat.firstT = Math.min(stat.firstT, s.start);
    byName.set(name, stat);
  }
  return [...byName.values()].map((s) => ({ ...s, seconds: Math.round(s.seconds * 10) / 10 })).sort((a, b) => b.seconds - a.seconds);
}

/** Join summaries in order. Identical wording can have a different speaker, task, owner or due date. */
export function mergeNotes(parts: readonly NotesResult[]): NotesResult {
  const once = <T extends { text: string; taskId: string | null }>(items: T[], context: (x: T) => unknown[]): T[] => {
    const seen = new Set<string>();
    return items.filter((x) => {
      const text = norm(x.text);
      const k = JSON.stringify([text, x.taskId, ...context(x)]);
      if (!text || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const topics = [...new Map(parts.flatMap((p) => p.topics).map((t) => [norm(t), t.trim()] as const)).values()].filter(Boolean).slice(0, 8);
  return {
    summary: parts.map((p) => p.summary.trim()).filter(Boolean).join(' '),
    topics,
    decisions: once(parts.flatMap((p) => p.decisions), d => [d.madeBy]).map((d, i) => ({ ...d, id: `d${i + 1}` })),
    actions: once(parts.flatMap((p) => p.actions), a => [a.owner, a.due]).map((a, i) => ({ ...a, id: `a${i + 1}` })),
    facts: once(parts.flatMap((p) => p.facts), f => [f.kind, f.speaker]).map((f, i) => ({ ...f, id: `f${i + 1}` })),
  };
}

export async function writeNotes(ctx: PipelineContext, provider: LLMProvider, lines: readonly EvidenceLine[], seg: SegmentResult, transcript: readonly TranscriptSegment[]): Promise<NotesResult> {
  if (!lines.some((l) => l.kind === 'SPEECH')) {
    // Nothing was said: no decisions or commitments to find, so no model call.
    const titles = seg.tasks.map((t) => t.title);
    return { summary: titles.length ? `Shows how to ${titles.map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join('; ')}.` : '', topics: [], decisions: [], actions: [], facts: [] };
  }
  const tasks = seg.tasks.map((t) => `${t.id}: ${t.title} [${fmtT(t.start)}–${fmtT(t.end)}]`).join('\n') || '(none found)';
  const windows = splitWindows(lines.map(renderLine));
  const parts: NotesResult[] = [];
  for (const [i, w] of windows.entries()) {
    ctx.emit({ type: 'progress', stage: 'notes', done: i, total: windows.length });
    const span = windows.length > 1 ? `\nThis is part ${i + 1} of ${windows.length} of a long log (parts overlap); report what is in this part.\n` : '';
    const r = await provider.generate({
      system: NOTES_SYSTEM,
      prompt: `${segmentHeader(ctx.session)}\n${span}\nTASKS\n${tasks}\n\nEVIDENCE LOG\n${w.join('\n')}`,
      images: [],
      schema: NotesResult,
      schemaName: 'meeting_notes',
      signal: ctx.signal,
    });
    addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
    ctx.emit({ type: 'usage', ...ctx.usage });
    const source = (item: { t: number | null; quote: string | null }) =>
      item.quote?.trim() && item.t !== null ? speechCitation(transcript, item.t, item.quote) : null;
    parts.push({
      ...r.value,
      decisions: r.value.decisions.map(d => {
        const cue = source(d);
        return { ...d, madeBy: cue?.speaker ?? null, quote: cue ? d.quote : null };
      }),
      actions: r.value.actions.map(a => ({ ...a, quote: source(a) ? a.quote : null })),
      facts: r.value.facts.map(f => {
        const cue = source(f);
        return { ...f, speaker: cue?.speaker ?? null, quote: cue ? f.quote : null };
      }),
    });
  }
  ctx.emit({ type: 'progress', stage: 'notes', done: windows.length, total: windows.length });
  const merged = mergeNotes(parts);
  const duration = ctx.session.media.durationSec ?? Infinity;
  const taskIds = new Set(seg.tasks.map((t) => t.id));
  const fix = <T extends { t: number | null; taskId: string | null }>(x: T): T => ({
    ...x,
    t: x.t === null || !Number.isFinite(x.t) ? null : Math.max(0, Math.min(duration, x.t)),
    taskId: x.taskId && taskIds.has(x.taskId) ? x.taskId : null,
  });
  const out = { ...merged, decisions: merged.decisions.map(fix), actions: merged.actions.map(fix), facts: merged.facts.map(fix) };
  ctx.emit({ type: 'log', message: `Notes: ${out.decisions.length} decision(s), ${out.actions.length} action item(s), ${out.facts.length} fact(s).` });
  return out;
}

/** The notes file next to the recording. */
export function meetingNotes(session: Session, notes: NotesResult, seg: SegmentResult, transcript: readonly TranscriptSegment[], workflows: string[], now = new Date()): MeetingNotes {
  return {
    schema: NOTES_SCHEMA,
    recordingId: session.id,
    createdAt: now.toISOString(),
    ...notes,
    people: speakerStats(transcript, session.participants),
    qa: seg.qa,
    workflows,
  };
}
