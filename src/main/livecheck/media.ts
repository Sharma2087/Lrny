// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Measures what a live recording's video actually shows.
import { nativeImage } from 'electron';
import { runFfmpeg } from '../../core/media/ffmpeg.ts';

export interface FrameStats {
  file: string;
  width: number;
  height: number;
  /** 0–255. */
  meanLuma: number;
  /** Share of pixels that are the cover window's magenta. */
  magenta: number;
}

/** Saves the frame at `atSec` as a PNG and summarises it. */
export async function sampleFrame(video: string, atSec: number, file: string): Promise<FrameStats> {
  await runFfmpeg(['-y', '-i', video, '-ss', atSec.toFixed(2), '-frames:v', '1', file]);
  const image = nativeImage.createFromPath(file);
  const { width, height } = image.getSize();
  const bgra = image.toBitmap();
  let luma = 0;
  let magenta = 0;
  const pixels = Math.floor(bgra.length / 4);
  for (let i = 0; i < bgra.length; i += 4) {
    const [b, g, r] = [bgra[i] as number, bgra[i + 1] as number, bgra[i + 2] as number];
    luma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (r > 200 && g < 60 && b > 200) magenta++;
  }
  return { file, width, height, meanLuma: pixels ? Math.round(luma / pixels) : 0, magenta: pixels ? magenta / pixels : 0 };
}
