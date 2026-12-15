// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 4 (frames): JPEGs for the selected keyframes. Before frames get a red box at the click point plus a
// 768×480 zoom crop; frames are labelled with the app and window in focus at that moment.
import { existsSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { availableParallelism, totalmem, freemem } from 'node:os';
import { join } from 'node:path';
import type { ClickEvent, FocusEvent, FrameInfo, Keyframe } from '../schemas.ts';
import { isCancelled, mapLimit, throwIfAborted } from '../util/abort.ts';
import { ensureDir, formatTime } from '../util/fs.ts';
import { probe, runFfmpeg } from './ffmpeg.ts';

export const FRAME_MAX_WIDTH = 1280;
export const ZOOM_WIDTH = 768;
export const ZOOM_HEIGHT = 480;
/** Never seek closer than this to the end: ffmpeg often writes nothing there. */
export const END_GUARD_SEC = 0.5;
const STEP_BACK_SEC = [0, 0.5, 1, 2];

export interface RenderContext {
  /** The recording's .vl folder; images go to <workDir>/frames. */
  workDir: string;
  durationSec: number;
  clicks: readonly ClickEvent[];
  focus?: readonly FocusEvent[];
  /** Source video size in pixels; probed when missing. */
  width?: number | null;
  height?: number | null;
  maxWidth?: number;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface RenderResult {
  frames: FrameInfo[];
  warnings: string[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const even = (x: number) => Math.max(2, 2 * Math.round(x / 2));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const clamp01 = (x: number) => (Number.isFinite(x) ? clamp(x, 0, 1) : 0.5);

export function outputSize(srcW: number, srcH: number, maxWidth = FRAME_MAX_WIDTH): { w: number; h: number } {
  const w = even(Math.min(maxWidth, srcW));
  return { w, h: even((srcH * w) / srcW) };
}

/** A square marker centred on the click, kept inside the image. */
export function markerBox(nx: number, ny: number, w: number, h: number, size: number): Box {
  const s = Math.min(size, w, h);
  return {
    x: Math.round(clamp(clamp01(nx) * w - s / 2, 0, w - s)),
    y: Math.round(clamp(clamp01(ny) * h - s / 2, 0, h - s)),
    w: Math.round(s),
    h: Math.round(s),
  };
}

/** The source-pixel crop for the zoom image: 768×480 around the click (smaller with the same shape when the video is small), clamped inside the frame. */
export function zoomCrop(nx: number, ny: number, srcW: number, srcH: number): Box {
  const f = Math.min(1, srcW / ZOOM_WIDTH, srcH / ZOOM_HEIGHT);
  const w = Math.min(srcW, even(Math.floor(ZOOM_WIDTH * f)));
  const h = Math.min(srcH, even(Math.floor(ZOOM_HEIGHT * f)));
  return {
    x: Math.round(clamp(clamp01(nx) * srcW - w / 2, 0, srcW - w)),
    y: Math.round(clamp(clamp01(ny) * srcH - h / 2, 0, srcH - h)),
    w,
    h,
  };
}

/** Times to try for a frame: never past duration - 0.5 s, then stepping back when ffmpeg writes nothing. */
export function seekTimes(t: number, durationSec: number): number[] {
  const first = clamp(t, 0, Math.max(0, durationSec - END_GUARD_SEC));
  const out: number[] = [];
  for (const back of STEP_BACK_SEC) {
    const s = Math.round(Math.max(0, first - back) * 1000) / 1000;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export function focusAt(focus: readonly FocusEvent[], t: number): FocusEvent | null {
  let lo = 0;
  let hi = focus.length - 1;
  let found: FocusEvent | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const f = focus[mid] as FocusEvent;
    if (f.t <= t) {
      found = f;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** App/window labels: before frames carry the click's; every other frame the app and window in focus at that moment. */
export function frameLabels(kf: Keyframe, click: ClickEvent | null, focus: readonly FocusEvent[]): Pick<FrameInfo, 'app' | 'window' | 'click'> {
  const f = focusAt(focus, kf.t);
  if (kf.kind === 'before' && click) {
    return {
      app: click.app ?? f?.app ?? null,
      window: click.window ?? (click.app ? null : (f?.title ?? null)),
      click: { x: click.x, y: click.y, nx: click.nx, ny: click.ny, label: click.control?.name ?? null },
    };
  }
  if (f) return { app: f.app ?? click?.app ?? null, window: f.title ?? (f.app ? null : (click?.window ?? null)), click: null };
  return { app: click?.app ?? null, window: click?.window ?? null, click: null };
}

const drawbox = (b: Box, t: number) => `drawbox=x=${b.x}:y=${b.y}:w=${b.w}:h=${b.h}:color=red@1:t=${t}`;

/**
 * The state of the screen at `at`: the latest frame at or before it, exactly like the scan samples. Plain `-ss` would
 * give the first frame after it, which on a sparse variable-rate MediaRecorder file can be seconds later (after the click).
 */
export function pickFrame(at: number): string {
  return `fps=fps=2:round=up:start_time=${at.toFixed(3)}`;
}

export function filterFor(kf: Keyframe, click: ClickEvent | null, srcW: number, srcH: number, maxWidth: number, at: number): { graph: string; zoom: boolean } {
  const out = outputSize(srcW, srcH, maxWidth);
  const scale = `scale=${out.w}:${out.h}:flags=lanczos`;
  const pick = `[0:v]${pickFrame(at)}`;
  if (kf.kind !== 'before' || !click) return { graph: `${pick},${scale}[m]`, zoom: false };
  const size = Math.max(24, Math.round(out.w * 0.04));
  const main = drawbox(markerBox(click.nx, click.ny, out.w, out.h, size), Math.max(3, Math.round(out.w / 400)));
  const crop = zoomCrop(click.nx, click.ny, srcW, srcH);
  // Click position inside the crop, in zoom-image pixels.
  const zx = (clamp01(click.nx) * srcW - crop.x) / crop.w;
  const zy = (clamp01(click.ny) * srcH - crop.y) / crop.h;
  const zbox = drawbox(markerBox(zx, zy, ZOOM_WIDTH, ZOOM_HEIGHT, 72), 3);
  const graph =
    `${pick},split=2[a][b];[a]${scale},${main}[m];` +
    `[b]crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${ZOOM_WIDTH}:${ZOOM_HEIGHT}:flags=lanczos,${zbox}[z]`;
  return { graph, zoom: true };
}

const nonEmpty = (file: string) => existsSync(file) && statSync(file).size > 0;

export async function renderFrames(videoPath: string, keyframes: readonly Keyframe[], ctx: RenderContext): Promise<RenderResult> {
  const { signal } = ctx;
  throwIfAborted(signal);
  let srcW = ctx.width ?? null;
  let srcH = ctx.height ?? null;
  if (!srcW || !srcH) {
    const p = await probe(videoPath, signal);
    srcW = p.width;
    srcH = p.height;
  }
  if (!srcW || !srcH) throw new Error(`Could not read the picture size of ${videoPath}. Re-import the video; it may be damaged.`);
  await ensureDir(join(ctx.workDir, 'frames'));
  const clicks = new Map(ctx.clicks.map((c) => [c.id, c]));
  const focus = [...(ctx.focus ?? [])].sort((a, b) => a.t - b.t);
  const maxWidth = ctx.maxWidth ?? FRAME_MAX_WIDTH;
  const warnings: string[] = [];
  const total = keyframes.length;
  let done = 0;
  ctx.onProgress?.(0, total);

  const renderOne = async (kf: Keyframe): Promise<FrameInfo | null> => {
    const click = kf.clickId ? (clicks.get(kf.clickId) ?? null) : null;
    const file = `frames/${kf.id}.jpg`;
    const zoomFile = `frames/${kf.id}-zoom.jpg`;
    const mainPath = join(ctx.workDir, file);
    const zoomPath = join(ctx.workDir, zoomFile);
    let usedT: number | null = null;
    let lastErr = '';
    const zoom = kf.kind === 'before' && click != null;
    for (const s of seekTimes(kf.t, ctx.durationSec)) {
      await rm(mainPath, { force: true });
      if (zoom) await rm(zoomPath, { force: true });
      const { graph } = filterFor(kf, click, srcW, srcH, maxWidth, s);
      // Fast input seeking to the keyframe before s, timestamps kept relative to the file start, then pickFrame.
      const args = ['-y', '-noaccurate_seek', '-copyts', '-start_at_zero', '-ss', s.toFixed(3), '-i', videoPath, '-an', '-sn', '-dn', '-filter_complex', graph];
      args.push('-map', '[m]', '-frames:v', '1', '-q:v', '3', '-update', '1', mainPath);
      if (zoom) args.push('-map', '[z]', '-frames:v', '1', '-q:v', '2', '-update', '1', zoomPath);
      try {
        const r = await runFfmpeg(args, { signal, check: false });
        if (r.code !== 0) lastErr = r.stderr.trim().split('\n').at(-1) ?? '';
      } catch (err) {
        if (isCancelled(err) || signal?.aborted) throw err;
        lastErr = (err as Error).message;
      }
      if (nonEmpty(mainPath)) {
        usedT = s;
        break;
      }
    }
    done++;
    ctx.onProgress?.(done, total);
    if (usedT == null) {
      warnings.push(`Skipped frame ${kf.id} at ${formatTime(kf.t)}: ffmpeg wrote no image${lastErr ? ` (${lastErr})` : ''}.`);
      return null;
    }
    const hasZoom = zoom && nonEmpty(zoomPath);
    if (zoom && !hasZoom) warnings.push(`Frame ${kf.id} at ${formatTime(kf.t)} has no zoom crop.`);
    return { ...kf, t: Math.round(usedT * 1000) / 1000, file, zoomFile: hasZoom ? zoomFile : null, ...frameLabels(kf, click, focus) };
  };

  const lowMemory = totalmem() <= 8 * 1024 ** 3 || freemem() < 1024 ** 3;
  const concurrency = ctx.concurrency ?? (lowMemory ? 1 : clamp(Math.floor(availableParallelism() / 2), 1, 3));
  const results = await mapLimit(keyframes, concurrency, renderOne, signal);
  return { frames: results.filter((f): f is FrameInfo => f != null), warnings };
}
