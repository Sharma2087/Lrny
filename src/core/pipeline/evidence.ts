// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 6: one chronological evidence log of SPEECH, CLICK, APP, TYPING, KEY, SCROLL, MARKER and FRAME lines.
// The reasoning stages read this text; ids in it (c3, f012) are what nodes cite as evidence.
import type { ClickEvent, FrameInfo, FramePerception, TimelineEvent, TranscriptSegment } from '../schemas.ts';
import { fmtT } from './context.ts';
import { redactSecrets } from '../secrets.ts';

export type EvidenceKindLine = 'SPEECH' | 'CLICK' | 'APP' | 'TYPING' | 'KEY' | 'SCROLL' | 'MARKER' | 'FRAME';

export interface EvidenceLine {
  t: number;
  kind: EvidenceKindLine;
  text: string;
  clickId: string | null;
  frameId: string | null;
}

export interface EvidenceLog {
  lines: EvidenceLine[];
}

const q = (s: string | null | undefined) => (s ? `“${s.replace(/\s+/g, ' ').trim()}”` : '');
const ORDER: Record<EvidenceKindLine, number> = { APP: 0, SPEECH: 1, MARKER: 2, CLICK: 3, KEY: 4, TYPING: 5, SCROLL: 6, FRAME: 7 };

export function clickLabel(c: ClickEvent, perception?: FramePerception): string {
  const role = c.control?.role ? c.control.role.replace(/^AX/, '').toLowerCase() : null;
  const name = c.control?.name || perception?.target?.label || null;
  const seen = perception?.target?.label && perception.target.label !== name ? ` (screen shows ${q(perception.target.label)})` : '';
  if (name) return `${role ?? 'control'} ${q(name)}${seen}`;
  if (perception?.target?.label) return `${perception.target.role ?? 'control'} ${q(perception.target.label)}`;
  return 'an unlabelled spot';
}

export function buildEvidence(
  transcript: readonly TranscriptSegment[],
  timeline: readonly TimelineEvent[],
  frames: readonly FrameInfo[],
  perceptions: readonly FramePerception[],
): EvidenceLog {
  const lines: EvidenceLine[] = [];
  const pById = new Map(perceptions.map((p) => [p.frameId, p] as const));
  const framesByClick = new Map<string, FrameInfo[]>();
  for (const f of frames) if (f.clickId) framesByClick.set(f.clickId, [...(framesByClick.get(f.clickId) ?? []), f]);

  for (const s of transcript) {
    lines.push({ t: s.start, kind: 'SPEECH', text: `${s.speaker ?? 'Speaker'}: ${q(s.text)}`, clickId: null, frameId: null });
  }
  for (const e of timeline) {
    switch (e.type) {
      case 'click': {
        const fs = framesByClick.get(e.id) ?? [];
        const before = fs.find((f) => f.kind === 'before');
        const after = fs.find((f) => f.kind === 'after');
        const where = [e.app, e.window && q(e.window)].filter(Boolean).join(' — ');
        const btn = e.button === 'left' ? (e.count > 1 ? 'double click' : 'click') : `${e.button} click`;
        const refs = [before && `before ${before.id}`, after && `after ${after.id}`].filter(Boolean).join(', ');
        lines.push({
          t: e.t,
          kind: 'CLICK',
          text: `${e.id}: ${btn} on ${clickLabel(e, before ? pById.get(before.id) : undefined)}${where ? ` in ${where}` : ''}${e.control?.value ? `, field value ${q(e.control.value)}` : ''}${refs ? ` (${refs})` : ''}`,
          clickId: e.id,
          frameId: before?.id ?? null,
        });
        break;
      }
      case 'focus':
        lines.push({ t: e.t, kind: 'APP', text: [e.app ?? 'unknown app', e.title && q(e.title), e.url].filter(Boolean).join(' — '), clickId: null, frameId: null });
        break;
      case 'typing':
        lines.push({ t: e.t, kind: 'TYPING', text: `${e.chars} characters${e.app ? ` in ${e.app}` : ''} (${e.durationSec.toFixed(1)} s; text not recorded)`, clickId: null, frameId: null });
        break;
      case 'key':
        lines.push({ t: e.t, kind: 'KEY', text: `${e.combo}${e.app ? ` in ${e.app}` : ''}`, clickId: null, frameId: null });
        break;
      case 'scroll': {
        const dir = Math.abs(e.dy) >= Math.abs(e.dx) ? (e.dy > 0 ? 'down' : 'up') : e.dx > 0 ? 'right' : 'left';
        lines.push({ t: e.t, kind: 'SCROLL', text: `${dir}${e.app ? ` in ${e.app}` : ''}`, clickId: null, frameId: null });
        break;
      }
      case 'marker':
        lines.push({ t: e.t, kind: 'MARKER', text: e.label ? q(e.label) : 'marked moment', clickId: null, frameId: null });
        break;
    }
  }
  for (const f of frames) {
    const p = pById.get(f.id);
    const head = f.clickId ? `${f.id} (${f.kind} ${f.clickId})` : `${f.id} (${f.kind})`;
    const where = [p?.app ?? f.app, p?.screen ?? f.window].filter(Boolean).join(' › ');
    const parts = [`${head}${where ? ` ${where}` : ''}: ${p?.summary ?? 'no description'}`];
    if (p?.target?.label && f.kind === 'before') parts.push(`Target: ${p.target.role ?? 'control'} ${q(p.target.label)}${p.target.location ? ` (${p.target.location})` : ''}`);
    if (p?.changed) parts.push(`Changed: ${p.changed}`);
    if (p?.alerts.length) parts.push(`Alerts: ${p.alerts.map(q).join(' | ')}`);
    if (p?.texts.length) parts.push(`Texts: ${p.texts.slice(0, 8).map(q).join(' | ')}`);
    lines.push({ t: f.t, kind: 'FRAME', text: parts.join('. '), clickId: f.clickId, frameId: f.id });
  }
  lines.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind]);
  return { lines };
}

/** One log line as models see it; credentials read off a screen or heard in speech are masked first. */
export function renderLine(l: EvidenceLine): string {
  return `[${fmtT(l.t)}] ${l.kind} ${redactSecrets(l.text)}`;
}

export function renderEvidence(lines: readonly EvidenceLine[]): string {
  return lines.map(renderLine).join('\n');
}

export function linesInSpan(lines: readonly EvidenceLine[], start: number, end: number, pad = 8): EvidenceLine[] {
  return lines.filter((l) => l.t >= start - pad && l.t <= end + pad);
}
