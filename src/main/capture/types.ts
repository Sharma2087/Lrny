// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small interfaces in front of the native capture code (uiohook, get-windows, AX/UIA), so tests can use fakes.
import type { Control } from '../../core/schemas.ts';

export interface Clock {
  /** Epoch milliseconds. */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

// ---------------------------------------------------------------------------
// Input hook (uiohook-napi)
// ---------------------------------------------------------------------------

export type MouseButton = 'left' | 'right' | 'middle';

export interface MouseInput {
  /** null for extra buttons (back/forward), which are not recorded. */
  button: MouseButton | null;
  /** Raw hook coordinates (macOS: global points; Windows: physical pixels). */
  x: number;
  y: number;
  /** Click count reported by the OS hook (2 for the second press of a double-click). */
  clicks: number;
}

export interface KeyInput {
  keycode: number;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export interface WheelInput {
  x: number;
  y: number;
  /** Wheel units as reported by the OS hook; positive = right / down. */
  dx: number;
  dy: number;
}

export interface InputHandlers {
  mouseDown(e: MouseInput): void;
  mouseUp(e: MouseInput): void;
  keyDown(e: KeyInput): void;
  wheel(e: WheelInput): void;
}

export interface InputHook {
  /** Throws (ideally a CaptureError) when the hook cannot start, e.g. without the Accessibility permission. */
  start(handlers: InputHandlers): void;
  stop(): void;
}

// ---------------------------------------------------------------------------
// Active window (get-windows) and clicked control (AX / UIA)
// ---------------------------------------------------------------------------

export interface WindowInfo {
  app: string | null;
  title: string | null;
  url: string | null;
  pid: number | null;
}

export interface WindowProbe {
  active(): Promise<WindowInfo | null>;
}

export interface HitTestOptions {
  fieldText: boolean;
}

export interface ControlProbe {
  /** The control under a raw hook point; null when nothing useful is there or the time budget ran out. */
  hitTest(x: number, y: number, options: HitTestOptions): Promise<Control | null>;
  /** Hint that an app came to the front (macOS: turn on AXManualAccessibility for Chromium/Electron apps early). */
  prepare?(pid: number): void;
  close?(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Warnings: a capture failure becomes a warning, never a broken recording.
// ---------------------------------------------------------------------------

export interface CaptureWarning {
  code: string;
  message: string;
  fix: string | null;
}

export class CaptureError extends Error {
  code: string;
  fix: string | null;
  constructor(code: string, message: string, fix: string | null = null) {
    super(message);
    this.name = 'CaptureError';
    this.code = code;
    this.fix = fix;
  }
}

export function toWarning(err: unknown, code: string, prefix: string, fix: string | null = null): CaptureWarning {
  if (err instanceof CaptureError) return { code: err.code, message: err.message, fix: err.fix ?? fix };
  const msg = err instanceof Error ? err.message : String(err);
  return { code, message: `${prefix}: ${msg.split('\n')[0]}`, fix };
}

export const FIX = {
  accessibility:
    'Open System Settings → Privacy & Security → Accessibility, turn on Lrny (Electron for development builds), then quit and reopen the app.',
  screenRecording:
    'Open System Settings → Privacy & Security → Screen Recording, turn on Lrny (Electron for development builds), then quit and reopen the app.',
  reinstall: 'Reinstall Lrny; if it keeps happening, turn off "Record clicked controls" in Settings → Recording.',
} as const;
