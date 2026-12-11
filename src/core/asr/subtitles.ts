// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Imported transcripts: WebVTT and SRT to transcript segments, and back. Reads Teams `<v Name>` voice tags and
// `Name: text` speaker prefixes (SRT, Zoom VTT), and merges cues that continue one utterance.
import type { TranscriptSegment } from '../schemas.ts';

export interface ParseSubtitleOptions {
  /** Merge continuation cues (default true). */
  merge?: boolean;
  /** Largest silence between two cues that still continue one utterance (seconds). */
  maxGapSec?: number;
  /** A merged segment never grows beyond this (seconds), except for cues Teams split from one utterance. */
  maxMergedSec?: number;
}

interface Line {
  voice: string | null;
  text: string;
  /** Started with "- " (SRT convention for a change of speaker inside one cue). */
  dash: boolean;
}

interface Cue {
  start: number;
  end: number;
  /** Teams cue ids look like "<guid>/<utterance>-<part>"; parts of one utterance share this key. */
  utterance: string | null;
  lines: Line[];
}

interface Seg extends TranscriptSegment {
  utterance: string | null;
}

const TIME = String.raw`(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?`;
const TIMING = new RegExp(String.raw`^\s*(${TIME})\s*-->\s*(${TIME})`);

export function parseTimestamp(s: string): number {
  const parts = s.trim().replace(',', '.').split(':');
  let sec = 0;
  for (const p of parts) sec = sec * 60 + Number(p);
  return Number.isFinite(sec) ? sec : NaN;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function cleanText(s: string): string {
  return decodeEntities(
    s
      .replace(/<[^>\n]*>/g, '') // <c.color>, <b>, <i>, <00:00:01.500>, <lang en>, <font …>
      .replace(/\{\\[^}]*\}/g, ''), // {\an8} and other ASS overrides
  )
    .replace(/[​‎‏﻿]/g, '')
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

/** Splits a cue payload into lines, each with the `<v>` voice in effect (an unclosed `<v>` lasts to the end of the cue). */
function voiceLines(payload: string): Line[] {
  const out: Line[] = [];
  const re = /<v(?:\.[^\s>]*)?(?:\s+([^>]*))?>|<\/v\s*>/gi;
  let voice: string | null = null;
  let last = 0;
  const pushText = (raw: string, v: string | null) => {
    for (const l of raw.split('\n')) {
      let text = cleanText(l);
      let dash = false;
      text = text.replace(/^>>\s*/, '');
      if (/^[-–]\s+\S/.test(text)) {
        dash = true;
        text = text.replace(/^[-–]\s+/, '');
      }
      if (text) out.push({ voice: v, text, dash });
    }
  };
  for (const m of payload.matchAll(re)) {
    pushText(payload.slice(last, m.index), voice);
    last = m.index + m[0].length;
    voice = m[0].startsWith('</') ? null : cleanText(m[1] ?? '') || null;
  }
  pushText(payload.slice(last), voice);
  return out;
}

function parseCues(text: string): Cue[] {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const cues: Cue[] = [];
  for (const block of src.split(/\n[ \t]*\n+/)) {
    const lines = block.split('\n').map((l) => l.replace(/\s+$/, ''));
    while (lines.length && !lines[0]) lines.shift();
    const first = lines[0];
    if (first === undefined) continue;
    if (/^WEBVTT\b/.test(first) || /^NOTE(\s|$)/.test(first) || /^(STYLE|REGION)\s*$/.test(first)) continue;
    const ti = lines.findIndex((l) => TIMING.test(l));
    if (ti < 0) {
      // A blank line inside an SRT cue: the orphaned text belongs to the cue before it.
      const prev = cues.at(-1);
      if (prev && !/^\d+$/.test(first.trim())) prev.lines.push(...voiceLines(lines.join('\n')));
      continue;
    }
    const m = TIMING.exec(lines[ti] ?? '');
    if (!m) continue;
    const start = parseTimestamp(m[1] ?? '');
    const end = parseTimestamp(m[2] ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const id = lines.slice(0, ti).join(' ').trim();
    const um = /^(.*\S)\/(\d+)-(\d+)$/.exec(id);
    cues.push({ start, end: Math.max(start, end), utterance: um ? `${um[1]}/${um[2]}` : null, lines: voiceLines(lines.slice(ti + 1).join('\n')) });
  }
  return dedupeRolling(cues);
}

/** YouTube-style rolling captions repeat the previous line at the top of each cue, plus 10 ms snapshot cues. */
function dedupeRolling(cues: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const prev = out.at(-1);
    if (prev) {
      const prevLast = prev.lines.at(-1)?.text;
      const prevAll = prev.lines.map((l) => l.text).join(' ');
      const all = c.lines.map((l) => l.text).join(' ');
      if (c.end - c.start < 0.05 && (all === prevAll || prevAll.includes(all) || all.includes(prevAll))) continue;
      if (c.lines.length >= 2 && prevLast !== undefined && c.lines[0]?.text === prevLast) c.lines.shift();
    }
    if (c.lines.length) out.push(c);
  }
  return out;
}

const NOT_SPEAKERS = new Set(
  'note notes step warning error tip tips example question answer q a update important reminder todo fyi ps re subject caution info summary result output input http https www translation edit edited source chapter part section'.split(' '),
);
const PARTICLES = new Set('de da del della di du van von der den la le al el bin ibn ten ter st.'.split(' '));
const NUMBERED = /^(speaker|participant|guest|person|unknown|interviewer|interviewee|caller|agent|customer)[ _]?\d+$/i;

/** "Maya Chen: text" → ["Maya Chen", "text"]; null when the prefix does not look like a person. */
function speakerPrefix(text: string): [string, string] | null {
  const m = /^(?:\[([^\]]{1,40})\]|([^:\[\]]{1,40}?))\s*:\s+(\S.*)$/.exec(text);
  if (!m) return null;
  const name = (m[1] ?? m[2] ?? '').trim();
  const rest = (m[3] ?? '').trim();
  if (!name || !rest) return null;
  if (NUMBERED.test(name) || /^SPEAKER_\d+$/.test(name)) return [name, rest];
  if (/[?!,;"“”]/.test(name)) return null;
  const words = name.split(/\s+/);
  if (words.length > 4) return null;
  if (NOT_SPEAKERS.has(name.toLowerCase())) return null;
  for (const [i, w] of words.entries()) {
    if (/^\(.*\)$/.test(w)) continue; // "Maya (Contoso)"
    if (/^\p{Lu}/u.test(w)) continue;
    if (i > 0 && PARTICLES.has(w.toLowerCase())) continue;
    return null;
  }
  if (/\d/.test(name)) return null;
  return [name, rest];
}

function assignSpeakers(cues: Cue[]): void {
  const counts = new Map<string, number>();
  let plain = 0;
  let prefixed = 0;
  for (const c of cues)
    for (const l of c.lines) {
      if (l.voice) continue;
      plain++;
      const p = speakerPrefix(l.text);
      if (p) {
        prefixed++;
        counts.set(p[0], (counts.get(p[0]) ?? 0) + 1);
      }
    }
  // A lone "Name:" could be ordinary prose; a dialogue (two names, a repeated name, or mostly-prefixed lines) is not.
  const dialogue = counts.size >= 2 || (plain > 0 && prefixed / plain >= 0.5);
  const accepted = (name: string) => dialogue || (counts.get(name) ?? 0) >= 2 || NUMBERED.test(name);
  for (const c of cues)
    for (const l of c.lines) {
      if (l.voice) continue;
      const p = speakerPrefix(l.text);
      if (p && accepted(p[0])) {
        l.voice = p[0];
        l.text = p[1];
      }
    }
}

/** Speaker-homogeneous pieces of one cue, with the cue's time split by text length. */
function cueSegments(c: Cue): Seg[] {
  const pieces: { speaker: string | null; text: string }[] = [];
  let current: string | null = null;
  for (const [i, l] of c.lines.entries()) {
    // A prefix-less wrapped line continues the speaker above it; a dash line starts a new turn.
    const speaker: string | null = l.voice ?? (l.dash || i === 0 ? null : current);
    const prev = pieces.at(-1);
    if (prev && prev.speaker === speaker && !l.dash) prev.text = joinText(prev.text, l.text);
    else pieces.push({ speaker, text: l.text });
    current = speaker;
  }
  const kept = pieces.filter((p) => p.text && !isSoundOnly(p.text));
  const totalChars = kept.reduce((n, p) => n + p.text.length, 0) || 1;
  const out: Seg[] = [];
  let t = c.start;
  for (const p of kept) {
    const end = kept.length === 1 ? c.end : t + ((c.end - c.start) * p.text.length) / totalChars;
    out.push({ start: round(t), end: round(end), speaker: p.speaker, channel: null, text: p.text, utterance: c.utterance });
    t = end;
  }
  return out;
}

function isSoundOnly(text: string): boolean {
  return /^(\[[^\]]*\]|\([^)]*\)|♪+[^♪]*♪*)$/.test(text.trim());
}

function endsSentence(text: string): boolean {
  const t = text.trim();
  if (/(\.\.\.|…)["'”’)\]]*$/.test(t)) return false;
  return /[.!?。！？]["'”’)\]]*$/.test(t);
}

function joinText(a: string, b: string): string {
  if (/(\.\.\.|…)$/.test(a) && /^(\.\.\.|…)/.test(b)) return `${a.replace(/\s*(\.\.\.|…)$/, '')} ${b.replace(/^(\.\.\.|…)\s*/, '')}`;
  return `${a} ${b}`.replace(/\s+/g, ' ').trim();
}

const round = (t: number) => Math.round(t * 1000) / 1000;

function mergeContinuations(segs: Seg[], opts: ParseSubtitleOptions): Seg[] {
  const maxGap = opts.maxGapSec ?? 1.2;
  const maxLen = opts.maxMergedSec ?? 45;
  const out: Seg[] = [];
  for (const s of segs) {
    const prev = out.at(-1);
    if (prev) {
      const gap = s.start - prev.end;
      const sameSpeaker = prev.speaker === s.speaker;
      const teamsSplit = prev.utterance !== null && prev.utterance === s.utterance && (sameSpeaker || s.speaker === null) && gap <= 5;
      // An unlabelled cue right after an unfinished sentence continues it (SRT files often label only the first cue).
      const continues =
        (sameSpeaker || (s.speaker === null && prev.speaker !== null)) && gap <= maxGap && !endsSentence(prev.text) && s.end - prev.start <= maxLen;
      if (teamsSplit || continues) {
        prev.text = joinText(prev.text, s.text);
        prev.end = Math.max(prev.end, s.end);
        continue;
      }
    }
    out.push({ ...s });
  }
  return out;
}

/**
 * Parses a WebVTT or SRT transcript (the format is detected from the content; fileName only labels errors).
 * Returns segments sorted by start time, with speakers from `<v Name>` tags or `Name:` prefixes.
 */
export function parseSubtitles(text: string, fileName = 'transcript', opts: ParseSubtitleOptions = {}): TranscriptSegment[] {
  if (typeof text !== 'string') throw new Error(`${fileName} could not be read as text. Export the transcript as .vtt or .srt and import it again.`);
  const cues = parseCues(text);
  assignSpeakers(cues);
  const segs = cues.flatMap(cueSegments).sort((a, b) => a.start - b.start);
  const merged = opts.merge === false ? segs : mergeContinuations(segs, opts);
  return merged.map(({ utterance: _u, ...s }) => s);
}

/** True when the text looks like WebVTT or SRT at all (used to warn about a wrong file). */
export function looksLikeSubtitles(text: string): boolean {
  return /^﻿?WEBVTT/.test(text) || text.split(/\r?\n/).some((l) => TIMING.test(l));
}

function stamp(sec: number, sep: '.' | ','): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
}

const escVtt = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();

export function toVtt(segments: readonly TranscriptSegment[]): string {
  const cues = segments.map((s) => {
    const text = escVtt(oneLine(s.text));
    const speaker = s.speaker ? oneLine(s.speaker).replace(/[<>&]/g, '') : '';
    return `${stamp(s.start, '.')} --> ${stamp(Math.max(s.start, s.end), '.')}\n${speaker ? `<v ${speaker}>${text}</v>` : text}`;
  });
  return ['WEBVTT', ...cues].join('\n\n') + '\n';
}

export function toSrt(segments: readonly TranscriptSegment[]): string {
  return (
    segments
      .map((s, i) => `${i + 1}\n${stamp(s.start, ',')} --> ${stamp(Math.max(s.start, s.end), ',')}\n${s.speaker ? `${oneLine(s.speaker)}: ` : ''}${oneLine(s.text)}`)
      .join('\n\n') + '\n'
  );
}
