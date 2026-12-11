// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Picks the clicked-control probe for this OS, and answers the macOS permission questions for the checklist.
// The permission checks never prompt: macOS shows its own dialog only when the app asks with a prompt option.
import { nativeRequire } from '../../core/util/native.ts';
import { createAxControlProbe, type AxProbeOptions } from './ax-mac.ts';
import type { ControlProbe } from './types.ts';
import { createUiaControlProbe } from './uia-win.ts';

export const nullControlProbe: ControlProbe = {
  hitTest: async () => null,
};

export function createControlProbe(platform: NodeJS.Platform = process.platform, options: AxProbeOptions = {}): ControlProbe {
  if (platform !== process.platform) return nullControlProbe;
  if (platform === 'darwin') return createAxControlProbe(options);
  if (platform === 'win32') return createUiaControlProbe(options);
  return nullControlProbe;
}

interface MacPermissionApi {
  axTrusted: () => boolean;
  screenPreflight: () => boolean;
}
let macApi: MacPermissionApi | null | undefined;

function mac(): MacPermissionApi | null {
  if (macApi !== undefined) return macApi;
  try {
    const koffi = nativeRequire('koffi') as typeof import('koffi');
    const ax = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
    const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    macApi = {
      axTrusted: ax.func('bool AXIsProcessTrusted()') as () => boolean,
      screenPreflight: cg.func('bool CGPreflightScreenCaptureAccess()') as () => boolean,
    };
  } catch {
    macApi = null;
  }
  return macApi;
}

/** macOS: AXIsProcessTrusted() (needed for the input hook and clicked controls). Elsewhere always true. */
export function accessibilityTrusted(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin') return true;
  if (process.platform !== 'darwin') return false;
  try {
    return mac()?.axTrusted() ?? false;
  } catch {
    return false;
  }
}

/** macOS: CGPreflightScreenCaptureAccess() (window titles and the recording itself). Elsewhere always true. */
export function screenRecordingTrusted(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'darwin') return true;
  if (process.platform !== 'darwin') return false;
  try {
    return mac()?.screenPreflight() ?? false;
  } catch {
    return false;
  }
}
