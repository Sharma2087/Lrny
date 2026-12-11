// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// One app's sound for a window recording (macOS 14.2+): a CoreAudio process tap on the recorded window's app, so the
// meeting app's voices are recorded while the person plays other audio or joins another call. The app stays audible
// (a live meeting must be heard) unless the person asks for it to be kept off the speakers, which the tap does only
// while it is being read. Anything that stops the tap falls back to system audio, with a note.
import { createAppTap, systemAudioAccess, tapsSupported, type AppTapOptions, type TapMute } from './capture/audio-tap-mac.ts';
import { windowOwner } from './capture/windows.ts';

export type AppAudioPlan = { kind: 'app'; windowId: number } | { kind: 'system'; note: string | null };

export const SYSTEM_AUDIO_FIX = 'System Settings → Privacy & Security → Screen & System Audio Recording';

/** Whether a recording of desktopCapturer source `sourceId` with system audio can take only its app's sound. */
export function appAudioPlan(sourceId: string, env: { platform: NodeJS.Platform; tapsSupported: boolean; access: ReturnType<typeof systemAudioAccess> }): AppAudioPlan {
  const m = /^window:(\d+):/.exec(sourceId);
  // A screen records everything it shows and hears; older macOS and Windows record system audio as before.
  if (env.platform !== 'darwin' || !m || !env.tapsSupported) return { kind: 'system', note: null };
  if (env.access === 'denied') {
    return { kind: 'system', note: `To record only this window’s app, allow Lrny to record system audio (${SYSTEM_AUDIO_FIX}). All system audio is recorded instead.` };
  }
  // 'not-determined': macOS asks when the tap first records.
  return { kind: 'app', windowId: Number(m[1]) };
}

export interface AppAudio {
  /** The recorder opens the input whose label starts with this. */
  label: string;
  app: string;
  close(): void;
}

export interface AppAudioDeps {
  owner: typeof windowOwner;
  createTap: (o: AppTapOptions) => ReturnType<typeof createAppTap>;
}

export async function openAppAudio(windowId: number, deps: AppAudioDeps = { owner: windowOwner, createTap: createAppTap }, mute: TapMute = 'none'): Promise<AppAudio> {
  const owner = await deps.owner(windowId);
  if (!owner) throw new Error('its window is not listed — it may be minimised');
  const tap = await deps.createTap({ pids: [owner.pid], mute, label: owner.name });
  return { label: tap.deviceName, app: owner.name, close: () => tap.close() };
}

export const NOT_SILENT_NOTE = 'This app could not be kept off your speakers: that needs macOS 14.2 or later, a window (not a whole screen) and permission to record system audio. It plays as usual.';

/**
 * For a window recording with system audio: a tap on its app, or null plus why (a note for the recording).
 * `silent`: also keep that app off the speakers while it records.
 */
export async function appAudioFor(sourceId: string, opts: { silent?: boolean } = {}): Promise<{ audio: AppAudio | null; note: string | null }> {
  const plan = appAudioPlan(sourceId, { platform: process.platform, tapsSupported: tapsSupported(), access: process.platform === 'darwin' ? systemAudioAccess() : null });
  const both = (a: string | null, b: string | null) => [a, b].filter(Boolean).join(' ') || null;
  if (plan.kind === 'system') return { audio: null, note: both(plan.note, opts.silent ? NOT_SILENT_NOTE : null) };
  try {
    return { audio: await openAppAudio(plan.windowId, undefined, opts.silent ? 'speakers' : 'none'), note: null };
  } catch (err) {
    return {
      audio: null,
      note: both(`Only this window’s app could not be recorded on its own (${(err as Error).message}), so all system audio is recorded — other apps’ sound may get in.`, opts.silent ? NOT_SILENT_NOTE : null),
    };
  }
}
