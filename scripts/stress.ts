// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Import-mode stress run for the media stages: synthesizes a screen-share video with ffmpeg lavfi (UI pages that
// change every so often, short-lived toasts, a webcam tile, a webcam-gallery stretch, a moving pointer; crf 30),
// then times prepare + scan + selectKeyframes (no clicks) + renderFrames and checks which moments got frames.
// Usage: node scripts/stress.ts [--minutes 10] [--out <dir>] [--fresh] [--no-render] [--clicks] [--max-frames 160]
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeFixture } from './fixture/encoder.ts';
import { renderFrames } from '../src/core/media/frames.ts';
import { analyzeScan, selectKeyframes } from '../src/core/media/keyframes.ts';
import { prepareMedia } from '../src/core/media/prepare.ts';
import { loadScan, saveScan, scanVideo } from '../src/core/media/scan.ts';
import type { ClickEvent, Keyframe } from '../src/core/schemas.ts';
import { formatTime } from '../src/core/util/fs.ts';

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const minutes = Number(arg('--minutes') ?? 10);
const D = Math.round(minutes * 60);
const outDir = arg('--out') ?? join(tmpdir(), `vl-stress-${minutes}m`);
const fresh = argv.includes('--fresh');
const render = !argv.includes('--no-render');
const withClicks = argv.includes('--clicks');
const maxFrames = arg('--max-frames') ? Number(arg('--max-frames')) : undefined;
const W = 1280;
const H = 720;
const FPS = 10;
const FONT = ['/System/Library/Fonts/Helvetica.ttc', '/System/Library/Fonts/Supplemental/Arial.ttf', 'C:\\Windows\\Fonts\\arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((f) => existsSync(f)) ?? null;

// ---------------------------------------------------------------------------
// Schedule (deterministic)
// ---------------------------------------------------------------------------

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Page {
  start: number;
  end: number;
  layout: number;
}
interface Toast {
  start: number;
  dur: number;
}

const rand = rng(42);
const galleries: Array<[number, number]> = D <= 15 * 60 ? [[Math.round(D * 0.55), Math.round(D * 0.55) + 90]] : [[Math.round(D * 0.3), Math.round(D * 0.3) + 150], [Math.round(D * 0.7), Math.round(D * 0.7) + 150]];
const inGallery = (t: number, pad = 0) => galleries.some(([a, b]) => t >= a - pad && t < b + pad);
const LAYOUTS = 6;
const pages: Page[] = [];
for (let t = 0, layout = 0; t < D; ) {
  let next = t + 30 + rand() * 45;
  while (inGallery(next, 5)) next += 10;
  pages.push({ start: t, end: Math.min(D, next), layout });
  t = next;
  layout = (layout + 1 + Math.floor(rand() * (LAYOUTS - 1))) % LAYOUTS;
}
const toasts: Toast[] = [];
for (let t = 50, k = 0; t < D - 10; t += 100 + rand() * 60, k++) {
  let s = t;
  while (pages.some((p) => Math.abs(p.start - s) < 5) || inGallery(s, 5)) s += 3;
  if (s < D - 10) toasts.push({ start: Math.round(s * 10) / 10, dur: k % 2 ? 1.2 : 2.5 });
}

// ---------------------------------------------------------------------------
// Filter graph
// ---------------------------------------------------------------------------

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,');
const between = (iv: Array<[number, number]>) => iv.map(([a, b]) => `between(t,${a.toFixed(2)},${(b - 0.001).toFixed(3)})`).join('+') || '0';
const box = (x: number, y: number, w: number, h: number, c: string, en?: string) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${c}:t=fill${en ? `:enable='${en}'` : ''}`;

type Shape = [number, number, number, number, string];
function layoutShapes(k: number): Shape[] {
  const s: Shape[] = [];
  switch (k) {
    case 0: // dashboard: three cards and a striped table
      for (let i = 0; i < 3; i++) s.push([250 + i * 335, 70, 315, 130, ['0x2563eb', '0x16a34a', '0xdc2626'][i] as string]);
      for (let r = 0; r < 9; r++) s.push([250, 225 + r * 50, 985, 44, r % 2 ? '0xffffff' : '0xe2e8f0']);
      break;
    case 1: // build log: a dark console
      s.push([250, 70, 985, 620, '0x0f172a'], [250, 70, 985, 36, '0x334155'], [270, 560, 600, 30, '0x7f1d1d']);
      break;
    case 2: // settings form: labels and inputs
      for (let r = 0; r < 7; r++) s.push([260, 90 + r * 80, 200, 24, '0x94a3b8'], [480, 84 + r * 80, 520, 40, '0xffffff']);
      s.push([480, 660, 160, 40, '0x2563eb']);
      break;
    case 3: // chat: bubbles left and right
      for (let r = 0; r < 7; r++) s.push(r % 2 ? [760, 80 + r * 85, 460, 64, '0x2563eb'] : [260, 80 + r * 85, 520, 64, '0xffffff']);
      s.push([250, 650, 985, 50, '0xcbd5e1']);
      break;
    case 4: // tests: a grid of red/green tiles
      for (let r = 0; r < 5; r++) for (let c = 0; c < 8; c++) s.push([260 + c * 120, 80 + r * 120, 108, 108, (r * 3 + c) % 5 ? '0x22c55e' : '0xef4444']);
      break;
    default: // editor: two panes with code lines
      s.push([250, 70, 480, 630, '0x1e1e1e'], [745, 70, 490, 630, '0xfafafa']);
      for (let r = 0; r < 12; r++) s.push([270, 100 + r * 48, 120 + ((r * 97) % 300), 14, '0x9cdcfe'], [765, 100 + r * 48, 100 + ((r * 61) % 340), 14, '0x334155']);
  }
  return s;
}
const LAYOUT_NAMES = ['Dashboard', 'Build log', 'Settings', 'Chat', 'Tests', 'Editor'];

async function buildGraph(dir: string): Promise<string> {
  const f: string[] = [];
  f.push(box(0, 0, W, 48, '0x1f2937'), box(0, 48, 220, H - 48, '0xe5e7eb'));
  for (let i = 0; i < 8; i++) f.push(box(16, 72 + i * 52, 188, 36, i === 2 ? '0xcbd5e1' : '0xf1f5f9'));
  for (let k = 0; k < LAYOUTS; k++) {
    const en = between(pages.filter((p) => p.layout === k).map((p) => [p.start, p.end]));
    for (const [x, y, w, h, c] of layoutShapes(k)) f.push(box(x, y, w, h, c, en));
  }
  if (FONT) {
    const font = `fontfile='${esc(FONT)}'`;
    f.push(`drawtext=${font}:text='BuildBoard':x=16:y=12:fontsize=24:fontcolor=white`);
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i] as Page;
      const file = join(dir, `page-${i}.txt`);
      await writeFile(file, `${LAYOUT_NAMES[p.layout]} - ticket ${4800 + i * 7}`);
      f.push(`drawtext=${font}:textfile='${esc(file)}':x=250:y=12:fontsize=22:fontcolor=0xe5e7eb:enable='${between([[p.start, p.end]])}'`);
    }
  }
  for (const t of toasts) {
    const en = between([[t.start, t.start + t.dur]]);
    f.push(box(900, 60, 330, 60, '0x166534', en));
    if (FONT) f.push(`drawtext=fontfile='${esc(FONT)}':text='Saved':x=920:y=78:fontsize=24:fontcolor=white:enable='${en}'`);
  }
  const graph = [
    `color=c=0xf3f4f6:s=${W}x${H}:r=${FPS}:d=${D},${f.join(',')}[ui]`,
    // Webcam tile: a coarse, constantly scrolling pattern (bottom right).
    `cellauto=s=32x18:rule=30:r=${FPS}:scroll=1:start_full=1:full=0,scale=256:144:flags=neighbor,format=yuv420p[cam]`,
    `[ui][cam]overlay=x=${W - 272}:y=${H - 160}:shortest=1[ui2]`,
    // Webcam gallery: most of the screen moving.
    `cellauto=s=160x84:rule=30:r=${FPS}:scroll=1:start_full=1:full=0,scale=${W}:${H - 48}:flags=neighbor,format=yuv420p,drawbox=x=422:y=0:w=12:h=ih:color=black:t=fill,drawbox=x=848:y=0:w=12:h=ih:color=black:t=fill,drawbox=x=0:y=330:w=iw:h=12:color=black:t=fill[gal]`,
    `[ui2][gal]overlay=x=0:y=48:enable='${between(galleries)}':shortest=1[ui3]`,
    // Pointer: always moving.
    `color=c=black:s=14x20:r=${FPS}[ptr]`,
    `[ui3][ptr]overlay=x='640+380*sin(t*0.53)+120*sin(t*1.7)':y='380+250*cos(t*0.41)+60*sin(t*2.3)':eval=frame:shortest=1,format=yuv420p[out]`,
  ].join(';\n');
  const file = join(dir, 'graph.txt');
  await writeFile(file, graph);
  return file;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(0)} MB`;
let peakRss = 0;
const sampler = setInterval(() => (peakRss = Math.max(peakRss, process.memoryUsage().rss)), 200);
const timed = async <T>(label: string, fn: () => Promise<T> | T): Promise<[T, number]> => {
  const t0 = performance.now();
  const v = await fn();
  const s = (performance.now() - t0) / 1000;
  console.log(`  ${label.padEnd(18)} ${s.toFixed(1)} s`);
  return [v, s];
};

await mkdir(outDir, { recursive: true });
const video = join(outDir, `stress-${minutes}m.mp4`);
console.log(`Stress run: ${minutes} min, ${W}×${H} @ ${FPS} fps, crf 30 → ${outDir}`);
console.log(`  ${pages.length} pages, ${toasts.length} toasts, gallery ${galleries.map(([a, b]) => `${formatTime(a)}–${formatTime(b)}`).join(', ')}, webcam tile, moving pointer`);
if (fresh || !existsSync(video)) {
  const graph = await buildGraph(outDir);
  await timed('generate video', () =>
    encodeFixture(['-y', '-filter_complex_script', graph, '-map', '[out]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-g', String(FPS * 10), '-pix_fmt', 'yuv420p', '-t', String(D), video]),
  );
} else console.log('  (reusing the generated video; --fresh regenerates it)');

const work = join(outDir, '.vl');
const startAll = performance.now();
const [prep] = await timed('prepare', () => prepareMedia(video, work));
const [scan] = await timed('scan', () => scanVideo(prep.path, { durationSec: prep.durationSec }));
await saveScan(join(work, 'scan.bin'), scan);
const [loaded] = await timed('scan cache load', () => loadScan(join(work, 'scan.bin')));
const clicks: ClickEvent[] = withClicks
  ? pages.slice(1).map((p, i) => {
      const nx = 110 / W;
      const ny = (90 + (p.layout % 8) * 52) / H;
      return { type: 'click', t: Math.max(0, p.start - 0.4), id: `c${i + 1}`, button: 'left', x: nx * W, y: ny * H, nx, ny, count: 1, app: 'BuildBoard', window: LAYOUT_NAMES[p.layout] ?? null, url: null, control: { role: 'link', name: LAYOUT_NAMES[p.layout] ?? null, value: null } };
    })
  : [];
const [kfs, selectSec] = await timed('selectKeyframes', () => selectKeyframes(loaded, clicks, { durationSec: prep.durationSec, maxFrames }));
let renderSec = 0;
let rendered = 0;
let renderWarnings: string[] = [];
if (render) {
  const [res, s] = await timed('renderFrames', () => renderFrames(prep.path, kfs, { workDir: work, durationSec: prep.durationSec, clicks, width: prep.probe.width, height: prep.probe.height }));
  renderSec = s;
  rendered = res.frames.length;
  renderWarnings = res.warnings;
}
const totalSec = (performance.now() - startAll) / 1000;
clearInterval(sampler);
peakRss = Math.max(peakRss, process.memoryUsage().rss);
const maxRssKb = process.resourceUsage().maxRSS;

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const a = analyzeScan(loaded);
let gallerySamples = 0;
for (let i = 0; i < a.frames; i++) gallerySamples += a.gallery[i] as number;
const per5 = new Array<number>(Math.ceil(D / 300)).fill(0);
for (const k of kfs) per5[Math.min(per5.length - 1, Math.floor(k.t / 300))]! += 1;
const byKind: Record<string, number> = {};
for (const k of kfs) byKind[k.kind] = (byKind[k.kind] ?? 0) + 1;
const has = (lo: number, hi: number, kinds?: Keyframe['kind'][]) => kfs.some((k) => k.t >= lo && k.t < hi && (!kinds || kinds.includes(k.kind)));
const changes = pages.slice(1);
const changeHit = changes.filter((p) => has(p.start, p.start + 4));
const toastHit = toasts.filter((t) => has(t.start, t.start + t.dur));
const galleryFrames = kfs.filter((k) => inGallery(k.t));

console.log('');
console.log(`Duration ${formatTime(prep.durationSec)} · scan ${scan.frames} samples · ${(a.frames ? (gallerySamples / a.frames) * 100 : 0).toFixed(1)}% of samples in gallery mode`);
console.log(`Wall time (prepare → ${render ? 'render' : 'select'}): ${totalSec.toFixed(1)} s   select ${(selectSec * 1000).toFixed(0)} ms${render ? `   render ${rendered}/${kfs.length} frames in ${renderSec.toFixed(1)} s` : ''}`);
console.log(`Peak RSS (node): ${mb(peakRss)} sampled, ${mb(maxRssKb * 1024)} getrusage   heap now ${mb(process.memoryUsage().heapUsed)}`);
console.log(`Frames selected: ${kfs.length}  ${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(', ')}${withClicks ? `  (${clicks.length} synthetic clicks)` : ''}`);
console.log(`Frames per 5 minutes: ${per5.join(' ')}`);
console.log(`Screen changes with a frame within 4 s: ${changeHit.length}/${changes.length}`);
const missed = changes.filter((p) => !changeHit.includes(p)).map((p) => formatTime(p.start));
if (missed.length) console.log(`  missed: ${missed.join(', ')}`);
console.log(`Toasts with a frame while visible: ${toastHit.length}/${toasts.length}  (${toasts.map((t) => `${formatTime(t.start)}/${t.dur}s${toastHit.includes(t) ? '✓' : '✗'}`).join(' ')})`);
console.log(`Gallery stretches: ${galleryFrames.length} frames (${galleryFrames.map((k) => `${k.kind}@${formatTime(k.t)}`).join(', ')})`);
if (renderWarnings.length) console.log(`Render warnings:\n  ${renderWarnings.join('\n  ')}`);
console.log(`Frames: ${join(work, 'frames')}`);
