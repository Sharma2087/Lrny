// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// macOS privacy permissions for capture. Screen recording can't be requested programmatically: listing capture
// sources registers the app, then we open the Settings pane and say that a relaunch is needed. Windows has no prompts.
import { desktopCapturer, shell, systemPreferences } from 'electron';
import { accessibilityTrusted } from './capture/control.ts';
import type { PermissionState, PermissionValue } from '../shared/api.ts';

let relaunchNeeded = false;

const PANES = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
};

function media(kind: 'screen' | 'microphone'): PermissionValue {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'granted';
  try {
    return systemPreferences.getMediaAccessStatus(kind) as PermissionValue;
  } catch {
    return 'unknown';
  }
}

export function getPermissions(): PermissionState {
  return {
    screen: media('screen'),
    microphone: media('microphone'),
    accessibility: process.platform === 'darwin' ? (accessibilityTrusted() ? 'granted' : 'denied') : 'granted',
    relaunchNeeded,
  };
}

export async function fixPermission(kind: 'screen' | 'microphone' | 'accessibility'): Promise<PermissionState> {
  if (process.platform !== 'darwin') return getPermissions();
  if (kind === 'microphone') {
    const granted = await systemPreferences.askForMediaAccess('microphone').catch(() => false);
    if (!granted) await shell.openExternal(PANES.microphone);
  } else if (kind === 'screen') {
    // Listing sources registers Lrny in the Screen Recording list.
    await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
    await shell.openExternal(PANES.screen);
    relaunchNeeded = true;
  } else {
    // Prompts once and adds the app to the Accessibility list.
    systemPreferences.isTrustedAccessibilityClient(true);
    await shell.openExternal(PANES.accessibility);
    relaunchNeeded = true;
  }
  return getPermissions();
}
