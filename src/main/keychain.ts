// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Keep encrypted keys in the data folder. The OS encrypts and decrypts the values for this user.
import { safeStorage } from 'electron';
import { join } from 'node:path';
import { dataDir } from '../core/paths.ts';
import type { EngineConfig } from '../core/schemas.ts';
import { keysFor, storedFor, writeKey } from '../core/engine-key-store.ts';
import { API_ORIGIN, type KeyProvider } from '../shared/engine-config.ts';

const file = () => join(dataDir(), 'keys.json');

export async function setApiKey(provider: KeyProvider, value: string | null, origin: string = API_ORIGIN[provider]): Promise<void> {
  if (value && !safeStorage.isEncryptionAvailable()) throw new Error('The system keychain is unavailable. Configure a dedicated environment key for this endpoint instead.');
  const encrypted = value ? safeStorage.encryptString(value).toString('base64') : null;
  await writeKey(file(), provider, origin, encrypted);
}

export function hasApiKey(provider: KeyProvider, origin: string): Promise<boolean> {
  return storedFor(file(), provider, origin);
}

export function keyEnv(configs: readonly EngineConfig[]): Promise<Record<string, string>> {
  return keysFor(file(), configs, blob => safeStorage.decryptString(Buffer.from(blob, 'base64')));
}
