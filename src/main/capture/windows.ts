// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// get-windows adapter (ESM, so loaded with a dynamic import). On macOS it only asks get-windows for what the app
// may read — titles need Screen Recording, browser URLs need Accessibility — so polling never pops a system dialog.
import { pathToFileURL } from 'node:url';
import { nativeRequire } from '../../core/util/native.ts';
import { accessibilityTrusted, screenRecordingTrusted } from './control.ts';
import { CaptureError, FIX, type WindowInfo, type WindowProbe } from './types.ts';

type GetWindows = typeof import('get-windows');

/** Bare dynamic import first; then by resolved path, for bundles that live away from node_modules. */
async function loadGetWindows(): Promise<GetWindows> {
  try {
    return await import('get-windows');
  } catch (err) {
    let file: string;
    try {
      file = nativeRequire.resolve('get-windows');
    } catch {
      throw err;
    }
    return (await import(pathToFileURL(file).href)) as GetWindows;
  }
}

export interface WindowProbeOptions {
  platform?: NodeJS.Platform;
  /** macOS: read browser URLs (needs Accessibility). Defaults to AXIsProcessTrusted(). */
  accessibility?: boolean;
  /** macOS: read window titles (needs Screen Recording). Defaults to CGPreflightScreenCaptureAccess(). */
  screenRecording?: boolean;
  load?: () => Promise<GetWindows>;
}

export function createWindowProbe(options: WindowProbeOptions = {}): WindowProbe {
  const platform = options.platform ?? process.platform;
  const mac = platform === 'darwin';
  let accessibility = options.accessibility ?? (mac ? accessibilityTrusted(platform) : true);
  let screenRecording = options.screenRecording ?? (mac ? screenRecordingTrusted(platform) : true);
  const load = options.load ?? loadGetWindows;
  let mod: Promise<GetWindows> | null = null;

  const query = async (): Promise<WindowInfo | null> => {
    mod ??= load();
    const gw = await mod;
    const r = await gw.activeWindow(mac ? { accessibilityPermission: accessibility, screenRecordingPermission: screenRecording } : undefined);
    if (!r) return null;
    return {
      app: r.owner?.name || null,
      title: r.title || null,
      url: ('url' in r && typeof r.url === 'string' && r.url) || null,
      pid: typeof r.owner?.processId === 'number' ? r.owner.processId : null,
    };
  };

  return {
    async active() {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await query();
        } catch (err) {
          const msg = err instanceof Error ? `${err.message} ${String((err as { stderr?: unknown }).stderr ?? '')}` : String(err);
          // get-windows exits with a message when a permission is missing: retry without asking for that part.
          if (mac && accessibility && /accessibility permission/i.test(msg)) {
            accessibility = false;
            continue;
          }
          if (mac && screenRecording && /screen recording permission/i.test(msg)) {
            screenRecording = false;
            continue;
          }
          if (mod && /Cannot find (module|package)|ERR_MODULE_NOT_FOUND/.test(msg)) mod = null;
          throw new CaptureError('window-probe', `The active window could not be read: ${msg.split('\n')[0]}`, mac ? FIX.screenRecording : null);
        }
      }
      return null;
    },
  };
}

/**
 * The app that owns a window, by its window number (macOS CGWindowID, as in a desktopCapturer id "window:<n>:0").
 * Titles aren't needed, so no permission is asked. null when the window is gone or not listed (e.g. minimised).
 */
export async function windowOwner(windowId: number, load: () => Promise<GetWindows> = loadGetWindows): Promise<{ pid: number; name: string } | null> {
  const gw = await load();
  const all = await gw.openWindows({ accessibilityPermission: false, screenRecordingPermission: false });
  const w = all.find((x) => x.id === windowId);
  return w && typeof w.owner?.processId === 'number' ? { pid: w.owner.processId, name: w.owner.name || 'the app' } : null;
}
