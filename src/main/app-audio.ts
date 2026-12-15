// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// One app's sound for a window recording (macOS 14.2+): a CoreAudio process tap on the recorded window's app, so the
// meeting app's voices are recorded while the person plays other audio or joins another call. The app stays audible
// (a live meeting must be heard) unless the person asks for it to be kept off the speakers, which the tap does only
// while it is being read. A missing tap must never widen the scope of capture.
import { createAppTap, systemAudioAccess, tapsSupported, type AppTapOptions, type TapMute } from './capture/audio-tap-mac.ts';
import { windowOwner } from './capture/windows.ts';

export type AppAudioPlan = { kind: 'app'; windowId: number } | { kind: 'system'; note: null } | { kind: 'blocked'; note: string };

export const SYSTEM_AUDIO_FIX = 'System Settings → Privacy & Security → Screen & System Audio Recording';

/** Whether a recording of desktopCapturer source `sourceId` with system audio can take only its app's sound. */
export function appAudioPlan(sourceId: string, env: { platform: NodeJS.Platform; tapsSupported: boolean; access: ReturnType<typeof systemAudioAccess> }): AppAudioPlan {
  const m = /^window:(\d+):/.exec(sourceId);
  if (/^screen:\d+:/.test(sourceId)) return { kind: 'system', note: null };
  if (env.platform !== 'darwin' || !m || !env.tapsSupported) {
    return { kind: 'blocked', note: 'App audio needs macOS 14.2 or later. Use Link for a video, or record without app audio.' };
  }
  if (env.access === 'denied') {
    return { kind: 'blocked', note: `Allow Lrny under ${SYSTEM_AUDIO_FIX} to record this app’s audio.` };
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

/** The user can explicitly request the whole output. No tap failure can select it. */
export function validateAudioScope(options: { sourceId: string; microphone: boolean; clicks?: boolean; systemAudio: boolean; silentApp?: boolean; wholeComputerAudio?: boolean }): void {
  if (options.silentApp && (!options.systemAudio || options.microphone || options.clicks || options.wholeComputerAudio || !options.sourceId.startsWith('window:')))
    throw new Error('Record silently needs one window with app audio. Turn off the microphone and click tracking.');
  if (options.systemAudio && !options.wholeComputerAudio && !options.sourceId.startsWith('window:'))
    throw new Error('Select a window for app audio or explicitly choose all computer audio.');
}

export async function appAudioFor(sourceId: string, opts: { silent?: boolean } = {}): Promise<AppAudio> {
  const plan = appAudioPlan(sourceId, { platform: process.platform, tapsSupported: tapsSupported(), access: process.platform === 'darwin' ? systemAudioAccess() : null });
  if (plan.kind !== 'app') throw new Error(plan.note ?? 'Choose a window for app audio.');
  try {
    return await openAppAudio(plan.windowId, undefined, opts.silent ? 'speakers' : 'none');
  } catch {
    throw new Error(`Couldn’t isolate this app’s audio. Check ${SYSTEM_AUDIO_FIX}, then reselect the window or use Link. No other audio was substituted.`);
  }

}
