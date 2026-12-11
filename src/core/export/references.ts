// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// references/: steps.md (every field and its evidence, plus one concrete run), knowledge.md, timeline.md
// (the evidence log) and transcript.md (speaker-labelled). Untrusted text is neutralised here too.
import { LOW_CONFIDENCE, nodeById, outEdges, readingOrder } from '../graph.ts';
import type { Evidence, Knowledge, TranscriptSegment, Workflow, WorkflowNode } from '../schemas.ts';
import {
  actionVerb,
  branchLabel,
  concreteValue,
  decisionQuestion,
  evidenceLine,
  fillParameters,
  framePath,
  isLowConfidence,
  layoutSteps,
  percent,
  stepRefs,
  time,
  whereOf,
  type StepLayout,
} from './common.ts';
import { DRAFT_LINE } from './skill.ts';
import { boldText, cleanText, code, fenced, neutralize, oneLine } from './sanitize.ts';

export interface ReferenceOptions {
  /** Pack-relative frame paths that exist (frames/<rec>/<id>.jpg, …-zoom.jpg); links only to these when given. */
  frames?: ReadonlySet<string>;
}

function doc(lines: string[]): string {
  return neutralize(lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n');
}

function header(wf: Workflow, what: string, intro: string): string[] {
  const lines = [`# ${oneLine(wf.title) || 'Recorded workflow'} – ${what}`, ''];
  if (wf.status === 'draft') lines.push(DRAFT_LINE, '');
  lines.push(intro, '');
  return lines;
}

// ---------------------------------------------------------------------------
// steps.md
// ---------------------------------------------------------------------------

export function renderStepsMd(wf: Workflow, opts: ReferenceOptions = {}): string {
  const layout = layoutSteps(wf);
  const lines = header(wf, 'steps', 'Every step with all of its fields and the evidence behind it. Step numbers match SKILL.md.');
  const ordered = readingOrder(wf).filter((n) => n.type !== 'start' && n.type !== 'end');
  const numbered = ordered.filter((n) => layout.numbers.has(n.id));
  const others = ordered.filter((n) => !layout.numbers.has(n.id));
  for (const n of numbered) lines.push(...stepBlock(wf, n, layout, opts));
  if (others.length) {
    lines.push('## Steps outside the main path', '', 'These steps cannot be reached from the start; review them in Lrny.', '');
    for (const n of others) lines.push(...stepBlock(wf, n, layout, opts));
  }
  lines.push(...concreteRun(wf, layout));
  return doc(lines);
}

function stepBlock(wf: Workflow, n: WorkflowNode, layout: StepLayout, opts: ReferenceOptions): string[] {
  const num = layout.numbers.get(n.id);
  const title = n.type === 'decision' ? `Decide → ${decisionQuestion(n)}` : oneLine(n.title) || 'Untitled step';
  const lines = [`## ${num ? `${num}. ` : ''}${title}`, ''];
  const field = (name: string, value: string | null | undefined) => {
    if (value) lines.push(`- ${name}: ${value}`);
  };
  field('Id', code(n.id));
  field('Type', n.action ? `${n.type} (${n.action.replace(/_/g, ' ')})` : n.type);
  field('Where', whereOf(n));
  if (n.target?.label) field('Control', `${boldText(n.target.label)}${n.target.role ? ` (${oneLine(n.target.role)})` : ''}`);
  else if (n.target?.role) field('Control role', oneLine(n.target.role));
  field('Question', n.question ? oneLine(n.question) : null);
  field('Value', n.value ? code(n.value) : null);
  field('Example (from the recording)', n.example ? code(n.example) : null);
  field('Detail', oneLine(cleanText(n.detail)));
  field('Expect', oneLine(n.expect));
  field('Why', oneLine(n.why));
  const conf = `${percent(n.confidence)}${n.confirmed ? ', confirmed by a person' : ''}${isLowConfidence(n, LOW_CONFIDENCE) ? ' – low, confirm with the human' : ''}`;
  field('Confidence', conf);
  field('Seen in', `${n.support} recording${n.support === 1 ? '' : 's'}`);
  const outs = outEdges(wf, n.id);
  const target = (id: string) => {
    const t = nodeById(wf, id);
    if (!t) return id;
    if (t.type === 'end') return 'the end';
    const tn = layout.numbers.get(id);
    return tn ? `step ${tn}` : `“${oneLine(t.title)}”`;
  };
  if (n.type === 'decision') {
    for (const e of outs) lines.push(`- ${branchLabel(e.label ?? '')} go to ${target(e.to)}`);
  } else if (outs[0]) field('Next', target(outs[0].to));
  lines.push('', 'Evidence:', '');
  if (!n.evidence.length) lines.push('- None.');
  for (const ev of n.evidence) lines.push(`- ${evidenceLine(ev)}${ev.quote ? ` – “${oneLine(ev.quote)}”` : ''}${frameLinks(ev, opts)}`);
  lines.push('');
  return lines;
}

function frameLinks(ev: Evidence, opts: ReferenceOptions): string {
  if (!ev.frameId || !ev.recordingId) return '';
  const links: string[] = [];
  const main = framePath(ev.recordingId, ev.frameId);
  const zoom = framePath(ev.recordingId, ev.frameId, true);
  if (!opts.frames || opts.frames.has(main)) links.push(`[frame](../${main})`);
  if (opts.frames?.has(zoom)) links.push(`[zoom](../${zoom})`);
  return links.length ? ` – ${links.join(' · ')}` : '';
}

/** Evidence that the recording showed (clicks and screens) inside a branch, up to the join. */
function shownScore(wf: Workflow, from: string, stop: string | null, decision: string): number {
  const seen = new Set<string>([decision]);
  const stack = [from];
  let score = 0;
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id) || id === stop) continue;
    seen.add(id);
    const n = nodeById(wf, id);
    if (!n) continue;
    for (const ev of n.evidence) score += ev.kind === 'click' ? 2 : ev.kind === 'screen' ? 1 : 0.1;
    for (const e of outEdges(wf, id)) stack.push(e.to);
  }
  return score;
}

function firstTime(n: WorkflowNode): number | null {
  const ts = n.evidence.map((e) => e.t).filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
  return ts.length ? Math.min(...ts) : null;
}

/** One concrete trajectory: the path the recording took, with the values it used. */
function concreteRun(wf: Workflow, layout: StepLayout): string[] {
  const start = wf.nodes.find((n) => n.type === 'start');
  if (!start) return [];
  const lines = ['## One concrete run', '', 'The path the recording took, with the values it used. At each decision it follows the branch the recording showed.', ''];
  const seen = new Set<string>();
  let cur: string | null = outEdges(wf, start.id)[0]?.to ?? null;
  let i = 0;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const n = nodeById(wf, cur);
    if (!n || n.type === 'end') break;
    i++;
    const t = time(firstTime(n));
    const num = layout.numbers.get(n.id);
    const ref = num ? ` (step ${num})` : '';
    if (n.type === 'decision') {
      const outs = outEdges(wf, n.id);
      const join = layout.ipdom.get(n.id) ?? null;
      let best = outs[0];
      let bestScore = -1;
      for (const e of outs) {
        const s = shownScore(wf, e.to, join, n.id);
        if (s > bestScore) {
          best = e;
          bestScore = s;
        }
      }
      lines.push(`${i}. ${t ? `[${t}] ` : ''}Decide → ${decisionQuestion(n)}${ref} – the recording took “${best ? branchLabel(best.label ?? '').replace(/:$/, '') : 'no branch'}”`);
      cur = best?.to ?? null;
      continue;
    }
    const parts = [fillParameters(oneLine(n.title), wf.parameters)];
    const label = oneLine(n.target?.label);
    if (label) parts.push(`${actionVerb(n.action) ?? 'Use'} ${boldText(label)}`);
    const value = concreteValue(n, wf.parameters);
    if (value) parts.push(`value ${code(value)}`);
    const where = whereOf(n);
    if (where) parts.push(`in ${where}`);
    lines.push(`${i}. ${t ? `[${t}] ` : ''}${parts.join(' – ')}${ref}`);
    cur = outEdges(wf, n.id)[0]?.to ?? null;
  }
  if (i === 0) lines.push('No steps yet.');
  lines.push('');
  return lines;
}

// ---------------------------------------------------------------------------
// knowledge.md
// ---------------------------------------------------------------------------

export function renderKnowledgeMd(wf: Workflow): string {
  const layout = layoutSteps(wf);
  const lines = header(wf, 'knowledge', 'Questions answered while the task was shown, and the tips, warnings and facts that go with the steps.');
  const groups: [Knowledge['kind'], string][] = [
    ['qa', 'Q&A'],
    ['warning', 'Warnings'],
    ['tip', 'Tips'],
    ['fact', 'Facts'],
  ];
  if (!wf.knowledge.length) lines.push('Nothing recorded.');
  for (const [kind, heading] of groups) {
    const items = wf.knowledge.filter((k) => k.kind === kind);
    if (!items.length) continue;
    lines.push(`## ${heading}`, '');
    for (const k of items) lines.push(...(kind === 'qa' ? qaBlock(wf, k, layout) : noteBlock(wf, k, layout)));
    lines.push('');
  }
  return doc(lines);
}

function provenance(k: Knowledge): string {
  return [time(k.t) ? `at ${time(k.t)}` : '', k.recordingId ? `recording ${k.recordingId}` : ''].filter(Boolean).join(', ');
}

function qaBlock(wf: Workflow, k: Knowledge, layout: StepLayout): string[] {
  const q = oneLine(k.question) || oneLine(k.text);
  const lines = [`### ${q || 'Question'}`, ''];
  lines.push(`- Asked by: ${oneLine(k.asker) || 'unknown'}`);
  lines.push(`- Answered by: ${oneLine(k.answerer) || (k.answer ? 'unknown' : 'nobody yet')}`);
  lines.push(`- Answer: ${oneLine(k.answer) || (k.text && oneLine(k.text) !== q ? oneLine(k.text) : 'Not answered in the recording.')}`);
  if (k.quote) lines.push(`- Quote: “${oneLine(k.quote)}”`);
  const prov = provenance(k);
  if (prov) lines.push(`- When: ${prov}`);
  const refs = stepRefs(k.nodeIds, wf, layout.numbers);
  if (refs) lines.push(`- Applies to: ${refs}`);
  lines.push('');
  return lines;
}

function noteBlock(wf: Workflow, k: Knowledge, layout: StepLayout): string[] {
  const extra = [
    k.quote ? `“${oneLine(k.quote)}”` : '',
    provenance(k),
    stepRefs(k.nodeIds, wf, layout.numbers),
  ].filter(Boolean);
  return [`- ${oneLine(k.text)}${extra.length ? ` (${extra.join('; ')})` : ''}`];
}

// ---------------------------------------------------------------------------
// timeline.md and transcript.md
// ---------------------------------------------------------------------------

type Window = [number, number];

/** The stretches of a recording this workflow covers: its task spans, knowledge and evidence times. */
export function coveredWindows(wf: Workflow, recordingId: string, single: boolean): Window[] | null {
  const mine = (id: string | null) => id === recordingId || (single && id === null);
  const wins: Window[] = [];
  for (const s of wf.sources) if (s.recordingId === recordingId) wins.push([s.start - 8, s.end + 8]);
  if (!wins.length) return null;
  for (const k of wf.knowledge) if (mine(k.recordingId) && typeof k.t === 'number') wins.push([k.t - 20, k.t + 20]);
  for (const n of wf.nodes) for (const ev of n.evidence) if (mine(ev.recordingId) && typeof ev.t === 'number') wins.push([ev.t - 5, ev.t + 5]);
  return wins;
}

const inWindows = (t: number, wins: Window[] | null) => !wins || wins.some(([a, b]) => t >= a && t <= b);

/** "[01:23] CLICK …" or "[1:02:03.5] …" → seconds. */
export function lineTime(line: string): number | null {
  const m = /^\s*\[(\d+):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d+))?\]/.exec(line);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return (c === null ? a * 60 + b : a * 3600 + b * 60 + c) + frac;
}

function recordingTitle(wf: Workflow, id: string): string {
  const s = wf.sources.find((x) => x.recordingId === id);
  return s && oneLine(s.title) ? `${oneLine(s.title)} (${id})` : id;
}

function spanNote(wf: Workflow, id: string): string {
  const spans = wf.sources.filter((s) => s.recordingId === id).map((s) => `${time(s.start)}–${time(s.end)}`);
  return spans.length ? `The task runs ${spans.join(', ')}; only the parts this workflow covers are shown.` : 'The whole recording.';
}

export function renderTimelineMd(wf: Workflow, recordings: readonly { id: string; evidenceLog: readonly string[] }[]): string {
  const lines = header(wf, 'timeline', 'The evidence log of each recording this workflow came from: SPEECH, CLICK, APP, TYPING, KEY, SCROLL, MARKER and FRAME lines on the video clock.');
  if (!recordings.length) lines.push('No recording is attached to this workflow.');
  for (const r of recordings) {
    const wins = coveredWindows(wf, r.id, recordings.length === 1);
    const kept: string[] = [];
    let keep = true;
    for (const raw of r.evidenceLog) {
      const line = cleanText(raw).replace(/\n/g, ' ');
      if (!line) continue;
      const t = lineTime(line);
      if (t !== null) keep = inWindows(t, wins);
      if (keep) kept.push(line);
    }
    lines.push(`## ${recordingTitle(wf, r.id)}`, '', spanNote(wf, r.id), '');
    lines.push(kept.length ? fenced(kept.join('\n')) : 'Nothing was logged.', '');
  }
  return doc(lines);
}

export function speakerOf(seg: TranscriptSegment): string {
  const s = oneLine(seg.speaker);
  if (s) return s;
  if (seg.channel === 'left') return 'Me';
  if (seg.channel === 'right') return 'Them';
  return 'Speaker';
}

export function renderTranscriptMd(wf: Workflow, recordings: readonly { id: string; transcript: readonly TranscriptSegment[] }[]): string {
  const lines = header(wf, 'transcript', 'What was said while the task was shown, by speaker, with times on the video clock.');
  if (!recordings.length) lines.push('No recording is attached to this workflow.');
  for (const r of recordings) {
    const wins = coveredWindows(wf, r.id, recordings.length === 1);
    const segs = [...r.transcript]
      .filter((s) => oneLine(s.text) && (inWindows(s.start, wins) || inWindows(s.end, wins)))
      .sort((a, b) => a.start - b.start);
    lines.push(`## ${recordingTitle(wf, r.id)}`, '', spanNote(wf, r.id), '');
    if (!segs.length) lines.push('Nothing was said.');
    for (const s of segs) lines.push(`- [${time(s.start)}] ${boldText(`${speakerOf(s)}:`)} ${oneLine(s.text)}`);
    lines.push('');
  }
  return doc(lines);
}
