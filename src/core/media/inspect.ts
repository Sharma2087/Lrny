// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Session } from '../schemas.ts';
import { channelLevels, probe, runFfmpeg, SILENCE_DB, type ChannelLevel } from './ffmpeg.ts';

export type AudioCheck = NonNullable<Session['audioCheck']>;

export function expectsAudio(s: Session): boolean {
  return s.audioLayout !== 'none' && (!s.capture || s.capture.microphone || s.capture.systemAudio);
}

export function audioCheck(s: Session, levels: ChannelLevel[]): AudioCheck {
  if (!expectsAudio(s)) return 'off';
  const relevant = levels.filter(l => s.audioLayout !== 'stereo-me-them' || levels.length === 1 ||
    (l.channel === 1 ? s.capture?.microphone !== false : s.capture?.systemAudio !== false));
  if (!relevant.length) return 'unverified';
  return relevant.some(l => (l.peakDb ?? -Infinity) > SILENCE_DB) ? 'signal' : 'quiet';
}

/** Bounded local check. Never infer silence for the whole recording from a quiet opening. */
export async function inspectSavedMedia(file: string, session: Session) {
  const signal = AbortSignal.timeout(15_000);
  const info = await probe(file, signal);
  if (!info.hasVideo) throw new Error('No readable video stream.');
  // Decode one small frame. A partial WebM header can list streams even without any playable data.
  const frame = await runFfmpeg(['-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=2:2',
    '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { signal, check: false });
  if (!frame.stdout.length) throw new Error('No readable video frame.');
  const requested = expectsAudio(session);
  const levels = requested && info.hasAudio
    ? await channelLevels(file, { signal, limitSec: 30 }).catch(() => []) : [];
  const check: AudioCheck = !requested ? 'off' : !info.hasAudio ? 'missing' : audioCheck(session, levels);
  const channel = (id: number) => {
    const level = levels.find(l => l.channel === id);
    return level ? (level.peakDb ?? -Infinity) > SILENCE_DB : undefined;
  };
  const split = session.audioLayout === 'stereo-me-them' && info.audioChannels === 2;
  return {
    hasAudio: requested && info.hasAudio, check, durationSec: info.durationSec, channels: info.audioChannels ?? undefined,
    sourceSignal: split && session.capture?.systemAudio ? channel(2) : undefined,
    micSignal: split && session.capture?.microphone ? channel(1) : undefined,
  };
}

/** Check a legacy live recording locally. Never start processing or rewrite reviewed work on open. */
export async function legacyAudio(file: string, session: Session): Promise<AudioCheck | undefined> {
  if (session.media.file !== 'recording.webm' || session.source === 'import' || session.status === 'recording' ||
      session.status === 'processing' || session.transcript || session.audioCheck || session.media.hasAudio || !expectsAudio(session)) return;
  return (await inspectSavedMedia(file, session).catch(() => null))?.check ?? 'unverified';
}
