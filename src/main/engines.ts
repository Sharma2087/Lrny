// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Engine status, test calls and sign-in for Settings → Engines. Sign in opens the engine's own login in a terminal;
// Lrny never touches tokens.
import { shell } from 'electron';
import { spawn } from 'node:child_process';
import { chmod, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProvider, providerLabel, testEngine as runTest } from '../core/llm/index.ts';
import type { EngineConfig, ProviderId, Settings } from '../core/schemas.ts';
import { assertLocalOnly, isLocalConfig, statusCheckSkipped } from '../core/settings.ts';
import type { EngineStatus, EngineTestResult } from '../shared/api.ts';
import { apiOrigin, connectionKey, isKeyProvider, providerConnections } from '../shared/engine-config.ts';
import { dedicatedKeyEnv } from '../core/util/env.ts';
import { hasApiKey, keyEnv } from './keychain.ts';

const PROVIDERS: ProviderId[] = ['claude-code', 'codex', 'anthropic', 'openai', 'handoff'];

export async function engineStatuses(settings: Settings): Promise<EngineStatus[]> {
  const configs = PROVIDERS.flatMap(id => providerConnections(id, settings.engines));
  return Promise.all(
    configs.map(async (cfg): Promise<EngineStatus> => {
      const id = cfg.provider;
      const origin = isKeyProvider(id) ? apiOrigin(id, cfg.baseUrl) : null;
      const hasKey = isKeyProvider(id) && origin ? await hasApiKey(id, origin) : null;
      const identity = { connection: connectionKey(cfg), keyOrigin: origin, keyEnvOverride: isKeyProvider(id) ? dedicatedKeyEnv(cfg.apiKeyEnv) : null };
      const unchecked = statusCheckSkipped(id, cfg, settings, hasKey);
      if (unchecked) return { ...identity, provider: id, label: providerLabel(id), ok: false, unchecked: true, ...unchecked, version: null, models: [], local: false, hasKey, canSignIn: false };
      try {
        const env = { ...process.env, ...await keyEnv([cfg]) };
        const st = await createProvider(cfg, { env }).status();
        return { ...identity, provider: id, label: providerLabel(id), ok: st.ok, message: st.message, fix: st.fix, version: st.version, models: st.models, local: isLocalConfig(cfg), hasKey, canSignIn: Boolean(st.loginCommand) };
      } catch (e) {
        return { ...identity, provider: id, label: providerLabel(id), ok: false, message: (e as Error).message, fix: (e as { fix?: string }).fix ?? null, version: null, models: [], local: isLocalConfig(cfg), hasKey, canSignIn: false };
      }
    }),
  );
}

export async function testEngine(settings: Settings, role: 'perception' | 'reasoning'): Promise<EngineTestResult> {
  assertLocalOnly(settings, [settings.engines[role]]);
  const cfg = settings.engines[role];
  const env = { ...process.env, ...await keyEnv([cfg]) };
  return runTest(createProvider(cfg, { env }));
}

export async function signIn(id: ProviderId, settings: Settings): Promise<{ command: string; opened: boolean }> {
  if (id !== 'codex') return { command: '', opened: false };
  const st = await createProvider(providerConnections(id, settings.engines)[0]!).status();
  const command = st.loginCommand;
  if (!command) return { command: '', opened: false };
  if (process.platform === 'darwin') {
    const file = join(tmpdir(), `visuallearner-${id}-login.command`);
    await writeFile(file, `#!/bin/sh\necho "Signing in to ${providerLabel(id)} — follow the prompts, then return to Lrny."\n${command}\n`);
    await chmod(file, 0o755);
    const err = await shell.openPath(file);
    return { command, opened: !err };
  }
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', 'cmd', '/k', command], { detached: true, stdio: 'ignore' }).unref();
    return { command, opened: true };
  }
  return { command, opened: false };
}
