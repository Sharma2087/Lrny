// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Importing a finished video (Teams/Zoom/Webex recording, Loom, any screen capture) with an optional transcript.
import { copyFile, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { parseSubtitles } from './asr/subtitles.ts';
import { createRecording, writeSession, type RecordingEntry } from './library.ts';
import { probe } from './media/ffmpeg.ts';
import type { Participant } from './schemas.ts';
import { ensureDir } from './util/fs.ts';
import { rec } from './paths.ts';

export interface ImportInput {
  video: string;
  transcript: string | null;
  title: string | null;
  notes: string | null;
  meetingConsent: boolean;
  /** File it under this project (slug). */
  project?: string | null;
}

const VIDEO_EXT = new Set(['.webm', '.mp4', '.mov', '.m4v', '.mkv', '.avi']);

export async function importVideo(library: string, input: ImportInput, signal?: AbortSignal): Promise<RecordingEntry> {
  // Enforce the same confirmation for desktop and CLI before reading or copying any media.
  if (input.meetingConsent !== true) throw new Error('Confirm that everyone agreed to be recorded and to this use before importing.');
  if (!existsSync(input.video)) throw new Error(`Video not found: ${input.video}. Check the path and try again.`);
  const ext = extname(input.video).toLowerCase();
  if (!VIDEO_EXT.has(ext)) throw new Error(`“${basename(input.video)}” is not a supported video. Use .mp4, .mov, .webm, .mkv or .m4v.`);
  if (input.transcript && !existsSync(input.transcript)) throw new Error(`Transcript not found: ${input.transcript}. Check the path, or import without a transcript.`);
  const info = await probe(input.video, signal);
  if (!info.hasVideo) throw new Error(`“${basename(input.video)}” has no video track. Import a screen recording.`);

  const title = input.title?.trim() || basename(input.video, ext).replace(/[_-]+/g, ' ').trim() || 'Imported recording';
  const entry = await createRecording(library, title, { source: 'import', status: 'recorded', meetingConsent: input.meetingConsent, project: input.project ?? null });
  await ensureDir(rec.work(entry.dir));
  const mediaFile = `recording${ext}`;
  await copyFile(input.video, join(entry.dir, mediaFile));

  let transcript: string | null = null;
  let participants: Participant[] = [];
  if (input.transcript) {
    const tExt = extname(input.transcript).toLowerCase() === '.srt' ? '.srt' : '.vtt';
    transcript = `transcript${tExt}`;
    await copyFile(input.transcript, join(entry.dir, transcript));
    participants = speakersOf(await readFile(input.transcript, 'utf8'), basename(input.transcript));
  }

  // The meeting happened when the video says (or, failing that, when the file was last written), not at import.
  const when = info.creationTime ?? (await stat(input.video)).mtime.toISOString();
  const session = {
    ...entry.session,
    recordedAt: when < entry.session.createdAt ? when : null,
    notes: input.notes?.trim() ?? '',
    media: {
      file: mediaFile,
      durationSec: info.durationSec,
      width: info.width,
      height: info.height,
      fps: info.fps,
      mediaStartedAt: null,
      hasAudio: info.hasAudio,
    },
    audioLayout: info.hasAudio ? ('mixed' as const) : ('none' as const),
    participants,
    transcript,
  };
  await writeSession(entry.dir, session);
  return { ...entry, session };
}

/** Speaker names from the transcript (Teams `<v Name>` tags, SRT `Name:` prefixes), in order of appearance. */
export function speakersOf(text: string, fileName: string): Participant[] {
  const names = new Set<string>();
  for (const s of parseSubtitles(text, fileName)) if (s.speaker) names.add(s.speaker);
  return [...names].map((name, i) => ({ id: `p${i + 1}`, name, channel: 'mixed' as const, role: 'unknown' as const }));
}
