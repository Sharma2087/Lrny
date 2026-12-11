// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { EngineConfig, Settings } from '../core/schemas.ts';

export type KeyProvider = 'anthropic' | 'openai';
export const API_ORIGIN = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com' } as const;

export function isKeyProvider(id: string): id is KeyProvider {
  return id === 'openai' || id === 'anthropic';
}

/** Scheme, host and port bind a secret. Embedded credentials and insecure remote HTTP are refused. */
export function apiOrigin(provider: KeyProvider, baseUrl: string | null): string | null {
  try {
    const url = new URL(baseUrl || API_ORIGIN[provider]);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) return null;
    return url.origin;
  } catch { return null; }
}

/** An explicitly named environment credential follows the endpoint only within its original origin. */
export function withApiEndpoint(cfg: EngineConfig, baseUrl: string | null): EngineConfig {
  const origin = isKeyProvider(cfg.provider) ? apiOrigin(cfg.provider, cfg.baseUrl) : null;
  const same = origin !== null && isKeyProvider(cfg.provider) && origin === apiOrigin(cfg.provider, baseUrl);
  return { ...cfg, baseUrl, apiKeyEnv: same ? cfg.apiKeyEnv : null };
}

export function connectionKey(cfg: EngineConfig): string {
  return JSON.stringify([cfg.provider, cfg.baseUrl, cfg.binary, cfg.handoffDir, cfg.apiKeyEnv]);
}

export function providerConnections(provider: EngineConfig['provider'], roles: Settings['engines']): EngineConfig[] {
  const used = [roles.reasoning, roles.perception].filter(cfg => cfg.provider === provider);
  if (!used.length) return [engine(provider)];
  return [...new Map(used.map(cfg => [connectionKey(cfg), cfg])).values()];
}

// Each provider owns its own endpoint, model, credentials and executable.
export function engine(provider: EngineConfig['provider'], model: string | null = null, extra: Partial<EngineConfig> = {}): EngineConfig {
  return { provider, model, baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null, ...extra };
}
