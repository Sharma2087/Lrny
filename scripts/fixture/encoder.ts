// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Synthetic recordings only. The test encoder provides libx264, libvpx, libopus and
// drawtext. All playback, scanning, remuxing and transcription use the app's FFmpeg.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nativeRequire } from '../../src/core/util/native.ts';
import { withoutStoredKeys } from '../../src/core/util/env.ts';

export function fixtureEncoder(): string {
  const path = nativeRequire('ffmpeg-static') as string | null;
  if (!path) throw new Error('The test fixture encoder is missing. Run npm ci.');
  return path;
}

export function encodeFixture(args: string[]) {
  return promisify(execFile)(fixtureEncoder(), ['-hide_banner', '-nostdin', ...args], {
    env: withoutStoredKeys(process.env), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024,
  });
}
