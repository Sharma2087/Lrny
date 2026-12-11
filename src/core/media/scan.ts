// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 3a (scan): one streamed ffmpeg pass at 2 fps, 160×90 gray. Per frame and per region of a 16×9 grid
// (10×10 px each) it keeps the mean absolute difference to the previous frame, the fraction of pixels that
// moved ≥ 24 levels, and the mean brightness (the frame signature used for duplicate detection).
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { throwIfAborted } from '../util/abort.ts';
import { writeFileAtomic } from '../util/fs.ts';
import { runFfmpeg } from './ffmpeg.ts';

export const SCAN_FPS = 2;
export const SCAN_WIDTH = 160;
export const SCAN_HEIGHT = 90;
export const SCAN_COLS = 16;
export const SCAN_ROWS = 9;
export const REGION_SIZE = 10;
export const REGIONS = SCAN_COLS * SCAN_ROWS;
export const MOVED_LEVEL = 24;
export const SCAN_VERSION = 1;

export interface ScanResult {
  version: number;
  fps: number;
  cols: number;
  rows: number;
  frames: number;
  /** Row-major [frame * REGIONS + region]: mean |cur - prev| (0 for the first frame). */
  diff: Float32Array;
  /** Fraction (0..1) of the region's pixels that changed by ≥ 24 levels since the previous frame. */
  moved: Float32Array;
  /** Mean brightness 0..255 — the frame signature. */
  bright: Float32Array;
}

export interface ScanOptions {
  signal?: AbortSignal;
  /** Expected length; sizes the buffers and drives progress. */
  durationSec?: number | null;
  onProgress?: (doneSec: number, totalSec: number | null) => void;
}

/** Folds one 160×90 gray frame into the result arrays at frame index f. */
export function measureFrame(cur: Uint8Array, prev: Uint8Array | null, f: number, diff: Float32Array, moved: Float32Array, bright: Float32Array): void {
  const base = f * REGIONS;
  for (let ry = 0; ry < SCAN_ROWS; ry++) {
    for (let rx = 0; rx < SCAN_COLS; rx++) {
      let sumD = 0;
      let nMoved = 0;
      let sumB = 0;
      for (let y = 0; y < REGION_SIZE; y++) {
        let p = (ry * REGION_SIZE + y) * SCAN_WIDTH + rx * REGION_SIZE;
        for (let x = 0; x < REGION_SIZE; x++, p++) {
          const v = cur[p] as number;
          sumB += v;
          if (prev) {
            const d = Math.abs(v - (prev[p] as number));
            sumD += d;
            if (d >= MOVED_LEVEL) nMoved++;
          }
        }
      }
      const r = base + ry * SCAN_COLS + rx;
      const n = REGION_SIZE * REGION_SIZE;
      diff[r] = sumD / n;
      moved[r] = nMoved / n;
      bright[r] = sumB / n;
    }
  }
}

/** Builds a ScanResult from already-decoded gray frames (tests and tools). */
export function scanFromGrayFrames(frames: readonly Uint8Array[]): ScanResult {
  const n = frames.length;
  const diff = new Float32Array(n * REGIONS);
  const moved = new Float32Array(n * REGIONS);
  const bright = new Float32Array(n * REGIONS);
  for (let f = 0; f < n; f++) measureFrame(frames[f] as Uint8Array, f > 0 ? (frames[f - 1] as Uint8Array) : null, f, diff, moved, bright);
  return { version: SCAN_VERSION, fps: SCAN_FPS, cols: SCAN_COLS, rows: SCAN_ROWS, frames: n, diff, moved, bright };
}

/**
 * Scans the video. Sample i shows the state at i / 2 s (fps round=up with start_time=0 picks the latest
 * frame at or before each slot, which matches what `-ss t` renders later). Memory stays flat: frames are
 * folded into the result as they stream in.
 */
export async function scanVideo(videoPath: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const { signal } = opts;
  throwIfAborted(signal);
  const frameBytes = SCAN_WIDTH * SCAN_HEIGHT;
  let capacity = Math.max(64, Math.ceil((opts.durationSec ?? 0) * SCAN_FPS) + 8);
  let diff = new Float32Array(capacity * REGIONS);
  let moved = new Float32Array(capacity * REGIONS);
  let bright = new Float32Array(capacity * REGIONS);
  let cur = new Uint8Array(frameBytes);
  let prev = new Uint8Array(frameBytes);
  let fill = 0;
  let frames = 0;
  let lastProgress = 0;
  const grow = () => {
    capacity *= 2;
    const g = (a: Float32Array) => {
      const b = new Float32Array(capacity * REGIONS);
      b.set(a);
      return b;
    };
    diff = g(diff);
    moved = g(moved);
    bright = g(bright);
  };
  const onStdout = (chunk: Buffer) => {
    let off = 0;
    while (off < chunk.length) {
      const take = Math.min(frameBytes - fill, chunk.length - off);
      cur.set(chunk.subarray(off, off + take), fill);
      fill += take;
      off += take;
      if (fill === frameBytes) {
        if (frames >= capacity) grow();
        measureFrame(cur, frames > 0 ? prev : null, frames, diff, moved, bright);
        frames++;
        fill = 0;
        const t = prev;
        prev = cur;
        cur = t;
        if (opts.onProgress && frames - lastProgress >= 120) {
          lastProgress = frames;
          opts.onProgress(frames / SCAN_FPS, opts.durationSec ?? null);
        }
      }
    }
  };
  const vf = `fps=fps=${SCAN_FPS}:round=up:start_time=0,scale=${SCAN_WIDTH}:${SCAN_HEIGHT},format=gray`;
  await runFfmpeg(['-i', videoPath, '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { signal, onStdout });
  opts.onProgress?.(frames / SCAN_FPS, opts.durationSec ?? null);
  const n = frames * REGIONS;
  return {
    version: SCAN_VERSION,
    fps: SCAN_FPS,
    cols: SCAN_COLS,
    rows: SCAN_ROWS,
    frames,
    diff: diff.slice(0, n),
    moved: moved.slice(0, n),
    bright: bright.slice(0, n),
  };
}

/** Time (s) of scan sample i. */
export function sampleTime(scan: Pick<ScanResult, 'fps'>, i: number): number {
  return i / scan.fps;
}

/** The scan sample showing the state at time t (the latest sample at or before t). */
export function sampleAt(scan: Pick<ScanResult, 'fps' | 'frames'>, t: number): number {
  return Math.max(0, Math.min(scan.frames - 1, Math.floor(t * scan.fps + 1e-6)));
}

/** Per-region brightness of sample i: the signature used to tell whether two frames show the same screen. */
export function frameSignature(scan: ScanResult, i: number): Float32Array {
  const r = scan.cols * scan.rows;
  return scan.bright.subarray(i * r, (i + 1) * r);
}

// ---------------------------------------------------------------------------
// Cache file (gzip of): "VLSCAN\n" + uint32 header length + JSON header + padding to 4 + diff, moved, bright (f32 LE)
// ---------------------------------------------------------------------------

const MAGIC = 'VLSCAN\n';

export function encodeScan(scan: ScanResult): Uint8Array {
  const header = Buffer.from(JSON.stringify({ version: scan.version, fps: scan.fps, cols: scan.cols, rows: scan.rows, frames: scan.frames }), 'utf8');
  const pre = MAGIC.length + 4 + header.length;
  const pad = (4 - (pre % 4)) % 4;
  const n = scan.frames * scan.cols * scan.rows;
  const out = Buffer.alloc(pre + pad + n * 4 * 3);
  out.write(MAGIC, 0, 'latin1');
  out.writeUInt32LE(header.length, MAGIC.length);
  header.copy(out, MAGIC.length + 4);
  let off = pre + pad;
  for (const arr of [scan.diff, scan.moved, scan.bright]) {
    for (let i = 0; i < n; i++, off += 4) out.writeFloatLE(arr[i] as number, off);
  }
  return out;
}

export function decodeScan(buf: Uint8Array): ScanResult {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.toString('latin1', 0, MAGIC.length) !== MAGIC) throw new Error('Not a Lrny scan file.');
  const hlen = b.length >= MAGIC.length + 4 ? b.readUInt32LE(MAGIC.length) : Infinity;
  if (MAGIC.length + 4 + hlen > b.length) throw new Error('Scan file is truncated.');
  let h: Omit<ScanResult, 'diff' | 'moved' | 'bright'>;
  try {
    h = JSON.parse(b.toString('utf8', MAGIC.length + 4, MAGIC.length + 4 + hlen)) as typeof h;
  } catch {
    throw new Error('Scan file is damaged.');
  }
  if (h.version !== SCAN_VERSION) throw new Error(`Scan file version ${h.version} is not supported.`);
  const pre = MAGIC.length + 4 + hlen;
  const pad = (4 - (pre % 4)) % 4;
  const n = h.frames * h.cols * h.rows;
  if (b.length < pre + pad + n * 12) throw new Error('Scan file is truncated.');
  const read = (k: number) => {
    const a = new Float32Array(n);
    let off = pre + pad + k * n * 4;
    for (let i = 0; i < n; i++, off += 4) a[i] = b.readFloatLE(off);
    return a;
  };
  return { ...h, diff: read(0), moved: read(1), bright: read(2) };
}

export async function saveScan(file: string, scan: ScanResult): Promise<void> {
  await writeFileAtomic(file, await promisify(gzip)(encodeScan(scan), { level: 6 }));
}

export async function loadScan(file: string): Promise<ScanResult> {
  const raw = await readFile(file);
  return decodeScan(raw[0] === 0x1f && raw[1] === 0x8b ? await promisify(gunzip)(raw) : raw);
}

/** Loads the cached scan when it is newer than the video, otherwise scans and caches it. A damaged cache is rebuilt. */
export async function loadOrScan(videoPath: string, cacheFile: string, opts: ScanOptions = {}): Promise<{ scan: ScanResult; cached: boolean }> {
  if (existsSync(cacheFile) && statSync(cacheFile).mtimeMs >= statSync(videoPath).mtimeMs) {
    try {
      return { scan: await loadScan(cacheFile), cached: true };
    } catch {
      // rebuild below
    }
  }
  const scan = await scanVideo(videoPath, opts);
  await saveScan(cacheFile, scan);
  return { scan, cached: false };
}
