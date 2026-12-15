// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Settings shared by the app and the CLI (one JSON file in the per-user data folder).
import { Settings, type EngineConfig, type Settings as SettingsT } from './schemas.ts';
import { defaultLibrary, settingsFile } from './paths.ts';
import { readJsonIfExists, writeJson } from './util/fs.ts';
import { DEFAULT_SPEECH_MODEL } from './asr/models.ts';
import { engineDestination } from './llm/destination.ts';
import { EngineError } from './llm/types.ts';

import { speechEndpoint } from '../shared/speech.ts';
import { engine } from '../shared/engine-config.ts';

export { DEFAULT_SPEECH_MODEL, engine };

export function defaultSettings(): SettingsT {
  return {
    schema: 'visuallearner/settings@1',
    library: null,
    engines: { perception: engine('codex'), reasoning: engine('codex') },
    localOnly: false,
    maxFrames: 160,
    autoInstall: [],
    capture: { microphone: true, systemAudio: true, clicks: false, controls: true, fieldText: false },
    speakerSeparation: null,
    speechServer: null,
    speechModel: DEFAULT_SPEECH_MODEL,
    recordingPill: true,
    ownerName: null,
  };
}

export async function loadSettings(env: NodeJS.ProcessEnv = process.env): Promise<SettingsT> {
  const raw = await readJsonIfExists<Record<string, unknown>>(settingsFile(env));
  const base = defaultSettings();
  if (!raw) return base;
  const merged = {
    ...base,
    ...raw,
    engines: { ...base.engines, ...((raw.engines as object) ?? {}) },
    capture: { ...base.capture, ...((raw.capture as object) ?? {}) },
  };
  const parsed = Settings.safeParse(merged);
  return parsed.success ? parsed.data : { ...base, localOnly: raw.localOnly === true };
}

export async function saveSettings(settings: SettingsT, env: NodeJS.ProcessEnv = process.env): Promise<SettingsT> {
  const s = Settings.parse(settings);
  if (s.speechServer) s.speechServer = speechEndpoint(s.speechServer);
  await writeJson(settingsFile(env), s);
  return s;
}

export function libraryFrom(settings: SettingsT, env: NodeJS.ProcessEnv = process.env): string {
  return env.VL_LIBRARY || settings.library || defaultLibrary(env);
}

/** True when the engine keeps everything on this computer. */
export function isLocalConfig(cfg: EngineConfig): boolean {
  return engineDestination(cfg).local;
}

export { statusCheckSkipped } from './llm/destination.ts';

/** With “Keep everything on this computer” on, refuses any engine that isn't local — before anything is sent. */
export function assertLocalOnly(settings: Pick<SettingsT, 'localOnly'>, engines: readonly EngineConfig[]): void {
  if (!settings.localOnly || engines.every(isLocalConfig)) return;
  throw new EngineError('“Keep everything on this computer” is on, so only local engines can be used.', 'Choose a local model (Ollama, LM Studio or vLLM on localhost), or turn the setting off in Settings → Privacy & data.');
}
