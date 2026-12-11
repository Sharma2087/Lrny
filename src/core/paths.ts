// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Where things live. The library is plain folders the person can open; app data (settings, speech models) is per-user.
import { homedir } from 'node:os';
import { join } from 'node:path';

export function defaultLibrary(env: NodeJS.ProcessEnv = process.env): string {
  return env.VL_LIBRARY || join(homedir(), 'Documents', 'VisualLearner');
}

/** Stable profile shared by Lrny, its CLI and earlier installations. */
export function dataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.VL_DATA) return env.VL_DATA;
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'VisualLearner');
  if (platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'VisualLearner');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'VisualLearner');
}

export function settingsFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(dataDir(env), 'settings.json');
}

export function modelsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(dataDir(env), 'models');
}

export const lib = {
  recordings: (library: string) => join(library, 'recordings'),
  recording: (library: string, id: string) => join(library, 'recordings', id),
  workflows: (library: string) => join(library, 'workflows'),
  workflow: (library: string, slug: string) => join(library, 'workflows', slug),
  projects: (library: string) => join(library, 'projects'),
  project: (library: string, slug: string) => join(library, 'projects', slug),
  index: (library: string) => join(library, 'INDEX.md'),
  libraryJson: (library: string) => join(library, 'library.json'),
  routerSkill: (library: string) => join(library, 'skills', 'using-recorded-workflows'),
};

/** Files inside one recording folder. */
export const rec = {
  session: (dir: string) => join(dir, 'session.json'),
  video: (dir: string) => join(dir, 'recording.webm'),
  timeline: (dir: string) => join(dir, 'timeline.jsonl'),
  notes: (dir: string) => join(dir, 'notes.json'),
  notesMd: (dir: string) => join(dir, 'notes.md'),
  /** Every model request sent for this recording: when, for what, to whom, how many screenshots and characters. */
  sent: (dir: string) => join(dir, 'sent.jsonl'),
  rawTimeline: (dir: string) => join(dir, 'timeline.raw.jsonl'),
  work: (dir: string) => join(dir, '.vl'),
  workFile: (dir: string, name: string) => join(dir, '.vl', name),
};

/** Agent skill folders. Codex honours CODEX_HOME. */
export function skillRoots(env: NodeJS.ProcessEnv = process.env): Record<'claude' | 'codex' | 'agents', string> {
  const home = env.HOME || env.USERPROFILE || homedir();
  return {
    claude: join(home, '.claude', 'skills'),
    codex: join(env.CODEX_HOME || join(home, '.codex'), 'skills'),
    agents: join(home, '.agents', 'skills'),
  };
}
