// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// App-wide state shared through context: the window.vl bridge, route, library snapshot, live recording and
// processing state, and toasts. Every failed call becomes a toast that says how to fix it.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { LibrarySnapshot, ProcessingState, RecordingState, VLApi } from '../shared/api.ts';
import type { SetupDrafts } from './setup-draft.ts';
import type { Route } from '../shared/routes.ts';

export interface Problem {
  message: string;
  fix: string;
}

export interface ToastInput {
  kind: 'success' | 'error' | 'info';
  message: string;
  fix?: string | null;
  action?: { label: string; run: () => void };
}

export interface Toast extends ToastInput {
  id: number;
}

export interface PlatformLabels {
  /** "⌘⇧R" on macOS, "Ctrl+Shift+R" elsewhere. */
  shortcut: (key: string) => string;
  reveal: string;
  keychain: string;
  fileManager: string;
  /** Where the app lives with no window open: "the menu bar" or "the tray". */
  menuBar: string;
}

export interface AppCtx {
  api: VLApi;
  route: Route;
  parent?: Route;
  drafts: SetupDrafts;
  navigate: (r: Route, opts?: { replace?: boolean }) => void;
  library: LibrarySnapshot | null;
  libraryProblem: Problem | null;
  reloadLibrary: () => Promise<void>;
  recording: RecordingState | null;
  processing: Record<string, ProcessingState>;
  /** Returns a dismissal for an error that may be resolved by another action. */
  notify: (t: ToastInput) => () => void;
  /** Runs an API call; on failure shows the error with a fix and resolves to undefined. */
  attempt: <T>(fn: () => Promise<T>, fix: string) => Promise<T | undefined>;
  labels: PlatformLabels;
}

export const AppContext = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp() outside <AppContext.Provider>');
  return ctx;
}

/**
 * Turns a thrown error into message + fix, keeping all of its text. Main's errors read "<message> — <fix>"
 * (or "<message>\nFix: <fix>"); without a fix part the caller's fallback is used. Electron's
 * "Error invoking remote method 'vl:x': Error: " prefix is removed.
 */
export function explainError(err: unknown, fallbackFix: string): Problem {
  let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Something went wrong.';
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(?:[A-Z][a-zA-Z]*Error|Error):\s*/, '').trim();
  const m = /(?:^|\n)\s*(?:Fix|How to fix):\s*([\s\S]+)$/i.exec(msg);
  if (m && m[1]) return { message: msg.slice(0, m.index).trim() || 'Something went wrong.', fix: sentence(m[1]) };
  const dash = msg.lastIndexOf(' — ');
  if (dash > 0 && dash < msg.length - 3) return { message: msg.slice(0, dash).trim(), fix: sentence(msg.slice(dash + 3)) };
  return { message: msg || 'Something went wrong.', fix: fallbackFix };
}

function sentence(s: string): string {
  const t = s.trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Frame URLs are keyed by "<recordingId>/<frameId>" and by plain frameId; zoom crops add "-zoom". */
export function frameUrl(frames: Record<string, string>, frameId: string, recordingId: string | null, zoom = false): string | null {
  const id = zoom ? `${frameId}-zoom` : frameId;
  return (recordingId ? frames[`${recordingId}/${id}`] : undefined) ?? frames[id] ?? null;
}

export function platformLabels(platform: VLApi['platform']): PlatformLabels {
  const mac = platform === 'darwin';
  return {
    shortcut: (key) => (mac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`),
    reveal: mac ? 'Reveal in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Show in folder',
    keychain: mac ? 'the macOS Keychain' : platform === 'win32' ? 'Windows’ encrypted credential store' : 'the system keyring',
    fileManager: mac ? 'Finder' : platform === 'win32' ? 'Explorer' : 'your file manager',
    menuBar: mac ? 'the menu bar' : 'the tray',
  };
}
