// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The one gate every request to an engine leaves through. It masks credentials in the text (screenshots can't be
// masked), then logs every request actually sent — retries and failures included, cache hits not — to a recording's
// sent.jsonl, so the person can see what left the computer, for what, and to whom.
import { redactSecrets } from '../secrets.ts';
import { appendJsonl, readJsonl } from '../util/fs.ts';
import { summariseSent, type Destination, type SentRecord, type SentSummary } from './destination.ts';
import type { GenerateRequest, GenerateResult, LLMProvider } from './types.ts';

/** Wraps a provider (outside its cache, so cache keys use the masked text). file null: mask only, no log. */
export function withAudit(provider: LLMProvider, file: string | null, dest: Destination): LLMProvider {
  const log = async (req: GenerateRequest<unknown>, extra: Pick<SentRecord, 'model' | 'inputTokens' | 'outputTokens' | 'attempts' | 'failed'>) => {
    if (!file) return;
    const row: SentRecord = {
      at: new Date().toISOString(),
      purpose: req.schemaName,
      engine: dest.engine,
      where: dest.where,
      local: dest.local,
      images: req.images.length,
      ...(req.audioSeconds === undefined ? {} : { audioSeconds: req.audioSeconds }),
      characters: req.system.length + req.prompt.length,
      ...extra,
    };
    // The log never breaks a run.
    await appendJsonl(file, row).catch(() => undefined);
  };
  const mask = <T>(req: GenerateRequest<T>): GenerateRequest<T> => ({
    ...req, system: redactSecrets(req.system), prompt: redactSecrets(req.prompt),
  });
  return {
    id: provider.id,
    lookup: <T>(req: GenerateRequest<T>) => provider.lookup?.(mask(req)) ?? Promise.resolve(null),
    model: provider.model,
    capabilities: provider.capabilities,
    status: () => provider.status(),
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const masked = mask(req);
      if (req.signal?.aborted) return provider.generate(masked); // throws without sending
      let r: GenerateResult<T>;
      try {
        r = await provider.generate(masked);
      } catch (err) {
        const attempts = (err as { attempts?: number }).attempts ?? 1;
        await log(masked, { model: provider.model ?? null, inputTokens: 0, outputTokens: 0, attempts, failed: (err as Error).message?.slice(0, 300) || 'failed' });
        throw err;
      }
      if (!r.cached) await log(masked, { model: r.model ?? provider.model ?? null, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, attempts: r.attempts ?? 1, failed: null });
      return r;
    },
  };
}

export async function readSent(file: string): Promise<SentSummary> {
  const rows = (await readJsonl<SentRecord>(file).catch(() => [])).filter((r): r is SentRecord => !!r && typeof r === 'object' && typeof r.at === 'string');
  return summariseSent(rows);
}
