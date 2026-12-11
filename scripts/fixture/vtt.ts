// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Teams-style WebVTT for the fixture meeting: `<v Name>` voice tags, cue ids "<guid>/<utterance>-<part>",
// and long utterances split across continuation cues the way Teams does.

export interface Utterance {
  speaker: string;
  start: number;
  end: number;
  text: string;
}

export interface Cue {
  id: string;
  start: number;
  end: number;
  speaker: string;
  text: string;
}

const GUID = '6f1c2a9e-5b7d-4e21-9a0c-3d2e8f4b1a77';

export function vttTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}.${p(r, 3)}`;
}

/** Splits an utterance longer than maxSec at sentence (or clause) boundaries; times are shared out by length. */
export function splitUtterance(u: Utterance, maxSec = 5.5): { start: number; end: number; text: string }[] {
  const dur = u.end - u.start;
  if (dur <= maxSec) return [{ start: u.start, end: u.end, text: u.text }];
  const pieces = u.text.match(/[^.?!]+[.?!]+["”’]?\s*|[^.?!]+$/g)?.map((p) => p.trim()).filter(Boolean) ?? [u.text];
  if (pieces.length < 2) return [{ start: u.start, end: u.end, text: u.text }];
  const parts = Math.min(pieces.length, Math.ceil(dur / maxSec));
  const total = u.text.length;
  const groups: string[][] = [];
  let acc: string[] = [];
  let accLen = 0;
  for (const p of pieces) {
    acc.push(p);
    accLen += p.length;
    if (groups.length < parts - 1 && accLen >= (total / parts) * (groups.length + 1) - 4) {
      groups.push(acc);
      acc = [];
    }
  }
  if (acc.length) groups.push(acc);
  const out: { start: number; end: number; text: string }[] = [];
  let t = u.start;
  for (const g of groups) {
    const text = g.join(' ');
    const end = out.length === groups.length - 1 ? u.end : t + (dur * text.length) / total;
    out.push({ start: t, end, text });
    t = end;
  }
  return out;
}

export function toCues(utterances: readonly Utterance[]): Cue[] {
  const cues: Cue[] = [];
  utterances.forEach((u, i) => {
    splitUtterance(u).forEach((p, k) => cues.push({ id: `${GUID}/${12 + i * 3}-${k}`, start: p.start, end: p.end, speaker: u.speaker, text: p.text }));
  });
  return cues;
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function formatVtt(cues: readonly Cue[]): string {
  const body = cues.map((c) => `${c.id}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n<v ${c.speaker}>${escapeText(c.text)}</v>`).join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
