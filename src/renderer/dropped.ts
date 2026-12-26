// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Files the person dropped on the window, on their way to the Import view. The browser hides a dropped file's path
// from pages; the preload hands it over (window.vl.pathForFile), for that one file only.

import { videoTypes, transcriptTypes } from '../shared/import-formats.ts';

export interface Dropped {
  video: string | null;
  transcript: string | null;
  file?: File;
}

const VIDEO = new RegExp('\\.(' + videoTypes.join('|') + ')$', 'i');
const TRANSCRIPT = new RegExp('\\.(' + transcriptTypes.join('|') + ')$', 'i');

/** The first video and the first transcript among dropped files; null when there is neither. */
export function classifyDropped(files: readonly { name: string; path: string }[]): Dropped | null {
  const video = files.find((f) => VIDEO.test(f.name))?.path ?? null;
  const transcript = files.find((f) => TRANSCRIPT.test(f.name))?.path ?? null;
  return video || transcript ? { video, transcript } : null;
}

let pending: Dropped | null = null;
const listeners = new Set<() => void>();

export function setDropped(d: Dropped): void {
  pending = d;
  for (const l of listeners) l();
}

/** What was dropped since the last call, once. */
export function takeDropped(): Dropped | null {
  const d = pending;
  pending = null;
  return d;
}

export function onDropped(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
