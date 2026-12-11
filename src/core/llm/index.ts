// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { engine } from '../../shared/engine-config.ts';
// Engine entry points: build a provider from settings, name it, pick defaults, and run a quick test call.
import { z } from 'zod';
import type { EngineConfig, ProviderId } from '../schemas.ts';
import { AnthropicProvider } from './anthropic.ts';
import { withCache } from './cache.ts';
import { claudeCodeCloud } from './destination.ts';
import { ClaudeCodeProvider } from './claude-code.ts';
import { CodexProvider } from './codex.ts';
import { findClaudeBinary, pickCodex } from './discover.ts';
import { FakeProvider, type FakeResponder } from './fake.ts';
import { HandoffProvider } from './handoff.ts';
import { isLocalUrl, OpenAIProvider } from './openai.ts';
import { EngineError, type LLMProvider } from './types.ts';

export interface CreateProviderOptions {
  env?: NodeJS.ProcessEnv;
  /** When set, responses are cached in this folder (see withCache). */
  cacheDir?: string | null;
  /** Answers for the 'fake' provider (tests). */
  responder?: FakeResponder;
}

/** Builds the provider for an engine config. Cheap and synchronous: binaries are discovered on first use. */
export function createProvider(config: EngineConfig, opts: CreateProviderOptions = {}): LLMProvider {
  const env = opts.env ?? process.env;
  let p: LLMProvider;
  switch (config.provider) {
    case 'claude-code':
      p = new ClaudeCodeProvider(config, { env });
      break;
    case 'codex':
      p = new CodexProvider(config, { env });
      break;
    case 'anthropic':
      p = new AnthropicProvider(config, { env });
      break;
    case 'openai':
      p = new OpenAIProvider(config, { env });
      break;
    case 'handoff':
      p = new HandoffProvider(config, { env });
      break;
    case 'fake':
      p = new FakeProvider(
        opts.responder ??
          (() => {
            throw new EngineError('The fake engine only answers inside tests.', 'Pick a real engine in Settings → Engines.');
          }),
        { model: config.model ?? undefined },
      );
      break;
    default: {
      const never: never = config.provider;
      throw new EngineError(`Unknown engine ${String(never)}.`, 'Pick an engine in Settings → Engines.');
    }
  }
  return opts.cacheDir ? withCache(p, opts.cacheDir) : p;
}

const LABELS: Record<ProviderId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  anthropic: 'Anthropic API',
  openai: 'OpenAI-compatible',
  handoff: 'Hand-off folder',
  fake: 'Fake (tests)',
};

export function providerLabel(id: ProviderId): string {
  return LABELS[id] ?? id;
}

/** True when nothing leaves this computer: a hand-off folder, or an OpenAI-compatible server on localhost. */
export function isLocalEngine(config: EngineConfig): boolean {
  if (config.provider === 'handoff' || config.provider === 'fake') return true;
  if (config.provider === 'openai') return isLocalUrl(config.baseUrl);
  return false;
}

/** Default engine for a role: Codex when a working `codex` is on disk, else Claude Code (the same for both roles). */
export async function defaultEngineConfig(role: 'perception' | 'reasoning', env: NodeJS.ProcessEnv = process.env): Promise<EngineConfig> {
  void role; // both roles currently get the same engine; the model inside it is chosen per engine
  if (await pickCodex(env)) return engine('codex');
  if (claudeCodeCloud(env) && await findClaudeBinary(env)) return engine('claude-code');
  return engine('codex');
}

export interface EngineTestResult {
  ok: boolean;
  message: string;
  seconds: number;
  model?: string;
}

const TestAnswer = z.object({ ok: z.boolean(), word: z.string() });

/** A tiny structured call that proves the engine answers and follows a schema. Never throws. */
export async function testEngine(provider: LLMProvider, signal?: AbortSignal): Promise<EngineTestResult> {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  try {
    const r = await provider.generate({
      system: 'You are a connectivity check. Answer with JSON only.',
      prompt: 'Reply with ok set to true and word set to "ready".',
      images: [],
      schema: TestAnswer,
      schemaName: 'engine_test',
      signal,
    });
    const s = seconds();
    if (r.value.ok && r.value.word !== 'ready') return { ok: false, message: `${providerLabel(provider.id)} replied without the requested confirmation.`, seconds: s };
    if (!r.value.ok) return { ok: false, message: `${providerLabel(provider.id)} answered, but not as asked (ok=false).`, seconds: s };
    return { ok: true, message: `${providerLabel(provider.id)} answered in ${s} s (${r.model}).`, seconds: s, model: r.model };
  } catch (err) {
    const fix = err instanceof EngineError ? ` ${err.fix}` : '';
    return { ok: false, message: `${(err as Error).message}${fix}`, seconds: seconds() };
  }
}

export { EngineError } from './types.ts';
export type { GenerateRequest, GenerateResult, LLMImage, LLMProvider, ProviderCapabilities, ProviderStatus, Usage } from './types.ts';
export { UsageMeter, withCache, cacheKey, type UsageTotals } from './cache.ts';
export { FakeProvider, type FakeResponder } from './fake.ts';
export { toPortableSchema, countUnions, type JsonSchema } from './schema.ts';
export { childEnv, codexDefaultModel, codexModels, findClaudeBinary, findCodexBinaries, pickCodex, clearDiscoveryCache } from './discover.ts';
