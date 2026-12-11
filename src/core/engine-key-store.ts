// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { EngineConfig } from './schemas.ts';
import { apiOrigin, isKeyProvider, type KeyProvider } from '../shared/engine-config.ts';
import { savedKeySlot, storedKeyName } from './engine-credentials.ts';
import { dedicatedKeyEnv } from './util/env.ts';
import { writeJson } from './util/fs.ts';
import { withWriteLock } from './util/write-lock.ts';

async function entries(file: string): Promise<Record<string, string>> {
  try {
    const data: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!data || Array.isArray(data) || typeof data !== 'object' || Object.values(data).some(value => typeof value !== 'string')) throw new Error('Invalid key store.');
    return data as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('The saved API keys could not be read. Check access to the app’s data folder.');
  }
}

export async function writeKey(file: string, provider: KeyProvider, origin: string, encrypted: string | null): Promise<void> {
  if (!isKeyProvider(provider) || apiOrigin(provider, origin) !== origin) throw new Error('Choose a valid API endpoint before saving a key.');
  const slot = savedKeySlot(provider, origin);
  await mkdir(dirname(file), {recursive: true});
  await withWriteLock(dirname(file), 'api-keys', async () => {
    const all = await entries(file);
    if (encrypted === null) delete all[slot];
    else all[slot] = encrypted;
    await writeJson(file, all);
  });
}

export async function storedFor(file: string, provider: KeyProvider, origin: string): Promise<boolean> {
  return Boolean((await entries(file))[savedKeySlot(provider, origin)]);
}

/** Only decrypt keys for the providers and exact origins this operation will actually use. */
export async function keysFor(file: string, configs: readonly EngineConfig[], decrypt: (blob: string) => string): Promise<Record<string, string>> {
  const selected = new Map<string, string>();
  for (const cfg of configs) {
    if (!isKeyProvider(cfg.provider) || dedicatedKeyEnv(cfg.apiKeyEnv)) continue;
    const origin = apiOrigin(cfg.provider, cfg.baseUrl);
    if (origin) selected.set(savedKeySlot(cfg.provider, origin), storedKeyName(cfg.provider, origin));
  }
  const env: Record<string, string> = {};
  if (!selected.size) return env;
  const all = await entries(file);
  for (const [slot, name] of selected) {
    if (all[slot]) env[name] = decrypt(all[slot]);
  }
  return env;
}
