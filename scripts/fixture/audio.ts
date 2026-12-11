// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Fixture audio: macOS `say` voices per line, decoded to 48 kHz PCM, and mixed into the meeting tracks.
// Live layout is stereo with left = Maya (microphone, "me") and right = Alex (system audio, "them").
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runFfmpeg } from '../../src/core/media/ffmpeg.ts';
import { ensureDir, sha256 } from '../../src/core/util/fs.ts';

export const SAMPLE_RATE = 48000;

export interface Voice {
  name: string;
  rate: number;
}

export function sayToFile(text: string, voice: Voice, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('say', ['-v', voice.name, '-r', String(voice.rate), '-o', file, text], { timeout: 60_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`say failed for voice ${voice.name}: ${stderr || err.message}. Check the voice exists: say -v '?'`));
      else resolve();
    });
  });
}

/** Speaks a line (cached by voice, rate and text) and returns mono 16-bit samples at 48 kHz, peak-normalised. */
export async function synthesize(text: string, voice: Voice, cacheDir: string, peak = 0.7): Promise<Int16Array> {
  await ensureDir(cacheDir);
  const file = join(cacheDir, `${sha256(`${voice.name}|${voice.rate}|${text}`).slice(0, 20)}.aiff`);
  if (!existsSync(file)) await sayToFile(text, voice, file);
  const r = await runFfmpeg(['-i', file, '-f', 's16le', '-ac', '1', '-ar', String(SAMPLE_RATE), 'pipe:1']);
  const pcm = new Int16Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~1)));
  return normalize(trimSilence(pcm), peak);
}

/** Drops leading/trailing near-silence so a line's duration is its speech. Keeps 40 ms either side. */
export function trimSilence(pcm: Int16Array, threshold = 200): Int16Array {
  let a = 0;
  let b = pcm.length - 1;
  while (a < pcm.length && Math.abs(pcm[a] ?? 0) < threshold) a++;
  while (b > a && Math.abs(pcm[b] ?? 0) < threshold) b--;
  const pad = Math.round(SAMPLE_RATE * 0.04);
  return pcm.slice(Math.max(0, a - pad), Math.min(pcm.length, b + pad + 1));
}

export function normalize(pcm: Int16Array, peak: number): Int16Array {
  let max = 1;
  for (const v of pcm) max = Math.max(max, Math.abs(v));
  const g = (peak * 32767) / max;
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = Math.round((pcm[i] ?? 0) * g);
  return out;
}

export interface Placed {
  start: number;
  pcm: Int16Array;
  channel: 'left' | 'right';
  gain?: number;
}

/**
 * Lays lines onto two interleaved 16-bit stereo tracks: `stereo` keeps each voice on its own channel,
 * `mixed` carries both voices on both channels (a plain meeting recording). A faint dither keeps silence non-zero.
 */
export function mixTracks(lines: readonly Placed[], durationSec: number): { stereo: Int16Array; mixed: Int16Array } {
  const n = Math.round(durationSec * SAMPLE_RATE);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (const l of lines) {
    const dst = l.channel === 'left' ? left : right;
    const g = l.gain ?? 1;
    const off = Math.round(l.start * SAMPLE_RATE);
    for (let i = 0; i < l.pcm.length && off + i < n; i++) if (off + i >= 0) dst[off + i] = (dst[off + i] ?? 0) + (l.pcm[i] ?? 0) * g;
  }
  const stereo = new Int16Array(n * 2);
  const mixed = new Int16Array(n * 2);
  let seed = 1234567;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return ((seed >>> 16) % 5) - 2;
  };
  const clip = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));
  for (let i = 0; i < n; i++) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    stereo[2 * i] = clip(a + noise());
    stereo[2 * i + 1] = clip(b + noise());
    const m = clip(a + b + noise());
    mixed[2 * i] = m;
    mixed[2 * i + 1] = m;
  }
  return { stereo, mixed };
}

/** A 16-bit PCM WAV file. */
export function wav(samples: Int16Array, channels: number, rate = SAMPLE_RATE): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** RMS level in dBFS of one channel of interleaved stereo between two times. */
export function channelLevel(stereo: Int16Array, channel: 0 | 1, from: number, to: number): number {
  const a = Math.max(0, Math.round(from * SAMPLE_RATE));
  const b = Math.min(stereo.length / 2, Math.round(to * SAMPLE_RATE));
  let sum = 0;
  for (let i = a; i < b; i++) sum += (stereo[2 * i + channel] ?? 0) ** 2;
  const rms = Math.sqrt(sum / Math.max(1, b - a)) / 32768;
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}
