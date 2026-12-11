// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

export interface PrompterScript {
  text: string;
  mode: 'sections' | 'paced';
  wpm: number;
  meetingShortcut: boolean;
}

export const SCRIPT_LIMIT = 60_000;
export const INITIAL_SCRIPT: PrompterScript = { text: '', mode: 'sections', wpm: 140, meetingShortcut: false };
export const MIN_WPM = 60;
export const MAX_WPM = 300;

export function scriptSections(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split(/\n[^\S\n]*\n/).map(s => s.trim()).filter(Boolean);
}

export function validScript(value: unknown): value is PrompterScript {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<PrompterScript>;
  return typeof s.text === 'string' && s.text.length <= SCRIPT_LIMIT && !!s.text.trim() &&
    (s.mode === 'sections' || s.mode === 'paced') && typeof s.meetingShortcut === 'boolean' &&
    typeof s.wpm === 'number' && Number.isInteger(s.wpm) && s.wpm >= MIN_WPM && s.wpm <= MAX_WPM;
}

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
export function sectionDurationMs(text: string, wpm: number): number {
  let count = 0;
  for (const part of words.segment(text)) if (part.isWordLike) count++;
  return Math.max(1, count) * 60_000 / wpm;
}
