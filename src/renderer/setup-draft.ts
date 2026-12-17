// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useLayoutEffect, useState } from 'preact/hooks';
import type { CaptureOptions } from '../core/schemas.ts';
import type { CaptureSource, StartLinkRecordingOptions } from '../shared/api.ts';
import { useApp } from './state.tsx';

// Keep only the current task's choices in renderer memory. Permissions, consent,
// thumbnails, player state and file contents must be reacquired on return.
interface Fields {
  question: string;
  title: string;
  notes: string;
  project: string | null;
  video: string | null;
  transcript: string | null;
  titleTouched: boolean;
  source: Omit<CaptureSource, 'thumbnail'> | null;
  capture: Partial<CaptureOptions>;
  silentApp: boolean;
  stopWhenIdle: boolean;
  address: string | null;
  playback: Pick<StartLinkRecordingOptions, 'hear' | 'hidePlayer' | 'fromStart' | 'stopAtEnd'>;
}

export type FormKind = 'screen' | 'link' | 'import';
export type SetupDrafts = Record<FormKind | 'ask', Partial<Fields>>;

export function useSetupField<K extends keyof Fields>(form: keyof SetupDrafts, key: K, initial: Fields[K]) {
  const draft = useApp().drafts[form];
  const [value, set] = useState<Fields[K]>(() => draft[key] === undefined ? initial : draft[key] as Fields[K]);
  useLayoutEffect(() => { draft[key] = value; }, [draft, key, value]);
  return [value, set] as const;
}
