// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// After a recording: tell the person when a channel that should hold sound came out silent, while they can still
// fix the cause and record again.
import { SILENCE_DB, type ChannelLevel } from './ffmpeg.ts';

export type ChannelRole = 'microphone' | 'others' | 'page';

const MESSAGES: Record<ChannelRole, string> = {
  microphone: 'The microphone recorded only silence. Check the input device in System Settings → Sound (Windows: Settings → System → Sound), then record again.',
  others: 'No sound from the meeting was recorded: the system audio channel is silent. If others spoke, record again; on a Mac, check that Lrny may record system audio.',
  page: 'The page made no sound while it recorded. If it should have, show the player, check that the video isn’t muted, and record again.',
};

/** `expected` maps a 1-based channel number to what it should hold. */
export function silentChannelWarnings(levels: readonly ChannelLevel[], expected: readonly { channel: number; role: ChannelRole }[]): string[] {
  return expected
    .filter(({ channel }) => {
      const rms = levels.find((l) => l.channel === channel)?.rmsDb ?? null;
      return rms === null || rms <= SILENCE_DB;
    })
    .map(({ role }) => MESSAGES[role]);
}
