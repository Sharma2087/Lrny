// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The recording pill: a small always-on-top window with the controls of the recording in progress. This is what it
// shows and what it can ask for; the page (src/hud) and the main process (src/main/hud.ts) share it.
import type { LinkPage, RecordingState } from './api.ts';

export interface HudState {
  idle?: RecordingState['idle'];
  phase?: RecordingState['phase'];
  audioSignal?: RecordingState['audioSignal'];
  kind: 'window' | 'link';
  elapsedSec: number;
  markers: number;
  /** The page or app is muted on the speakers. Only a link has a live switch. */
  silent: boolean | null;
  /** Link recordings: where the page's video is. durationSec null = no known end (a live page). */
  media: { positionSec: number; durationSec: number | null; paused: boolean } | null;
  playerVisible: boolean | null;
  /** The newest warning of the recording, if any. */
  warning: string | null;
}

export const HUD_ACTIONS = ['stop', 'keep', 'marker', 'silent', 'listen', 'show-player', 'hide-player', 'open-app'] as const;
export type HudAction = (typeof HUD_ACTIONS)[number];

export const isHudAction = (x: unknown): x is HudAction => typeof x === 'string' && (HUD_ACTIONS as readonly string[]).includes(x);

/**
 * What the pill shows for a recording, or null when there is nothing to show. A whole-screen recording gets no pill:
 * it would be in the picture.
 */
export function hudStateFrom(s: RecordingState, page: LinkPage | null): HudState | null {
  if (!s.active || s.surface === null || s.surface === 'screen') return null;
  const link = s.kind === 'link';
  return {
    ...(s.idle ? { idle: s.idle } : {}),
    ...(s.phase ? {phase:s.phase, audioSignal:s.audioSignal} : {}),
    kind: link ? 'link' : 'window',
    elapsedSec: Math.max(0, Math.floor(s.elapsedSec)),
    markers: s.markers,
    silent: link ? (s.silent ?? true) : s.silent,
    media: link && s.media ? { positionSec: s.media.positionSec, durationSec: s.media.durationSec, paused: s.media.paused && !s.media.ended } : null,
    playerVisible: link ? (page?.visible ?? false) : null,
    warning: s.warnings.at(-1) ?? null,
  };
}

/** 75 → "1:15", 3723 → "1:02:03". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
