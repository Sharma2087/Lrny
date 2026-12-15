// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 1 (prepare): probe the media and make it seekable. MediaRecorder WebM has no duration and no cues,
// so WebM/Matroska is remuxed (stream copy) into <workDir>/media.mkv, which gets both; other formats are used as-is.
import { existsSync, statSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { throwIfAborted } from '../util/abort.ts';
import { ensureDir } from '../util/fs.ts';
import { measureDuration, parseProbe, runFfmpeg } from './ffmpeg.ts';
import type { ProbeResult } from './ffmpeg.ts';

export interface PreparedMedia {
  /** The file every later stage reads: the remuxed copy, or the original. */
  path: string;
  probe: ProbeResult;
  durationSec: number;
  remuxed: boolean;
  warnings: string[];
}

export interface PrepareOptions {
  signal?: AbortSignal;
}

export const REMUX_NAME = 'media.mkv';

/** Container name from `ffmpeg -i` output, e.g. "matroska,webm" or "mov,mp4,m4a,3gp,3g2,mj2". */
export function parseContainer(stderr: string): string | null {
  return /Input #0, ([^ ]+?), from /.exec(stderr)?.[1] ?? null;
}

export function needsRemux(container: string | null, file: string): boolean {
  if (container) return /matroska|webm/.test(container);
  return /\.(webm|mkv)$/i.test(file);
}

async function probeFull(file: string, signal?: AbortSignal): Promise<{ probe: ProbeResult; container: string | null }> {
  const r = await runFfmpeg(['-i', file], { signal, check: false });
  if (/No such file or directory|Invalid data found|could not find codec parameters/i.test(r.stderr) && !/Stream #/.test(r.stderr)) {
    throw new Error(`Could not read the video ${file}. Check that the file exists and is a video ffmpeg can open (mp4, mov, webm, mkv).`);
  }
  return { probe: parseProbe(r.stderr), container: parseContainer(r.stderr) };
}

function isFreshCache(cache: string, source: string): boolean {
  if (!existsSync(cache)) return false;
  const c = statSync(cache);
  return c.size > 0 && c.mtimeMs >= statSync(source).mtimeMs;
}

export async function prepareMedia(videoPath: string, workDir: string, opts: PrepareOptions = {}): Promise<PreparedMedia> {
  const { signal } = opts;
  throwIfAborted(signal);
  if (!existsSync(videoPath)) throw new Error(`The video ${videoPath} is missing. Re-import the recording or restore the file.`);
  const warnings: string[] = [];
  const src = await probeFull(videoPath, signal);
  if (!src.probe.hasVideo) throw new Error(`${videoPath} has no video stream. Import a screen recording that contains video.`);

  let path = videoPath;
  let probe = src.probe;
  let remuxed = false;
  if (needsRemux(src.container, videoPath)) {
    await ensureDir(workDir);
    const out = join(workDir, REMUX_NAME);
    try {
      if (!isFreshCache(out, videoPath)) {
        const tmp = join(workDir, `media.${process.pid}.tmp.mkv`);
        try {
          await runFfmpeg(['-y', '-fflags', '+genpts', '-i', videoPath, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-f', 'matroska', tmp], { signal });
          await rename(tmp, out);
        } finally {
          if (existsSync(tmp)) await rm(tmp, { force: true });
        }
      }
      probe = (await probeFull(out, signal)).probe;
      if (!probe.hasVideo || (src.probe.hasAudio && !probe.hasAudio)) {
        probe = src.probe;
        throw new Error('The seekable copy lost a media track.');
      }
      path = out;
      remuxed = true;
    } catch (err) {
      if (signal?.aborted) throw err;
      warnings.push(`Could not remux ${videoPath} for seeking (${(err as Error).message.split('\n')[0]}); using the original, so frame extraction may be slow.`);
    }
  }

  let durationSec = probe.durationSec;
  if (durationSec == null || !(durationSec > 0)) durationSec = await measureDuration(path, signal);
  if (durationSec == null || !(durationSec > 0)) {
    throw new Error(`Could not determine the length of ${videoPath}. The file may be empty or damaged; try re-exporting it from the recording app.`);
  }
  probe = { ...probe, durationSec };
  return { path, probe, durationSec, remuxed, warnings };
}
