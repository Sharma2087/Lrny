// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 3b (keyframes): pure selection of the moments worth showing a vision model, from the scan and the click log.
// Rules: video regions are ignored, clicks get before/after frames, unexplained changes get their settled frame,
// coverage every 20 s (60 s in a webcam gallery), duplicates of recent frames are dropped, and a cap that keeps
// click frames first and spreads the rest over time.
import type { ClickEvent, Keyframe, KeyframeKind } from '../schemas.ts';
import { IDLE_MINUTES } from '../../shared/capture-idle.ts';
import { sampleAt } from './scan.ts';
import type { ScanResult } from './scan.ts';

export const KEYFRAME_RULES = {
  /** A region that moved in more than half of the surrounding ±30 s is video (webcam tile, playing clip). */
  videoWindowSec: 30,
  /** A region "moved" in a sample when its mean diff or its share of moved pixels reaches these. */
  regionMovedDiff: 1.5,
  regionMovedShare: 0.02,
  /** Change: mean diff ≥ 6 or changed area ≥ 0.4 % of the screen (the pointer alone is about 0.1 %). */
  changeDiff: 6,
  changeArea: 0.004,
  /** Calm: mean diff < 1.5 and changed area < 0.13 %. */
  calmDiff: 1.5,
  calmArea: 0.0013,
  /** Webcam gallery (most regions are video): 3× the change, coverage only every 60 s. */
  galleryFactor: 3,
  galleryCoverageSec: 60,
  beforeOffsetSec: 0.25,
  /** The after/settled frame is the first point that stays calm this long. */
  settleSec: 0.5,
  /** The earliest after frame, so it shows the click's effect rather than the click moment. */
  afterMinSec: 0.25,
  /** Give up looking for a calm point after this long and take the quietest moment instead. */
  maxSettleSec: 10,
  coverageSec: 20,
  coverageSnapSec: 1,
  openSearchSec: 3,
  duplicateWindowSec: 60,
  duplicateLevel: 8,
  // A narrow status line changes several tiles a little. The pointer can
  // move one or two tiles without indicating a new state.
  statusLevel: 3,
  statusRegions: 4,
  duplicateMinComparable: 0.25,
  duplicateMaxDiffering: 1,
  maxFrames: 160,
} as const;

const R = KEYFRAME_RULES;

export interface SceneAnalysis {
  frames: number;
  fps: number;
  regions: number;
  /** [i * regions + r] = 1 when region r is video around sample i. */
  video: Uint8Array;
  /** Regions that are not video at sample i. */
  comparable: Uint16Array;
  /** Mean diff over the non-video regions. */
  meanDiff: Float32Array;
  /** Share of the whole screen's pixels that moved ≥ 24 levels, counting non-video regions only. */
  area: Float32Array;
  gallery: Uint8Array;
  change: Uint8Array;
  calm: Uint8Array;
  /** max(meanDiff / change threshold, area / change threshold); ≥ 1 for a change. */
  strength: Float32Array;
}

export function analyzeScan(scan: ScanResult): SceneAnalysis {
  const n = scan.frames;
  const regions = scan.cols * scan.rows;
  const half = Math.round(R.videoWindowSec * scan.fps);
  const movedAt = (i: number, r: number) => {
    const k = i * regions + r;
    return (scan.diff[k] as number) >= R.regionMovedDiff || (scan.moved[k] as number) >= R.regionMovedShare ? 1 : 0;
  };
  const video = new Uint8Array(n * regions);
  for (let r = 0; r < regions; r++) {
    // Sliding count of moved samples over [i - half, i + half] (sample 0 has no previous frame, so it never moved).
    let count = 0;
    let lo = 0;
    let hi = -1;
    for (let i = 0; i < n; i++) {
      for (const wantHi = Math.min(n - 1, i + half); hi < wantHi; ) count += movedAt(++hi, r);
      for (const wantLo = Math.max(0, i - half); lo < wantLo; lo++) count -= movedAt(lo, r);
      if (count * 2 > hi - lo + 1) video[i * regions + r] = 1;
    }
  }
  const comparable = new Uint16Array(n);
  const meanDiff = new Float32Array(n);
  const area = new Float32Array(n);
  const gallery = new Uint8Array(n);
  const change = new Uint8Array(n);
  const calm = new Uint8Array(n);
  const strength = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let c = 0;
    let sumD = 0;
    let sumA = 0;
    for (let r = 0; r < regions; r++) {
      const k = i * regions + r;
      if (video[k]) continue;
      c++;
      sumD += scan.diff[k] as number;
      sumA += scan.moved[k] as number;
    }
    comparable[i] = c;
    const md = c ? sumD / c : 0;
    const ar = sumA / regions;
    meanDiff[i] = md;
    area[i] = ar;
    const g = (regions - c) * 2 > regions;
    gallery[i] = g ? 1 : 0;
    const f = g ? R.galleryFactor : 1;
    if (i === 0) {
      calm[i] = 1;
      continue;
    }
    strength[i] = Math.max(md / (R.changeDiff * f), ar / (R.changeArea * f));
    change[i] = md >= R.changeDiff * f || ar >= R.changeArea * f ? 1 : 0;
    calm[i] = md < R.calmDiff && ar < R.calmArea ? 1 : 0;
  }
  return { frames: n, fps: scan.fps, regions, video, comparable, meanDiff, area, gallery, change, calm, strength };
}

/** Ignore video tiles and small localized noise, but preserve distributed status changes. */
export function sameScreen(scan: ScanResult, a: SceneAnalysis, i: number, j: number): boolean {
  const regions = a.regions;
  let comparable = 0;
  let differing = 0;
  let status = 0;
  for (let r = 0; r < regions; r++) {
    if (a.video[i * regions + r] || a.video[j * regions + r]) continue;
    comparable++;
    const delta = Math.abs(scan.bright[i * regions + r]! - scan.bright[j * regions + r]!);
    if (delta >= R.duplicateLevel && ++differing > R.duplicateMaxDiffering) return false;
    if (delta >= R.statusLevel && ++status >= R.statusRegions) return false;
  }
  return comparable >= regions * R.duplicateMinComparable && differing <= R.duplicateMaxDiffering;
}

export interface KeyframeOptions {
  durationSec: number;
  maxFrames?: number;
  /** Earliest possible start of a redundant ending. Still requires a full, static scan. */
  quietAfterSec?: number;
}

interface Candidate {
  t: number;
  kind: KeyframeKind;
  clickId: string | null;
  score: number;
  sample: number;
}

const KIND_ORDER: Record<KeyframeKind, number> = { before: 0, after: 1, open: 2, change: 3, coverage: 4 };

function byTime(a: { t: number; kind: KeyframeKind }, b: { t: number; kind: KeyframeKind }): number {
  return a.t - b.t || KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function keyframeId(index: number): string {
  return `f${String(index + 1).padStart(3, '0')}`;
}

export function selectKeyframes(scan: ScanResult, clicks: readonly ClickEvent[], opts: KeyframeOptions): Keyframe[] {
  const duration = Math.max(0, opts.durationSec);
  const cap = Math.max(0, Math.floor(opts.maxFrames ?? R.maxFrames));
  const a = analyzeScan(scan);
  const n = a.frames;
  const fps = scan.fps;
  const time = (i: number) => i / fps;
  const sampleOf = (t: number) => (n ? sampleAt(scan, t) : 0);
  const settleSamples = Math.max(1, Math.round(R.settleSec * fps));
  // Stays calm for settleSec after sample p (samples past the end count as calm: nothing changes after it).
  const staysCalm = (p: number) => {
    for (let j = 1; j <= settleSamples; j++) {
      const q = p + j;
      if (q < n && !a.calm[q]) return false;
    }
    return true;
  };
  const activity = (p: number) => (p + 1 < n ? (a.strength[p + 1] as number) : 0);
  const cands: Candidate[] = [];

  // --- Clicks: before at t - 0.25 s; after at the first point (≥ t + 0.25 s) that stays calm for 0.5 s, searched up to the next click.
  const cs = clicks.filter((c) => c.t >= 0 && c.t <= duration).sort((x, y) => x.t - y.t);
  const windows: Array<[number, number]> = [];
  for (let k = 0; k < cs.length; k++) {
    const c = cs[k] as ClickEvent;
    const nextT = cs[k + 1]?.t ?? Infinity;
    const beforeT = Math.max(0, c.t - R.beforeOffsetSec);
    const limit = Math.min(nextT, c.t + R.maxSettleSec, duration);
    let afterT = -1;
    let best = -1;
    let bestAct = Infinity;
    for (let p = Math.ceil((c.t + R.afterMinSec) * fps - 1e-6); p < n && time(p) < limit; p++) {
      if (staysCalm(p)) {
        afterT = time(p);
        break;
      }
      const act = activity(p);
      if (act < bestAct) {
        bestAct = act;
        best = p;
      }
    }
    if (afterT < 0) afterT = best >= 0 ? time(best) : Math.min(c.t + R.afterMinSec, (c.t + Math.min(nextT, duration)) / 2);
    windows.push([beforeT - R.settleSec, afterT]);
    cands.push({ t: round3(beforeT), kind: 'before', clickId: c.id, score: 0, sample: sampleOf(beforeT) });
    cands.push({ t: round3(afterT), kind: 'after', clickId: c.id, score: 0, sample: sampleOf(afterT) });
  }

  // --- Changes no click explains: collapse bursts, take the settled frame, stop at the next change.
  const explained = new Uint8Array(n);
  for (const [lo, hi] of windows) {
    for (let i = Math.max(0, Math.floor(lo * fps) + 1); i < n && time(i) <= hi; i++) if (time(i) > lo) explained[i] = 1;
  }
  const windowStarts = windows.map((w) => w[0]).sort((x, y) => x - y);
  const nextWindowStart = (t: number) => {
    for (const s of windowStarts) if (s > t) return s;
    return Infinity;
  };
  const unexplained = (i: number) => a.change[i] === 1 && explained[i] === 0 && time(i) <= duration;
  for (let i = 1; i < n; ) {
    if (!unexplained(i)) {
      i++;
      continue;
    }
    let e = i;
    let peak = a.strength[i] as number;
    while (e + 1 < n && unexplained(e + 1)) peak = Math.max(peak, a.strength[++e] as number);
    const limit = Math.min(nextWindowStart(time(e)), time(e) + R.maxSettleSec, duration);
    let settled = -1;
    let best = e;
    let bestAct = Infinity;
    let last = e;
    for (let p = e; p < n && time(p) < limit; p++) {
      last = p;
      if (staysCalm(p)) {
        settled = p;
        break;
      }
      if (p + 1 < n && a.change[p + 1]) {
        settled = p; // the next change: keep this state (a short-lived toast keeps its frame)
        break;
      }
      const act = activity(p);
      if (act < bestAct) {
        bestAct = act;
        best = p;
      }
    }
    if (settled < 0) settled = best;
    cands.push({ t: round3(time(settled)), kind: 'change', clickId: null, score: round3(peak), sample: settled });
    i = last + 1;
  }

  // --- Opening screen and coverage every 20 s (every 60 s while in a webcam gallery).
  let openSample = 0;
  for (let p = 0; p < n && time(p) <= R.openSearchSec; p++) {
    if (staysCalm(p)) {
      openSample = p;
      break;
    }
  }
  if (duration > 0 || n > 0) cands.push({ t: round3(time(openSample)), kind: 'open', clickId: null, score: 0, sample: openSample });
  // A long stationary ending can spend the frame budget on copies of the final slide.
  // Keep the first minute and every real change/click. Never infer inactivity from missing frames.
  let coverageEnd = duration;
  if (opts.quietAfterSec !== undefined && n > 1 && n / fps >= duration - 1) {
    let start = n - 1;
    while (start > 0 && time(start) > opts.quietAfterSec && a.calm[start] && a.comparable[start] === a.regions &&
           sameScreen(scan, a, start, n - 1)) start--;
    const stillFrom = Math.max(opts.quietAfterSec, time(start + 1));
    if (duration - stillFrom >= IDLE_MINUTES * 60) coverageEnd = stillFrom + R.duplicateWindowSec;
  }
  let lastCoverage = 0;
  for (let t = R.coverageSec; t < coverageEnd - 0.5; t += R.coverageSec) {
    const s = sampleOf(t);
    const interval = a.gallery[s] ? R.galleryCoverageSec : R.coverageSec;
    if (t - lastCoverage < interval - 1e-6) continue;
    lastCoverage = t;
    let snap = -1;
    const lo = Math.max(0, Math.ceil((t - R.coverageSnapSec) * fps - 1e-6));
    const hi = Math.min(n - 1, Math.floor((t + R.coverageSnapSec) * fps + 1e-6));
    for (let p = lo; p <= hi; p++) {
      if (staysCalm(p) && (snap < 0 || Math.abs(time(p) - t) < Math.abs(time(snap) - t))) snap = p;
    }
    const ct = snap >= 0 ? time(snap) : t;
    cands.push({ t: round3(ct), kind: 'coverage', clickId: null, score: 0, sample: snap >= 0 ? snap : s });
  }

  // --- Duplicates: drop non-click frames showing the same screen as a frame kept in the last 60 s.
  cands.sort(byTime);
  const kept: Candidate[] = [];
  for (const c of cands) {
    if (c.clickId == null && n > 0) {
      let dup = false;
      for (let j = kept.length - 1; j >= 0; j--) {
        const k = kept[j] as Candidate;
        if (k.t < c.t - R.duplicateWindowSec) break;
        if (sameScreen(scan, a, k.sample, c.sample)) {
          dup = true;
          break;
        }
      }
      if (dup) continue;
    }
    kept.push(c);
  }

  return applyCap(kept, cap, duration).map((c, i) => ({ id: keyframeId(i), t: c.t, kind: c.kind, clickId: c.clickId, score: c.score }));
}

/** Click frames first (whole clicks spread evenly if even they exceed the cap), then the best frame per equal stretch of time, then the strongest of the rest. */
function applyCap(kept: Candidate[], cap: number, duration: number): Candidate[] {
  if (kept.length <= cap) return kept;
  const clickFrames = kept.filter((c) => c.clickId != null);
  const others = kept.filter((c) => c.clickId == null);
  let chosen: Candidate[];
  if (clickFrames.length > cap) {
    const ids: string[] = [];
    for (const c of clickFrames) if (!ids.includes(c.clickId as string)) ids.push(c.clickId as string);
    const perClick = Math.max(1, Math.ceil(clickFrames.length / ids.length));
    const m = Math.min(ids.length, Math.floor(cap / perClick));
    const pick = new Set<string>();
    for (let j = 0; j < m; j++) pick.add(ids[Math.min(ids.length - 1, Math.floor(((j + 0.5) * ids.length) / m))] as string);
    chosen = clickFrames.filter((c) => pick.has(c.clickId as string));
  } else {
    chosen = clickFrames.slice();
  }
  const budget = cap - chosen.length;
  if (budget > 0 && others.length <= budget) {
    chosen.push(...others);
  } else if (budget > 0) {
    const rank = (c: Candidate) => (c.kind === 'open' ? Infinity : c.score);
    const span = Math.max(duration, ...others.map((c) => c.t + 1e-3));
    const len = span / budget;
    const taken = new Set<Candidate>();
    for (let s = 0; s < budget; s++) {
      const lo = s * len;
      const hi = s === budget - 1 ? Infinity : (s + 1) * len;
      const mid = lo + len / 2;
      let best: Candidate | null = null;
      for (const c of others) {
        if (c.t < lo || c.t >= hi) continue;
        if (!best || rank(c) > rank(best) || (rank(c) === rank(best) && Math.abs(c.t - mid) < Math.abs(best.t - mid))) best = c;
      }
      if (best) taken.add(best);
    }
    const times = [...chosen, ...taken].map((c) => c.t).sort((x, y) => x - y);
    const gap = (t: number) => {
      let g = Infinity;
      for (const x of times) g = Math.min(g, Math.abs(x - t));
      return g;
    };
    let rest = others.filter((c) => !taken.has(c));
    while (taken.size < budget && rest.length) {
      let best = rest[0] as Candidate;
      let bestGap = gap(best.t);
      for (const c of rest) {
        const better = rank(c) > rank(best) || (rank(c) === rank(best) && gap(c.t) > bestGap);
        if (better) {
          best = c;
          bestGap = gap(c.t);
        }
      }
      taken.add(best);
      times.push(best.t);
      rest = rest.filter((c) => c !== best);
    }
    chosen.push(...taken);
  }
  return chosen.sort(byTime);
}
