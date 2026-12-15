// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Pipeline stage 2, transcribe: an imported VTT/SRT always wins; otherwise on-device ASR per stereo channel when the
// speech model is installed; otherwise an empty transcript and a warning that says how to get the model.
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { expectsAudio } from '../media/inspect.ts';
import { probe } from '../media/ffmpeg.ts';
import { rec } from '../paths.ts';
import type { Session, Transcript, Settings } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { ensureDir } from '../util/fs.ts';
import { CUSTOM_SPEECH, type SpeechServer } from '../../shared/speech.ts';
import { loadCohere } from './cohere.ts';
import { localDiarizer } from './speakers.ts';
import { checkedSpeechServer, localApiEngine } from './local-api.ts';
import { COHERE_FULL, COHERE_NANO, SPEAKERS_MODEL, VAD_MODEL, DEFAULT_SPEECH_MODEL, modelStatus } from './models.ts';
import { loadSherpaEngine, planChannels, transcribeChannels, type AsrProgress, type AsrWarning, type SpeechEngine } from './sherpa.ts';
import { looksLikeSubtitles, parseSubtitles } from './subtitles.ts';

export { parseSubtitles, toSrt, toVtt, looksLikeSubtitles, parseTimestamp, type ParseSubtitleOptions } from './subtitles.ts';
export {
  DEFAULT_SPEECH_MODEL,
  SPEECH_MODELS,
  VAD_MODEL,
  findModel,
  listSpeechModels,
  modelDir,
  modelStatus,
  type ModelStatus,
  type SpeechModelDef,
  type SpeechModelListing,
} from './models.ts';
export { ChecksumError, downloadFile, ensureModel, type DownloadOptions, type DownloadProgress, type EnsureModelOptions, type ModelDownloadProgress } from './download.ts';
export { planChannels, speakerForChannel, type AsrChannel, type AsrProgress, type AsrWarning, type ChannelPlan, type SpeechEngine } from './sherpa.ts';

/** Bump when segmentation or speaker logic changes, so cached transcripts are rebuilt. */
export const ASR_VERSION = 3;

export const MODEL_MISSING_FIX = 'Download the speech model in Settings → Recording → Speech to text, or run `visuallearner models download`.';

export type SpeechOptions = Pick<Settings, 'localOnly' | 'speechServer' | 'speakerSeparation'>;

export interface TranscribeRecordingOptions {
  speech?: SpeechOptions;
  modelsDir: string;
  modelId?: string;
  signal?: AbortSignal;
  onProgress?: (p: AsrProgress) => void;
  onWarning?: (w: AsrWarning) => void;
  /** Read this media file instead of session.media.file (e.g. the seekable copy from prepare). */
  mediaFile?: string;
  numThreads?: number;
  /** Channels transcribed at the same time (default: all). */
  concurrency?: number;
  /** For tests: use this engine instead of loading sherpa-onnx. */
  engine?: SpeechEngine;
}

const none = (): Transcript => ({ source: 'none', model: null, segments: [] });

/** Everything the transcript depends on, for the stage cache key. */
export function transcribeCacheKey(dir: string, session: Session, opts: Pick<TranscribeRecordingOptions, 'modelsDir' | 'modelId' | 'mediaFile' | 'speech'>): unknown {
  const fileStamp = (p: string) => {
    try {
      const s = statSync(p);
      return `${s.size}:${Math.round(s.mtimeMs)}`;
    } catch {
      return null;
    }
  };
  const modelId = opts.modelId ?? DEFAULT_SPEECH_MODEL;
  let installed = false;
  try {
    installed = modelStatus(opts.modelsDir, modelId === CUSTOM_SPEECH ? VAD_MODEL : modelId).installed;
  } catch {
    installed = false;
  }
  const transcriptPath = session.transcript ? resolve(dir, session.transcript) : null;
  return {
    v: ASR_VERSION,
    transcript: transcriptPath ? fileStamp(transcriptPath) : null,
    media: fileStamp(opts.mediaFile ?? resolve(dir, session.media.file)),
    audioLayout: session.audioLayout,
    hasAudio: session.media.hasAudio,
    requested: expectsAudio(session),
    channels: [session.capture?.microphone, session.capture?.systemAudio],
    participants: session.participants.map((p) => [p.name, p.channel, p.role]),
    modelId,
    installed,
    server: modelId === CUSTOM_SPEECH ? [opts.speech?.localOnly, opts.speech?.speechServer] : null,
    speakers: opts.speech?.speakerSeparation ? [SPEAKERS_MODEL, opts.speech.speakerSeparation.count, modelStatus(opts.modelsDir, SPEAKERS_MODEL).installed] : null,
  };
}

/** Reads the imported transcript; null (with a warning) when it is missing or has nothing readable. */
async function importedTranscript(dir: string, session: Session, warn: (w: AsrWarning) => void): Promise<Transcript | null> {
  if (!session.transcript) return null;
  const path = resolve(dir, session.transcript);
  const name = basename(path);
  if (!existsSync(path)) {
    warn({ message: `The imported transcript ${name} is missing, so the audio is transcribed instead.`, fix: 'Put the .vtt/.srt file back in the recording folder, or import the video again with its transcript.' });
    return null;
  }
  const text = await readFile(path, 'utf8');
  const segments = parseSubtitles(text, name);
  if (segments.length) return { source: 'imported', model: null, segments };
  warn({
    message: looksLikeSubtitles(text) ? `The imported transcript ${name} has no spoken text, so the audio is transcribed instead.` : `${name} is not a WebVTT or SRT transcript, so the audio is transcribed instead.`,
    fix: 'Export the transcript again as .vtt or .srt (in Teams: Transcript → Download as .vtt) and import it with the video.',
  });
  return null;
}

/**
 * Stage 2. Creates the `.vl` work folder first: imported recordings reach this stage before anything else creates it.
 * Does not write the transcript; the caller caches the returned value.
 */
export async function transcribeRecording(dir: string, session: Session, opts: TranscribeRecordingOptions): Promise<Transcript> {
  const { signal } = opts;
  const warn = (w: AsrWarning) => opts.onWarning?.(w);
  const work = await ensureDir(rec.work(dir));
  throwIfAborted(signal);

  const imported = await importedTranscript(dir, session, warn);
  if (imported) return imported;

  const deliberatelySilent = session.capture !== null && !session.capture.microphone && !session.capture.systemAudio;
  if (!expectsAudio(session)) {
    if (!deliberatelySilent) warn({ message: 'This recording has no audio, so there is no transcript.', fix: 'Record with the microphone or system audio on, or import a .vtt/.srt transcript with the video.' });
    return none();
  }

  const media = opts.mediaFile ?? resolve(dir, session.media.file);
  if (!existsSync(media)) throw new Error('The saved media file is missing. Restore the recording or import the original.');
  const info = await probe(media, signal);
  if (!info.hasAudio) {
    warn({ message: 'The saved file has no readable audio track.', fix: 'Import captions if available. Permission alone cannot confirm that an app supplied sound.' });
    return none();
  }
  const modelId = opts.modelId ?? DEFAULT_SPEECH_MODEL;
  let server: SpeechServer | undefined;
  if (modelId === CUSTOM_SPEECH) server = checkedSpeechServer(opts.speech?.speechServer ?? null, opts.speech?.localOnly ?? true);
  if (!opts.engine) {
    let installed = false;
    try {
      installed = modelStatus(opts.modelsDir, modelId === CUSTOM_SPEECH ? VAD_MODEL : modelId).installed;
    } catch (err) {
      warn({ message: err instanceof Error ? err.message : String(err), fix: MODEL_MISSING_FIX });
      return none();
    }
    if (!installed) {
      warn({ message: 'The speech model is not installed, so this recording has no transcript (spoken steps and Q&A will be missing).', fix: MODEL_MISSING_FIX });
      return none();
    }
  }


  if (session.audioLayout === 'stereo-me-them' && info.audioChannels === 1) {
    warn({ message: 'The recording has one audio channel instead of two. Microphone and meeting audio are mixed.', fix: 'Record again with Lrny so the microphone and system audio land on separate channels.' });
  }
  const plans = planChannels(session.audioLayout, session.participants, info.audioChannels).filter(plan =>
    plan.channel === 'mixed' || (plan.channel === 'left' ? session.capture?.microphone !== false : session.capture?.systemAudio !== false));
  const grouping = opts.speech?.speakerSeparation;
  const separate = grouping && modelStatus(opts.modelsDir, SPEAKERS_MODEL).installed;
  if (grouping && !separate) warn({ message: 'The speaker model is missing. Transcription will keep the original audio channels.', fix: 'Download Separate speakers in Settings → Recording.' });
  const engine = opts.engine ?? (server ? localApiEngine(opts.modelsDir, server, rec.sent(dir), signal)
    : modelId === COHERE_NANO || modelId === COHERE_FULL ? loadCohere(opts.modelsDir, modelId, opts.numThreads)
    : await loadSherpaEngine(opts.modelsDir, modelId, { numThreads: opts.numThreads }));
  let silent = 0;
  try {
    const segments = await transcribeChannels(media, plans, engine, {
      workDir: work,
      durationSec: info.durationSec ?? session.media.durationSec,
      signal,
      onProgress: opts.onProgress,
      onWarning: (w) => {
        if (w.code === 'silent-channel') silent++;
        warn(w);
      },
      // Serialize local channels by default to bound peak decoder and speaker-model memory.
      concurrency: server ? 1 : opts.concurrency ?? 1,
      diarize: separate ? localDiarizer(opts.modelsDir, grouping.count) : undefined,
    });
    if (!segments.length && silent < plans.length) warn({ message: 'No speech was recognised in the audio.', fix: 'If people spoke, check the recording has sound; or import a .vtt/.srt transcript with the video.' });
    const model = server ? CUSTOM_SPEECH + ':' + server.model : modelId;
    return { source: 'asr', model: separate && segments.some(s => s.channel !== 'left' && /^Speaker [1-9]\d*$/.test(s.speaker ?? '')) ? model + '+speaker-turns' : model, segments };
  } finally { engine.close?.(); }
}
