// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Generates the ground-truth fixture (npm run fixture): renders the scripted Teamspace / BuildBoard screens in an
// offscreen Electron window at 10 fps, narrates with macOS `say` (Maya left, Alex right), and writes a live recording
// folder, a plain meeting import (mixed audio + Teams VTT) and ground-truth.json under fixtures/out/teamspace/.
// Usage: electron dist/fixture.cjs [--out <dir>]
import { app, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureEncoder, encodeFixture } from './encoder.ts';
import { probe } from '../../src/core/media/ffmpeg.ts';
import { blankSession } from '../../src/core/library.ts';
import { Session, TimelineEvent, type RawTimelineEvent } from '../../src/core/schemas.ts';
import { mapLimit } from '../../src/core/util/abort.ts';
import { ensureDir, writeFileAtomic, writeJson, writeJsonl } from '../../src/core/util/fs.ts';
import { channelLevel, mixTracks, SAMPLE_RATE, synthesize, wav, type Voice } from './audio.ts';
import { buildGroundTruth } from './ground-truth.ts';
import { FPS, HEIGHT, LINES, PEOPLE, WIDTH, buildPlan, stateAt, type Positions, type Rect, type ScreenState } from './scenario.ts';
import { screensHtml } from './screens.ts';
import { formatVtt, toCues } from './vtt.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RECORDING_ID = '2026-10-20-101713-triage-a-failed-build';
const CREATED_AT = '2026-10-20T17:17:13.500Z';
const MEDIA_STARTED_AT = Date.parse('2026-10-20T17:17:15.000Z');
const VOICES: Record<'maya' | 'alex', Voice> = { maya: { name: PEOPLE.maya.voice, rate: 182 }, alex: { name: PEOPLE.alex.voice, rate: 178 } };

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

const log = (msg: string) => process.stdout.write(`[fixture] ${msg}\n`);

async function size(file: string): Promise<string> {
  const s = await stat(file);
  return s.size > 1e6 ? `${(s.size / 1e6).toFixed(1)} MB` : `${Math.round(s.size / 1e3)} kB`;
}

async function main(): Promise<void> {
  const started = Date.now();
  const outDir = arg('--out') ?? join(ROOT, 'fixtures', 'out', 'teamspace');
  const liveDir = await ensureDir(join(outDir, 'live'));
  const work = await ensureDir(join(dirname(outDir), '.work', basename(outDir)));

  log(`narrating ${LINES.length} lines with say (${PEOPLE.maya.voice} / ${PEOPLE.alex.voice})`);
  const pcm = new Map<string, Int16Array>();
  await mapLimit(LINES, 4, async (l) => {
    pcm.set(l.id, await synthesize(l.say ?? l.text, VOICES[l.speaker], join(work, 'say'), l.speaker === 'alex' ? 0.6 : 0.7));
  });
  const durations: Record<string, number> = {};
  for (const [id, s] of pcm) durations[id] = s.length / SAMPLE_RATE;

  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  win.webContents.setFrameRate(60);
  const htmlFile = join(work, 'screens.html');
  await writeFile(htmlFile, screensHtml());
  await win.loadFile(htmlFile);
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const render = (s: ScreenState) => js<boolean>(`window.__render(${JSON.stringify(s)})`);

  const draft = buildPlan(durations);
  const positions: Positions = {};
  for (const v of draft.visits) {
    await render(stateAt(draft, v.t));
    const r = await js<Rect | null>(`window.__rect(${JSON.stringify(v.target)})`);
    if (!r) throw new Error(`Target ${v.target} is not visible at t=${v.t.toFixed(2)}s`);
    positions[v.target] ??= r;
  }
  const plan = buildPlan(durations, positions);
  const clicks = plan.timeline.filter((e) => e.type === 'click');
  if (clicks.length !== 11) throw new Error(`Expected 11 clicks, planned ${clicks.length}`);
  log(`planned ${plan.durationSec.toFixed(1)} s, ${plan.frames} frames, ${clicks.length} clicks`);

  const texts = new Set<string>();
  for (let t = 0; t < plan.durationSec; t += 1) {
    await render(stateAt(plan, t));
    for (const s of await js<string[]>('window.__texts()')) texts.add(s);
  }

  const video = join(work, 'video.webm');
  await encodeVideo(plan.frames, (i) => stateAt(plan, i / FPS), render, () => win.webContents.capturePage(), video);
  win.destroy();

  log('mixing audio');
  const placed = plan.lines.map((l) => ({ start: l.start, pcm: pcm.get(l.id) as Int16Array, channel: PEOPLE[l.speaker].channel }));
  const { stereo, mixed } = mixTracks(placed, plan.durationSec);
  const stereoWav = join(work, 'stereo.wav');
  const mixedWav = join(work, 'mixed.wav');
  await writeFile(stereoWav, wav(stereo, 2));
  await writeFile(mixedWav, wav(mixed, 2));
  const mayaOnly = plan.lines.find((l) => l.id === 'm-oom');
  const alexOnly = plan.lines.find((l) => l.id === 'a-timeout');
  if (mayaOnly && alexOnly) {
    const db = (ch: 0 | 1, l: { start: number; end: number }) => channelLevel(stereo, ch, l.start, l.end).toFixed(1);
    log(`levels L/R: Maya-only ${db(0, mayaOnly)}/${db(1, mayaOnly)} dB, Alex-only ${db(0, alexOnly)}/${db(1, alexOnly)} dB`);
  }

  const recording = join(liveDir, 'recording.webm');
  const meeting = join(outDir, 'meeting.webm');
  const mux = (audio: string, out: string) =>
    encodeFixture(['-y', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', out]);
  await mux(stereoWav, recording);
  await mux(mixedWav, meeting);
  const info = await probe(recording);

  const timeline = plan.timeline.map((e) => TimelineEvent.parse(e));
  await writeJsonl(join(liveDir, 'timeline.jsonl'), timeline);
  const raw: RawTimelineEvent[] = timeline.map(({ t, ...rest }) => ({ ...rest, at: MEDIA_STARTED_AT + Math.round(t * 1000) }));
  await writeJsonl(join(liveDir, 'timeline.raw.jsonl'), raw);

  const session = Session.parse(
    blankSession(RECORDING_ID, 'Triage a failed build', {
      notes: 'Showing Alex how I triage a failed CI build before his on-call week.',
      createdAt: CREATED_AT,
      source: 'live',
      display: { id: '1', name: 'Built-in Retina Display', width: WIDTH, height: HEIGHT, scaleFactor: 1, x: 0, y: 0 },
      media: { file: 'recording.webm', durationSec: Math.round((info.durationSec ?? plan.durationSec) * 1000) / 1000, width: WIDTH, height: HEIGHT, fps: FPS, mediaStartedAt: MEDIA_STARTED_AT, hasAudio: true },
      audioLayout: 'stereo-me-them',
      participants: [
        { id: PEOPLE.maya.id, name: PEOPLE.maya.name, channel: 'left', role: 'me' },
        { id: PEOPLE.alex.id, name: PEOPLE.alex.name, channel: 'right', role: 'them' },
      ],
      transcript: null,
      capture: { microphone: true, systemAudio: true, clicks: true, controls: true, fieldText: false },
      meetingConsent: true,
      status: 'recorded',
    }),
  );
  await writeJson(join(liveDir, 'session.json'), session);

  const cues = toCues(plan.lines.map((l) => ({ speaker: PEOPLE[l.speaker].name, start: l.start, end: l.end, text: l.text })));
  await writeFileAtomic(join(outDir, 'meeting.vtt'), formatVtt(cues));
  const truth = buildGroundTruth(plan, [...texts].sort(), new Date().toISOString());
  await writeJson(join(outDir, 'ground-truth.json'), truth);

  const rel = (f: string) => relative(ROOT, f);
  log(`recording ${rel(recording)} ${await size(recording)} · ${info.durationSec?.toFixed(2)} s · ${info.width}x${info.height} · ${info.fps} fps · audio ${info.audioCodec} ${info.audioChannels} ch`);
  log(`meeting   ${rel(meeting)} ${await size(meeting)} · ${rel(join(outDir, 'meeting.vtt'))} ${cues.length} cues`);
  log(`timeline  ${timeline.length} events (${clicks.length} clicks) · ground truth ${rel(join(outDir, 'ground-truth.json'))}`);
  log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

/** Renders every frame, captures it, and streams raw BGRA to ffmpeg (VP8 WebM). Unchanged states reuse the last frame. */
async function encodeVideo(
  frames: number,
  stateOf: (i: number) => ScreenState,
  render: (s: ScreenState) => Promise<boolean>,
  capture: () => Promise<Electron.NativeImage>,
  out: string,
): Promise<void> {
  const args = ['-hide_banner', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', 'pipe:0'];
  args.push('-c:v', 'libvpx', '-pix_fmt', 'yuv420p', '-b:v', '3M', '-crf', '6', '-qmin', '2', '-qmax', '30', '-deadline', 'good', '-cpu-used', '3', '-g', '100', '-auto-alt-ref', '0', '-threads', '4', '-an', out);
  const ff = spawn(fixtureEncoder(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
  const done = once(ff, 'close');
  const stdin = ff.stdin;
  let last = '';
  let buf: Buffer | null = null;
  let captured = 0;
  const t0 = Date.now();
  for (let i = 0; i < frames; i++) {
    const s = stateOf(i);
    const key = JSON.stringify(s);
    if (key !== last || !buf) {
      await render(s);
      let img = await capture();
      const sz = img.getSize();
      if (sz.width !== WIDTH || sz.height !== HEIGHT) img = img.resize({ width: WIDTH, height: HEIGHT });
      buf = img.toBitmap();
      if (buf.length !== WIDTH * HEIGHT * 4) throw new Error(`Captured frame has ${buf.length} bytes, expected ${WIDTH * HEIGHT * 4}`);
      last = key;
      captured++;
    }
    if (!stdin.write(buf)) await once(stdin, 'drain');
    if (i % 200 === 0) log(`frame ${i}/${frames}`);
  }
  stdin.end();
  const [code] = (await done) as [number | null];
  if (code !== 0) throw new Error(`ffmpeg video encode failed (exit ${code}): ${err.trim().split('\n').slice(-4).join(' | ')}`);
  log(`encoded ${frames} frames (${captured} rendered) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.dock?.hide();
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(main)
  .then(
    () => app.exit(0),
    (e: unknown) => {
      process.stderr.write(`[fixture] failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
      app.exit(1);
    },
  );
