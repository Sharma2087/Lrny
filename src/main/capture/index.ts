// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Entry point for the Electron main process: wires the real uiohook / get-windows / AX-UIA adapters into an
// InputCapture. src/main/recording.ts's StartInput can be exactly startInputCapture.
import type { DisplayInfo, RawTimelineEvent } from '../../core/schemas.ts';
import { nativeRequire } from '../../core/util/native.ts';
import { createControlProbe, nullControlProbe } from './control.ts';
import { createUiohookInput } from './hook.ts';
import { InputCapture, type CaptureStats, type CaptureTiming, type OwnWindowQuery } from './input.ts';
import type { CaptureWarning, ControlProbe } from './types.ts';
import { createWindowProbe } from './windows.ts';

export { InputCapture } from './input.ts';
export { accessibilityTrusted, createControlProbe, screenRecordingTrusted } from './control.ts';
export type { CaptureWarning } from './types.ts';

export interface StartInputCaptureOptions {
  clicks: boolean;
  controls: boolean;
  fieldText: boolean;
  display: DisplayInfo | null;
  onEvent: (e: RawTimelineEvent) => void;
  /** Message plus how to fix it, as one sentence pair. */
  onWarning: (message: string) => void;
  onWarningDetail?: (w: CaptureWarning) => void;
  /** Our global shortcuts, never recorded. Default: Cmd/Ctrl+Shift+R and Cmd/Ctrl+Shift+M. */
  ignoreCombos?: readonly string[];
  ownPids?: readonly number[];
  isOwnWindow?: (q: OwnWindowQuery) => boolean;
  toPoint?: (x: number, y: number) => { x: number; y: number };
  timing?: Partial<CaptureTiming>;
}

export interface InputCaptureSession {
  stop(): Promise<void>;
  addMarker(label: string | null): void;
  readonly stats: Readonly<CaptureStats>;
}

export async function startInputCapture(opts: StartInputCaptureOptions): Promise<InputCaptureSession> {
  const platform = process.platform;
  const mod = platform === 'darwin' ? 'Cmd' : 'Ctrl';
  let controls: ControlProbe = nullControlProbe;
  if (opts.clicks && opts.controls) {
    try {
      controls = createControlProbe(platform);
    } catch (err) {
      opts.onWarning(`Clicked controls are not being recorded: ${(err as Error).message}`);
    }
  }
  const electron = loadElectron();
  const capture = new InputCapture(
    { hook: createUiohookInput({ platform }), windows: createWindowProbe({ platform }), controls },
    {
      clicks: opts.clicks,
      controls: opts.controls,
      fieldText: opts.fieldText,
      display: opts.display,
      platform,
      ownPids: opts.ownPids ?? [process.pid],
      isOwnWindow: opts.isOwnWindow ?? (electron ? ownWindowAt(electron) : undefined),
      ignoreCombos: opts.ignoreCombos ?? [`${mod}+Shift+R`, `${mod}+Shift+M`],
      toPoint: opts.toPoint ?? (platform === 'win32' && electron ? (x, y) => electron.screen.screenToDipPoint({ x, y }) : undefined),
      timing: opts.timing,
    },
    {
      onEvent: opts.onEvent,
      onWarning: (w) => {
        opts.onWarningDetail?.(w);
        opts.onWarning(w.fix ? `${w.message} ${w.fix}` : w.message);
      },
    },
  );
  capture.start();
  return {
    async stop() {
      await capture.stop();
      await controls.close?.().catch(() => {});
    },
    addMarker: (label) => capture.addMarker(label),
    get stats() {
      return capture.stats;
    },
  };
}

type Electron = typeof import('electron');

function loadElectron(): Electron | null {
  if (!process.versions.electron) return null;
  try {
    return nativeRequire('electron') as Electron;
  } catch {
    return null;
  }
}

/** A point counts as ours when our app is in front and the point is inside one of our visible windows. */
function ownWindowAt(electron: Electron): (q: OwnWindowQuery) => boolean {
  return (q) => {
    if (q.x === null || q.y === null) return false;
    const { BrowserWindow } = electron;
    if (!BrowserWindow.getFocusedWindow()) return false;
    const { x, y } = q;
    return BrowserWindow.getAllWindows().some((w) => {
      if (w.isDestroyed() || !w.isVisible() || w.isMinimized()) return false;
      const b = w.getBounds();
      return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height;
    });
  };
}
