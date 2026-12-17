// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Transcript, TranscriptSegment } from './schemas.ts';

export interface SpeechGroup {
  key: string;
  label: string;
  kind: 'speaker' | 'estimate' | 'channel' | 'unlabelled';
  passages: number;
}
export interface SpeakerSummary { lastEnd?: number; total: number; groups: SpeechGroup[] }
export interface PassagePage {
  offset: number;
  total: number;
  rows: { index: number; start: number; label: string | null; text: string }[];
}
export const PASSAGES_PER_PAGE = 20;

function sourceLabel(segment: TranscriptSegment, transcript: Transcript): Omit<SpeechGroup, 'passages'> {
  if (transcript.source === 'asr' && transcript.model?.endsWith('+speaker-turns') && segment.channel !== 'left' &&
      segment.speaker && /^Speaker [1-9]\d*$/.test(segment.speaker)) {
    return { key: 'estimate:' + segment.speaker, label: segment.speaker, kind: 'estimate' };
  }
  if (transcript.source === 'asr' && (segment.channel === 'left' || segment.channel === 'right')) {
    return { key: 'channel:' + segment.channel, label: segment.channel === 'left' ? 'Microphone' : 'Meeting audio', kind: 'channel' };
  }
  const name = segment.speaker?.trim();
  return name
    ? { key: 'speaker:' + name, label: name, kind: 'speaker' }
    : { key: 'unlabelled', label: 'Unlabelled', kind: 'unlabelled' };
}

/** Counts only source labels on actual passages. The attendee roster can include silent participants. */
export function summarizeSpeakers(transcript: Transcript | null): SpeakerSummary {
  const groups = new Map<string, SpeechGroup>();
  let lastEnd = 0;
  if (transcript) for (const segment of transcript.segments) {
    if (typeof segment.text === 'string' && segment.text.trim() && Number.isFinite(segment.end)) {
      lastEnd = Math.max(lastEnd, segment.end);
    }
    const source = sourceLabel(segment, transcript);
    const group = groups.get(source.key);
    if (group) group.passages++;
    else groups.set(source.key, { ...source, passages: 1 });
  }
  return { ...(lastEnd ? { lastEnd } : {}), total: transcript?.segments.length ?? 0, groups: [...groups.values()] };
}

/** Offset is within the selected source. Preserve original cue indexes for citations in private review. */
export function transcriptPage(transcript: Transcript | null, group: string | null, offset: number): PassagePage {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Choose a valid transcript page.');
  const page: PassagePage = { offset, total: 0, rows: [] };
  if (transcript) for (const [index, segment] of transcript.segments.entries()) {
    const source = sourceLabel(segment, transcript);
    if (group !== null && source.key !== group) continue;
    if (page.total++ < offset || page.rows.length === PASSAGES_PER_PAGE) continue;
    page.rows.push({ index, start: segment.start, label: source.kind === 'unlabelled' ? null : source.label, text: segment.text });
  }
  return page;
}

/** The graph cites an audio source when local transcription separated channels. */
export function evidenceTranscript(transcript: Transcript) {
  return transcript.segments.map(segment => {
    const source = sourceLabel(segment, transcript);
    return { ...segment, speaker: source.kind === 'unlabelled' ? null : source.label };
  });
}

type Speech = Pick<TranscriptSegment, 'start' | 'end' | 'text' | 'speaker'>;

// Preserve technical values (including signs, decimals and comparison operators).
// Captions frequently disagree about case and sentence punctuation.
const words = (text: string) => text.normalize('NFC').toLowerCase()
  .replace(/[’‘]/gu, "'").replace(/\.(?![\p{N}\p{L}])|!(?!=)|:(?!\d)|[\s,?;“”"。！？、，]+/gu, ' ').replace(/\s+/gu, ' ').trim();

/** Resolve against the cited cue, allowing the evidence log's tenth-second rounding.
 * A quotation may span consecutive cues from one source. Overlapping matches
 * can substantiate words, but cannot establish who said them. */
export function speechCitation(transcript: readonly Speech[], at: number | null, quote: string | null) {
  const needle = words(quote ?? '');
  if (!needle && (quote || at === null)) return null;
  const names = new Set<string | null>();
  for (let i = 0; i < transcript.length; i++) {
    const s = transcript[i]!;
    if (at !== null && (s.start > at + 0.051 || s.end < at)) continue;
    let text = words(s.text);
    if (needle) {
      if (!text) continue;
      // Require some matching words in the cited cue itself.
      const firstLength = text.length;
      let j = i;
      while (text.length < firstLength + needle.length && j + 1 < transcript.length) {
        const next = transcript[j + 1]!;
        if (!s.speaker || next.speaker !== s.speaker || next.start - transcript[j]!.end > 1.5) break;
        text += ' ' + words(next.text);
        j++;
      }
      const start = (' ' + text + ' ').indexOf(' ' + needle + ' ');
      if (start < 0 || start >= firstLength) continue;
    }
    names.add(s.speaker?.trim() || null);
  }
  if (!names.size) return null;
  return { speaker: names.size === 1 ? [...names][0] ?? null : null };
}
