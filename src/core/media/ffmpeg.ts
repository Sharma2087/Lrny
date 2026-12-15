// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Run the verified media tool from the build or app resources.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CancelledError } from '../util/abort.ts';
import { withoutStoredKeys } from '../util/env.ts';
export function ffmpegPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VL_FFMPEG) return env.VL_FFMPEG;
  const file = fileURLToPath(import.meta.url);
  const dist = file.endsWith('.ts') ? join(dirname(file), '../../../dist') : dirname(file);
  const parent = dirname(dist);
  const folder = basename(parent) === 'app.asar' ? join(dirname(parent), 'media') : join(dist, 'media');
  const path = join(folder, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (!existsSync(path)) throw new Error('The Lrny media tool is missing. Reinstall the app or run npm run build in a development checkout.');
  return path;
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Receives stdout chunks as they arrive instead of buffering them. */
  onStdout?: (chunk: Buffer) => void;
  onStderrLine?: (line: string) => void;
  /** Throw when the exit code is not 0 (default true). */
  check?: boolean;
  input?: Buffer | string;
}

/** Runs ffmpeg with the given arguments (`-hide_banner -nostdin` are added). */
export function runFfmpeg(args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new CancelledError());
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', ...args], { env: withoutStoredKeys(process.env), stdio: [opts.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    let lineBuf = '';
    const onAbort = () => child.kill('SIGKILL');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    let failed = false;
    const fail = (error: unknown) => {
      failed = true;
      onAbort();
      reject(error);
    };
    child.stdout!.on('data', (d: Buffer) => {
      if (failed) return;
      try { if (opts.onStdout) opts.onStdout(d); else out.push(d); } catch (error) { fail(error); }
    });
    child.stdin?.on('error', fail);
    child.stderr!.on('data', (d: Buffer) => {
      const s = d.toString();
      if (err.length < 2_000_000) err += s;
      if (opts.onStderrLine) {
        lineBuf += s;
        const lines = lineBuf.split(/\r|\n/);
        lineBuf = lines.pop() ?? '';
        try { for (const l of lines) if (l) opts.onStderrLine(l); } catch (error) { fail(error); }
      }
    });
    if (opts.input && child.stdin) child.stdin.end(opts.input);
    child.on('error', (e) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(new CancelledError());
      const res = { code: code ?? -1, stdout: Buffer.concat(out), stderr: err };
      if ((opts.check ?? true) && res.code !== 0) {
        const tail = err.trim().split('\n').slice(-6).join('\n');
        return reject(new Error(`ffmpeg failed (exit ${res.code}): ${tail}`));
      }
      resolve(res);
    });
  });
}

export interface ProbeResult {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  audioChannels: number | null;
  audioSampleRate: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  /** When the file says it was recorded (container creation_time, ISO), if it says so plausibly. */
  creationTime: string | null;
}

/** Probes a media file by parsing `ffmpeg -i` output (no ffprobe needed). */
export async function probe(file: string, signal?: AbortSignal): Promise<ProbeResult> {
  const r = await runFfmpeg(['-i', file], { signal, check: false });
  return parseProbe(r.stderr);
}

export function parseProbe(stderr: string): ProbeResult {
  const res: ProbeResult = {
    durationSec: null,
    width: null,
    height: null,
    fps: null,
    hasVideo: false,
    hasAudio: false,
    audioChannels: null,
    audioSampleRate: null,
    videoCodec: null,
    audioCodec: null,
    creationTime: null,
  };
  // The container's own creation_time comes before the first stream; 1904/1970 zero dates mean "not set".
  const created = /creation_time\s*:\s*(\S+)/.exec(stderr.split(/\n\s*Stream #/)[0] ?? '')?.[1];
  if (created && Date.parse(created) >= Date.parse('2000-01-01T00:00:00Z')) res.creationTime = new Date(created).toISOString();
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (dur) res.durationSec = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
  for (const line of stderr.split('\n')) {
    const v = /Stream #\d+:\d+.*?: Video: (\w+).*?(\d{2,5})x(\d{2,5})/.exec(line);
    if (v && !res.hasVideo) {
      res.hasVideo = true;
      res.videoCodec = v[1] ?? null;
      res.width = Number(v[2]);
      res.height = Number(v[3]);
      const fps = /([\d.]+) fps/.exec(line) ?? /([\d.]+) tbr/.exec(line);
      if (fps) res.fps = Number(fps[1]);
    }
    const a = /Stream #\d+:\d+.*?: Audio: (\w+)[^,]*, (\d+) Hz, ([^,]+)/.exec(line);
    if (a && !res.hasAudio) {
      res.hasAudio = true;
      res.audioCodec = a[1] ?? null;
      res.audioSampleRate = Number(a[2]);
      const layout = (a[3] ?? '').trim();
      res.audioChannels = layout === 'mono' ? 1 : layout === 'stereo' ? 2 : Number(/(\d+) channels/.exec(layout)?.[1] ?? NaN) || null;
    }
  }
  return res;
}

/** Duration of a MediaRecorder WebM is often missing; decoding to null finds it. */
export async function measureDuration(file: string, signal?: AbortSignal): Promise<number | null> {
  const r = await runFfmpeg(['-i', file, '-map', '0:v:0?', '-map', '0:a:0?', '-f', 'null', '-'], { signal, check: false });
  const times = [...r.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = times.at(-1);
  if (!last) return null;
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

export interface ChannelLevel {
  channel: number;
  /** null = digital silence. */
  rmsDb: number | null;
  peakDb: number | null;
}

/** Below this a channel holds nothing anyone could transcribe. */
export const SILENCE_DB = -70;

const decibels = (text: string): number | null => {
  const v = Number(text);
  return Number.isFinite(v) ? v : null;
};

export function parseChannelLevels(stderr: string): ChannelLevel[] {
  const levels: ChannelLevel[] = [];
  let current: ChannelLevel | null = null;
  for (const line of stderr.split('\n')) {
    const channel = /Channel: (\d+)/.exec(line);
    if (channel) levels.push((current = { channel: Number(channel[1]), rmsDb: null, peakDb: null }));
    else if (/Overall/.test(line)) current = null;
    else if (current) {
      const rms = /RMS level dB: (\S+)/.exec(line);
      const peak = /Peak level dB: (\S+)/.exec(line);
      if (rms) current.rmsDb = decibels(rms[1] as string);
      if (peak) current.peakDb = decibels(peak[1] as string);
    }
  }
  return levels;
}

/** Loudness of each channel of the first audio track, over the whole file or its first `limitSec`. */
export async function channelLevels(file: string, opts: { signal?: AbortSignal; limitSec?: number } = {}): Promise<ChannelLevel[]> {
  const limit = opts.limitSec ? ['-t', String(opts.limitSec)] : [];
  const r = await runFfmpeg([...limit, '-i', file, '-map', '0:a:0', '-af', 'astats=metadata=0', '-f', 'null', '-'], { signal: opts.signal, check: false });
  return parseChannelLevels(r.stderr);
}
