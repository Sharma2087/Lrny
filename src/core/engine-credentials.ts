// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import { API_ORIGIN, apiOrigin, type KeyProvider } from '../shared/engine-config.ts';
import { STORED_KEY_ENV, dedicatedKeyEnv } from './util/env.ts';
import { EngineError } from './llm/types.ts';

export function storedKeyName(provider: KeyProvider, origin: string): string {
  return origin === API_ORIGIN[provider] ? STORED_KEY_ENV[provider] :
    STORED_KEY_ENV[provider] + '_' + createHash('sha256').update(origin).digest('hex');
}

export function savedKeySlot(provider: KeyProvider, origin: string): string {
  // Unscoped entries in existing key files belong to the canonical provider only.
  return origin === API_ORIGIN[provider] ? provider : provider + '@' + origin;
}

export function requestKey(provider: KeyProvider, baseUrl: string, configuredEnv: string | null, env: NodeJS.ProcessEnv): string | undefined {
  const origin = apiOrigin(provider, baseUrl);
  if (!origin) throw new EngineError('The API endpoint needs a secure URL without embedded credentials, a query or a fragment.', 'Use HTTPS for a hosted endpoint or HTTP on localhost.');
  const standard = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY';
  const dedicated = dedicatedKeyEnv(configuredEnv);
  if (dedicated) return env[dedicated];
  return env[storedKeyName(provider, origin)] || (origin === API_ORIGIN[provider] ? env[standard] : undefined);
}
