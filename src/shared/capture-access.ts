// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { CaptureOptions } from '../core/schemas.ts';
import type { PermissionState } from './api.ts';

export type CapturePermission = 'microphone' | 'accessibility';

/** On macOS even asking for thumbnails can register a screen recording permission request. */
export function canListSources(platform: string, permissions: PermissionState): boolean {
  return platform !== 'darwin' || permissions.screen === 'granted';
}

/** Additional access checks run only after a person starts a capture with the feature enabled. */
export function requiredCaptureAccess(platform: string, options: Pick<CaptureOptions, 'microphone' | 'clicks'>, permissions: PermissionState, appInput = false): CapturePermission | null {
  const mic = permissions.microphone;
  const missingMic = platform === 'darwin' ? mic !== 'granted' : mic === 'denied' || mic === 'restricted';
  // CoreAudio's aggregate is an input device. macOS gates it even without physical microphone capture.
  if ((options.microphone || (platform === 'darwin' && appInput)) && missingMic) return 'microphone';
  if (platform === 'darwin' && options.clicks && permissions.accessibility !== 'granted') return 'accessibility';
  return null;
}
