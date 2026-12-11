// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Recording-scoped diarization. Use a single clustering pass so labels stay consistent
// after a pause. No enrollment, roster matching, voiceprints on disk or network calls.
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeRequire } from '../util/native.ts';
import { throwIfAborted } from '../util/abort.ts';
import { SPEAKERS_MODEL, modelDir } from './models.ts';

export interface Turn { start: number; end: number; speaker: number }
export type Diarize = (fh: FileHandle, samples: number, signal?: AbortSignal) => Promise<Turn[]>;
const RATE = 16000;

export function localDiarizer(models: string, count: number | null): Diarize {
  return async (fh, samples, signal) => {
    if (samples > 2 * 3600 * RATE) throw new Error('Speaker separation supports recordings up to two hours.');
    if (samples < RATE) return [];
    const dir = modelDir(models, SPEAKERS_MODEL);
    const audio = new Float32Array(samples);
    const bytes = new Uint8Array(audio.buffer);
    for (let pos = 0; pos < bytes.length;) {
      throwIfAborted(signal);
      const { bytesRead } = await fh.read(bytes, pos, Math.min(4 * 1024 * 1024, bytes.length - pos), pos);
      if (!bytesRead) throw new Error('Incomplete audio for speaker separation.');
      pos += bytesRead;
    }
    throwIfAborted(signal);
    const { OfflineSpeakerDiarization } = nativeRequire('sherpa-onnx-node');
    const sd = new OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: join(dir, 'segmentation.onnx') }, numThreads: 2, provider: 'cpu' },
      embedding: { model: join(dir, 'embedding.onnx'), numThreads: 2, provider: 'cpu' },
      clustering: { numClusters: count ?? -1, threshold: 0.8 },
      minDurationOn: 0.3, minDurationOff: 0.5,
    });
    const turns: Turn[] = sd.process(audio);
    throwIfAborted(signal);
    return turns.filter(t => Number.isFinite(t.start) && Number.isFinite(t.end) && t.end > t.start && Number.isInteger(t.speaker) && t.speaker >= 0)
      .sort((a, b) => a.start - b.start);
  };
}

// Partition each speech region at changes of speaker, before ASR, including for
// engines without token timestamps. Keep uncertain speech, without guessing a name.
export function turnSplitter(turns: readonly Turn[]) {
  const labels = new Map<number, string>();
  let first = 0;
  return (from: number, to: number) => {
    const start = from / RATE, end = to / RATE;
    while (first < turns.length && turns[first]!.end <= start) first++;
    const hits: Turn[] = [];
    for (let i = first; i < turns.length && turns[i]!.start < end; i++) {
      const t = turns[i]!;
      if (Math.min(end, t.end) - Math.max(start, t.start) >= 0.1) hits.push(t);
    }
    const cuts = [from];
    for (let i = 1; i < hits.length; i++) {
      const before = hits[i-1]!, after = hits[i]!;
      if (before.speaker === after.speaker || before.end > after.start + 0.15) continue;
      const cut = Math.round((before.end + after.start) * RATE / 2);
      if (cut - cuts.at(-1)! >= 0.25 * RATE && to - cut >= 0.25 * RATE) cuts.push(cut);
    }
    return cuts.map((a, i) => {
      const b = cuts[i+1] ?? to;
      const voices = new Set(hits.filter(t => Math.min(t.end, b / RATE) - Math.max(t.start, a / RATE) >= 0.1).map(t => t.speaker));
      const voice = voices.size === 1 ? [...voices][0] : undefined;
      if (voice !== undefined && !labels.has(voice)) labels.set(voice, 'Speaker ' + (labels.size + 1));
      return { from: a, to: b, speaker: voice === undefined ? null : labels.get(voice)! };
    });
  };
}
