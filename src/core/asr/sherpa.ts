// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// On-device speech recognition: Parakeet-TDT through sherpa-onnx, Silero VAD for segmentation, one pass per stereo
// channel (left = microphone "me", right = system audio "them"). The native engine sits behind SpeechEngine so the
// channel logic runs in tests with a fake.
import { turnSplitter, type Diarize, type Turn } from './speakers.ts';
import { randomUUID } from 'node:crypto';
import { statSync, writeSync } from 'node:fs';
import { type FileHandle, open, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '../media/ffmpeg.ts';
import type { Participant, TranscriptSegment } from '../schemas.ts';
import { isCancelled, throwIfAborted } from '../util/abort.ts';
import { nativeRequire } from '../util/native.ts';
import { modelFiles, modelDir, VAD_MODEL } from './models.ts';

export const SAMPLE_RATE = 16_000;
/** Silero windows are 512 samples at 16 kHz. */
const VAD_WINDOW = 512;
/** Hard cap on what the recognizer hears at once (the VAD aims for 20 s). */
const MAX_SEGMENT_SEC = 30;
/** Peak below this (about -80 dBFS) counts as a silent channel. */
const SILENCE_PEAK = 1e-4;
const READ_SAMPLES = SAMPLE_RATE * 10;
const PRE_PAD_SEC = 0.3;
const POST_PAD_SEC = 0.2;

export type AsrChannel = 'left' | 'right' | 'mixed';

export interface SpeechSegment {
  /** Sample index of the first sample in the channel. */
  start: number;
  samples: Float32Array;
}

export interface Segmenter {
  accept(samples: Float32Array): void;
  /** Call once at the end so the last segment comes out. */
  flush(): void;
  drain(): SpeechSegment[];
}

export interface RecognizedText {
  text: string;
  tokens: string[];
  /** Token start times in seconds from the segment start. */
  timestamps: number[];
  durations: number[];
}

export interface SpeechEngine {
  modelId: string;
  close?(): void;
  createSegmenter(): Segmenter;
  recognize(samples: Float32Array): Promise<RecognizedText>;
}

export interface ChannelPlan {
  channel: AsrChannel;
  speaker: string | null;
  /** ffmpeg audio filter that extracts this channel; null = downmix everything to mono. */
  filter: string | null;
}

export interface AsrProgress {
  /** Seconds of audio processed, across all channels. */
  done: number;
  total: number;
  channel: AsrChannel;
  speaker: string | null;
  message: string;
}

export interface AsrWarning {
  message: string;
  fix?: string;
  /** Set for a channel skipped because it is silent. */
  code?: 'silent-channel';
}

const isElectron = () => Boolean(process.versions.electron);

// ---------------------------------------------------------------------------
// Channel → speaker
// ---------------------------------------------------------------------------

/** The name for a stereo channel: the one participant on it, else the one "me"/"them" without a channel, else Me/Them. */
export function speakerForChannel(participants: readonly Participant[], channel: 'left' | 'right'): string {
  const on = participants.filter((p) => p.channel === channel && p.name.trim());
  if (on.length === 1) return on[0]!.name.trim();
  const fallback = channel === 'left' ? 'Me' : 'Them';
  if (on.length > 1) return fallback;
  const role = channel === 'left' ? 'me' : 'them';
  const byRole = participants.filter((p) => p.role === role && p.channel === null && p.name.trim());
  return byRole.length === 1 ? byRole[0]!.name.trim() : fallback;
}

/**
 * Which passes to run. Stereo recordings get one pass per channel; a mixed (or mono) track gets one pass with no
 * speaker, since one voice cannot be told from another.
 */
export function planChannels(layout: 'stereo-me-them' | 'mixed' | 'none', participants: readonly Participant[], audioChannels: number | null): ChannelPlan[] {
  if (layout === 'none') return [];
  if (layout === 'stereo-me-them' && audioChannels !== 1) {
    return [
      { channel: 'left', speaker: speakerForChannel(participants, 'left'), filter: 'pan=mono|c0=c0' },
      { channel: 'right', speaker: speakerForChannel(participants, 'right'), filter: 'pan=mono|c0=c1' },
    ];
  }
  return [{ channel: 'mixed', speaker: null, filter: null }];
}

// ---------------------------------------------------------------------------
// sherpa-onnx engine
// ---------------------------------------------------------------------------

interface SherpaResult {
  text?: string;
  tokens?: string[];
  timestamps?: number[];
  durations?: number[];
}
interface SherpaStream {
  acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void;
}
interface SherpaRecognizer {
  createStream(): SherpaStream;
  decodeAsync(s: SherpaStream): Promise<SherpaResult>;
}
interface SherpaVad {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  front(enableExternalBuffer?: boolean): { start: number; samples: Float32Array };
  pop(): void;
  flush(): void;
}
interface SherpaModule {
  OfflineRecognizer: { createAsync(config: unknown): Promise<SherpaRecognizer> };
  Vad: new (config: unknown, bufferSizeInSeconds: number) => SherpaVad;
}

function loadSherpa(): SherpaModule {
  try {
    return nativeRequire('sherpa-onnx-node') as SherpaModule;
  } catch (err) {
    const detail = err instanceof Error ? err.message.split('\n')[0] : String(err);
    throw new Error(`The speech engine (sherpa-onnx) could not be loaded: ${detail}. Reinstall Lrny (or run \`npm install\` in a dev checkout).`);
  }
}

export interface SherpaEngineOptions {
  numThreads?: number;
}

export function defaultThreads(): number {
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

/** Loads Parakeet and Silero VAD from an installed model folder (several seconds; about 1.5 GB of memory). */
export async function loadSherpaEngine(modelsDir: string, modelId: string, opts: SherpaEngineOptions = {}): Promise<SpeechEngine> {
  const sherpa = loadSherpa();
  const files = modelFiles(modelsDir, modelId);
  for (const f of Object.values(files)) {
    try {
      statSync(f);
    } catch {
      throw new Error(`The speech model is incomplete (${f} is missing). Download it again in Settings → Recording → Speech to text, or run \`visuallearner models download\`.`);
    }
  }
  const numThreads = opts.numThreads ?? defaultThreads();
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads,
      provider: 'cpu',
      debug: 0,
      modelType: 'nemo_transducer',
    },
    decodingMethod: 'greedy_search',
  });
  return withSilero(modelsDir, modelId, async samples => {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    const r = await recognizer.decodeAsync(stream);
    return { text: (r.text ?? '').trim(), tokens: r.tokens ?? [], timestamps: r.timestamps ?? [], durations: r.durations ?? [] };
  });
}

export function withSilero(modelsDir: string, modelId: string, recognize: SpeechEngine['recognize']): SpeechEngine {
  const sherpa = loadSherpa();
  const external = !isElectron();
  const vadConfig = {
    sileroVad: { model: join(modelDir(modelsDir, VAD_MODEL), 'silero_vad.onnx'), threshold: 0.5, minSpeechDuration: 0.25, minSilenceDuration: 0.5, windowSize: VAD_WINDOW, maxSpeechDuration: 20 },
    sampleRate: SAMPLE_RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  };
  return {
    modelId,
    createSegmenter(): Segmenter {
      const vad = new sherpa.Vad(vadConfig, MAX_SEGMENT_SEC * 2 + 10);
      const take = (): SpeechSegment[] => {
        const out: SpeechSegment[] = [];
        while (!vad.isEmpty()) {
          const seg = vad.front(external);
          // Copy before pop: an external buffer may be released with the segment.
          out.push({ start: seg.start, samples: new Float32Array(seg.samples) });
          vad.pop();
        }
        return out;
      };
      let pending: SpeechSegment[] = [];
      // The VAD mis-times segments when handed long buffers, so it only ever sees whole 512-sample windows.
      let rest = new Float32Array(0);
      return {
        accept(samples) {
          let buf = samples;
          if (rest.length) {
            buf = new Float32Array(rest.length + samples.length);
            buf.set(rest);
            buf.set(samples, rest.length);
          }
          const whole = buf.length - (buf.length % VAD_WINDOW);
          for (let i = 0; i < whole; i += VAD_WINDOW) {
            vad.acceptWaveform(buf.subarray(i, i + VAD_WINDOW));
            if (!vad.isEmpty()) pending.push(...take());
          }
          rest = buf.slice(whole);
        },
        flush() {
          if (rest.length) {
            const last = new Float32Array(VAD_WINDOW);
            last.set(rest);
            vad.acceptWaveform(last);
            rest = new Float32Array(0);
          }
          vad.flush();
          pending.push(...take());
        },
        drain() {
          const out = pending;
          pending = [];
          return out;
        },
      };
    },
    recognize,
  };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Splits a segment longer than maxSec at the quietest 100 ms in its last third, repeatedly. */
export function splitLongSegment(seg: SpeechSegment, maxSec = MAX_SEGMENT_SEC): SpeechSegment[] {
  const max = Math.round(maxSec * SAMPLE_RATE);
  const out: SpeechSegment[] = [];
  let offset = 0;
  const { samples } = seg;
  while (samples.length - offset > max) {
    const win = SAMPLE_RATE / 10;
    let best = offset + max;
    let bestEnergy = Infinity;
    for (let s = offset + Math.round((max * 2) / 3); s + win <= offset + max; s += win / 2) {
      let e = 0;
      for (let i = s; i < s + win; i++) e += samples[i]! * samples[i]!;
      if (e < bestEnergy) {
        bestEnergy = e;
        best = s + win / 2;
      }
    }
    out.push({ start: seg.start + offset, samples: samples.subarray(offset, best) });
    offset = best;
  }
  out.push({ start: seg.start + offset, samples: samples.subarray(offset) });
  return out;
}

/** One recognized VAD segment → sentence-sized transcript segments, timed from the token timestamps. */
export function sentencesFrom(r: RecognizedText, startSec: number, lengthSec: number, speaker: string | null, channel: AsrChannel): TranscriptSegment[] {
  const round = (t: number) => Math.round(t * 1000) / 1000;
  const whole = (): TranscriptSegment[] => (r.text ? [{ start: round(startSec), end: round(startSec + lengthSec), speaker, channel, text: r.text }] : []);
  const n = r.tokens.length;
  if (!n || r.timestamps.length !== n) return whole();
  // Sentence boundaries: a token ending in . ? ! followed by the start of a new word.
  const cuts: number[] = [];
  for (let i = 0; i < n - 1; i++) if (/[.?!。？！]["'”’)]*$/.test(r.tokens[i]!) && /^[\s▁]/.test(r.tokens[i + 1]!)) cuts.push(i);
  cuts.push(n - 1);
  const out: TranscriptSegment[] = [];
  let first = 0;
  for (const [k, last] of cuts.entries()) {
    const text = r.tokens.slice(first, last + 1).join('').replace(/[\s▁]+/g, ' ').trim();
    const s = Math.max(0, r.timestamps[first]!);
    const e = k === cuts.length - 1 ? lengthSec : Math.min(lengthSec, r.timestamps[last]! + (r.durations[last] ?? 0));
    if (text) out.push({ start: round(startSec + s), end: round(startSec + Math.max(s, e)), speaker, channel, text });
    first = last + 1;
  }
  return out.length ? out : whole();
}

// ---------------------------------------------------------------------------
// Running the passes
// ---------------------------------------------------------------------------

export interface TranscribeAudioOptions {
  diarize?: Diarize;
  /** Folder for the temporary decoded audio (the recording's .vl folder). */
  workDir: string;
  /** Media duration, for progress before the audio is decoded. */
  durationSec?: number | null;
  signal?: AbortSignal;
  onProgress?: (p: AsrProgress) => void;
  onWarning?: (w: AsrWarning) => void;
  /** Channels transcribed at the same time (default: all of them). */
  concurrency?: number;
}

function channelLabel(plan: ChannelPlan): string {
  if (plan.channel === 'left') return `the microphone (left channel${plan.speaker ? `, ${plan.speaker}` : ''})`;
  if (plan.channel === 'right') return `the system audio (right channel${plan.speaker ? `, ${plan.speaker}` : ''})`;
  return 'the audio';
}

function silentFix(plan: ChannelPlan): string {
  if (plan.channel === 'left') return 'If you spoke, check the microphone permission and input device, and that the microphone toggle was on when recording.';
  if (plan.channel === 'right') return 'If others spoke, check that system audio was on when recording; macOS sometimes hands over a dead audio track — record again if so.';
  return 'Check that the recording has sound, or import a .vtt/.srt transcript with it.';
}

/** Decodes one channel to a 16 kHz mono float32 file (bounded memory however long the recording) and returns its peak. */
async function spool(file: string, plan: ChannelPlan, fd: number, signal?: AbortSignal): Promise<{ samples: number; peak: number }> {
  let peak = 0;
  let bytes = 0;
  let carry: Buffer = Buffer.alloc(0);
  const args = ['-v', 'error', '-i', file, '-map', '0:a:0', '-vn', ...(plan.filter ? ['-af', plan.filter] : ['-ac', '1']), '-ar', String(SAMPLE_RATE), '-acodec', 'pcm_f32le', '-f', 'f32le', 'pipe:1'];
  await runFfmpeg(args, {
    signal,
    onStdout: (chunk) => {
      for (let offset = 0; offset < chunk.length;) {
        const n = writeSync(fd, chunk, offset, chunk.length - offset);
        if (!n) throw new Error('Audio write stalled. Check free disk space.');
        offset += n;
      }
      bytes += chunk.length;
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const whole = buf.length - (buf.length % 4);
      for (let i = 0; i < whole; i += 4) {
        const v = Math.abs(buf.readFloatLE(i));
        if (v > peak) peak = v;
      }
      carry = Buffer.from(buf.subarray(whole));
    },
  });
  return { samples: Math.floor(bytes / 4), peak };
}

/**
 * Transcribes each planned channel on its own (by default all channels at once, sharing the recognizer) and
 * returns all segments in time order. A silent channel is skipped with a warning; cancelling stops between segments.
 */
export async function transcribeChannels(file: string, plans: readonly ChannelPlan[], engine: SpeechEngine, opts: TranscribeAudioOptions): Promise<TranscriptSegment[]> {
  throwIfAborted(opts.signal);
  const known = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : 0;
  const pos = plans.map(() => 0);
  const len = plans.map(() => known);
  const report = (i: number, message: string) => {
    const guess = Math.max(...len);
    const total = len.reduce((n, l) => n + (l || guess), 0);
    const done = pos.reduce((n, p) => n + p, 0);
    const plan = plans[i]!;
    opts.onProgress?.({ done: Math.min(done, Math.max(total, done)), total: Math.max(total, done), channel: plan.channel, speaker: plan.speaker, message });
  };
  // A failure in one channel stops the others; the caller's signal stops all.
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  const runOne = async (plan: ChannelPlan, i: number): Promise<TranscriptSegment[]> => {
    const who = plan.speaker ? ` (${plan.speaker})` : '';
    report(i, `Decoding audio${who}`);
    const dest = join(opts.workDir, `asr-${plan.channel}-${randomUUID()}.f32`);
    const fh = await open(dest, 'wx+', 0o600);
    try {
      // On POSIX the descriptor alone keeps the scratch audio alive, even if processing crashes.
      if (process.platform !== 'win32') await rm(dest);
      const { samples, peak } = await spool(file, plan, fh.fd, signal);
      len[i] = samples / SAMPLE_RATE;
      if (samples === 0 || peak < SILENCE_PEAK) {
        const label = channelLabel(plan);
        opts.onWarning?.({ message: `${label[0]!.toUpperCase()}${label.slice(1)} is silent, so it was not transcribed.`, fix: silentFix(plan), code: 'silent-channel' });
        pos[i] = len[i]!;
        report(i, `Skipped silent audio${who}`);
        return [];
      }
      let turns: Turn[] | undefined;
      if (opts.diarize && plan.channel !== 'left') {
        report(i, 'Separating speakers on this computer');
        try {
          turns = await opts.diarize(fh, samples, signal);
          if (!turns.length) throw new Error('No distinct speaker turns were detected.');
        } catch (error) {
          throwIfAborted(signal);
          turns = undefined;
          opts.onWarning?.({ message: 'Speaker separation was unavailable. ' + (error instanceof Error ? error.message : ''), fix: 'The transcript will keep the original audio channels. You can import a transcript with speaker labels.' });
        }
      }
      return await recognizeSpool(fh, samples, plan, engine, signal, turns, (sec) => {
        pos[i] = sec;
        report(i, `Transcribing${who}`);
      });
    } finally {
      await fh.close();
      if (process.platform === 'win32') await rm(dest, { force: true });
    }
  };
  const results: TranscriptSegment[][] = plans.map(() => []);
  const errors: unknown[] = [];
  let next = 0;
  const workers = Math.max(1, Math.min(opts.concurrency ?? plans.length, plans.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < plans.length && !signal.aborted) {
        const i = next++;
        try {
          results[i] = await runOne(plans[i]!, i);
        } catch (err) {
          errors.push(err);
          stop.abort();
        }
      }
    }),
  );
  throwIfAborted(opts.signal);
  if (errors.length) throw errors.find((e) => !isCancelled(e)) ?? errors[0];
  const segments = results.flat();
  segments.sort((a, b) => a.start - b.start || order(a.channel) - order(b.channel));
  return segments;
}

const order = (c: TranscriptSegment['channel']) => (c === 'left' ? 0 : c === 'right' ? 1 : 2);

async function recognizeSpool(fh: FileHandle, samples: number, plan: ChannelPlan, engine: SpeechEngine, signal: AbortSignal | undefined, turns: Turn[] | undefined, progress: (sec: number) => void): Promise<TranscriptSegment[]> {
  const out: TranscriptSegment[] = [];
  const segmenter = engine.createSegmenter();
  const split = turns ? turnSplitter(turns) : (from: number, to: number) => [{ from, to, speaker: plan.speaker }];
  const read = async (from: number, to: number): Promise<Float32Array> => {
    const n = Math.max(0, to - from);
    const bytes = Buffer.alloc(n * 4);
    const { bytesRead } = await fh.read(bytes, 0, n * 4, from * 4);
    // Copy into an aligned Float32Array (Buffer offsets need not be 4-byte aligned).
    const f = new Float32Array(Math.floor(bytesRead / 4));
    new Uint8Array(f.buffer).set(bytes.subarray(0, f.length * 4));
    return f;
  };
  let paddedEnd = 0;
  const handle = async (segs: SpeechSegment[]) => {
    for (const vadSeg of segs) {
      throwIfAborted(signal);
      // Silero starts segments a little late and clips the first word, so the recognizer hears some padding.
      const from = Math.max(paddedEnd, vadSeg.start - Math.round(PRE_PAD_SEC * SAMPLE_RATE), 0);
      const to = Math.min(samples, vadSeg.start + vadSeg.samples.length + Math.round(POST_PAD_SEC * SAMPLE_RATE));
      paddedEnd = to;
      for (const part of split(from, to, vadSeg.start, vadSeg.start + vadSeg.samples.length)) {
        const padded: SpeechSegment = { start: part.from, samples: await read(part.from, part.to) };
        for (const seg of splitLongSegment(padded)) {
          throwIfAborted(signal);
          if (seg.samples.length < SAMPLE_RATE * 0.1) continue;
          const r = await engine.recognize(seg.samples);
          out.push(...sentencesFrom(r, seg.start / SAMPLE_RATE, seg.samples.length / SAMPLE_RATE, part.speaker, plan.channel));
        }
      }
    }
  };
  let pos = 0;
  while (pos < samples) {
    throwIfAborted(signal);
    const chunk = await read(pos, Math.min(samples, pos + READ_SAMPLES));
    if (!chunk.length) break;
    segmenter.accept(chunk);
    await handle(segmenter.drain());
    pos += chunk.length;
    progress(pos / SAMPLE_RATE);
  }
  segmenter.flush();
  await handle(segmenter.drain());
  return out;
}
