// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Response cache and usage meter, both as LLMProvider wrappers.
// Cache key: sha256 of provider, model, system, prompt, image CONTENT hashes (not paths) and the portable schema,
// so a re-rendered but identical frame still hits and a changed frame never does.
import { join } from 'node:path';
import { throwIfAborted } from '../util/abort.ts';
import { hashValue, readJsonIfExists, sha256File, writeJson } from '../util/fs.ts';
import { toPortableSchema } from './schema.ts';
import { validateValue } from './structured.ts';
import type { GenerateRequest, GenerateResult, LLMProvider, ProviderStatus, Usage } from './types.ts';

/** Bump to invalidate every cached response (e.g. when the request shape sent to engines changes). */
export const CACHE_VERSION = 1;

interface CacheEntry {
  key: string;
  provider: string;
  model: string;
  schemaName: string;
  createdAt: string;
  value: unknown;
  usage: Usage;
}

/** The cache key for a request on a provider. */
export async function cacheKey(provider: Pick<LLMProvider, 'id' | 'model'>, req: GenerateRequest<unknown>): Promise<string> {
  const images = [];
  for (const img of req.images) {
    throwIfAborted(req.signal);
    images.push({ id: img.id, mediaType: img.mediaType, sha256: await sha256File(img.path).catch(() => `missing:${img.path}`) });
  }
  return hashValue({
    v: CACHE_VERSION,
    provider: provider.id,
    model: provider.model,
    system: req.system,
    prompt: req.prompt,
    images,
    schema: toPortableSchema(req.schema, req.schemaName),
  });
}

/**
 * Wraps a provider so identical requests are answered from `<cacheDir>/<key>.json`. Hits return `cached: true`.
 * With `reuse: false` every request goes to the engine, and its answer replaces the cached one.
 */
export function withCache(provider: LLMProvider, cacheDir: string, opts: { reuse?: boolean } = {}): LLMProvider {
  const inflight = new Map<string, Promise<GenerateResult<unknown>>>();
  async function read<T>(req: GenerateRequest<T>, key: string): Promise<GenerateResult<T> | null> {
    if (opts.reuse === false) return null;
    const hit = await readJsonIfExists<CacheEntry>(join(cacheDir, key + '.json'));
    if (!hit || hit.key !== key) return null;
    const v = validateValue(req.schema, hit.value);
    return v.ok ? { value: v.value, usage: hit.usage, model: hit.model, cached: true } : null;
  }
  return {
    id: provider.id,
    async lookup<T>(req: GenerateRequest<T>) {
      throwIfAborted(req.signal);
      return read(req, await cacheKey(provider, req));
    },
    model: provider.model,
    capabilities: provider.capabilities,
    status: (): Promise<ProviderStatus> => provider.status(),
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      throwIfAborted(req.signal);
      const key = await cacheKey(provider, req as GenerateRequest<unknown>);
      const file = join(cacheDir, `${key}.json`);
      const hit = await read(req, key);
      if (hit) return hit;
      // Two identical requests in flight at once share one model call.
      const pending = inflight.get(key) as Promise<GenerateResult<T>> | undefined;
      if (pending) {
        const r = await pending;
        return { ...r, cached: true };
      }
      const run = (async () => {
        const r = await provider.generate(req);
        const entry: CacheEntry = { key, provider: provider.id, model: r.model, schemaName: req.schemaName, createdAt: new Date().toISOString(), value: r.value, usage: r.usage };
        await writeJson(file, entry);
        return r;
      })();
      inflight.set(key, run as Promise<GenerateResult<unknown>>);
      try {
        return await run;
      } finally {
        inflight.delete(key);
      }
    },
  };
}

export interface UsageTotals {
  /** Every generate() that returned, cached or not. */
  calls: number;
  /** Of those, answered from the cache. */
  cachedCalls: number;
  /** Tokens of the calls that reached a model (cached calls cost nothing). */
  inputTokens: number;
  outputTokens: number;
}

/** Counts calls and tokens across the providers it wraps (wrap outside withCache to see cache hits). */
export class UsageMeter {
  calls = 0;
  cachedCalls = 0;
  inputTokens = 0;
  outputTokens = 0;
  private readonly onChange: ((totals: UsageTotals) => void) | null;

  constructor(onChange?: (totals: UsageTotals) => void) {
    this.onChange = onChange ?? null;
  }

  record(result: Pick<GenerateResult<unknown>, 'usage' | 'cached'>): void {
    this.calls++;
    if (result.cached) this.cachedCalls++;
    else {
      this.inputTokens += result.usage.inputTokens;
      this.outputTokens += result.usage.outputTokens;
    }
    this.onChange?.(this.totals());
  }

  totals(): UsageTotals {
    return { calls: this.calls, cachedCalls: this.cachedCalls, inputTokens: this.inputTokens, outputTokens: this.outputTokens };
  }

  wrap(provider: LLMProvider): LLMProvider {
    return {
      id: provider.id,
      model: provider.model,
      capabilities: provider.capabilities,
      status: () => provider.status(),
      generate: async <T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> => {
        const r = await provider.generate(req);
        this.record(r);
        return r;
      },
    };
  }
}
