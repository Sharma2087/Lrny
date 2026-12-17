// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What every pipeline stage receives, and the stage cache: each stage's output is stored in .vl/<stage>.json under a
// key of its inputs; a rerun (after a cancel, a crash or a settings change) resumes from the stages whose key still matches.
import { existsSync } from 'node:fs';
import type { LLMProvider } from '../llm/types.ts';
import { rec } from '../paths.ts';
import type { ProgressEvent, RunConfig, Session, StageName } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { hashValue, readJson, readJsonIfExists, sha256, writeJson } from '../util/fs.ts';

export interface Usage {
  calls: number;
  cachedCalls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface PipelineContext {
  config: RunConfig;
  dir: string;
  work: string;
  session: Session;
  signal: AbortSignal;
  perception: LLMProvider;
  reasoning: LLMProvider;
  usage: Usage;
  protect?: (stage: StageName, recorded: boolean) => void;
  emit(event: ProgressEvent): void;
  warn(stage: StageName, message: string, fix?: string): void;
}

interface Manifest {
  /** `rev` counts the reruns with the same inputs that answered differently (`--fresh`); absent means 0. */
  [stage: string]: { key: string; finishedAt: string; seconds: number; rev?: number; contentHash?: string } | undefined;
}

const manifestFile = (work: string) => `${work}/stages.json`;
export const stageFile = (work: string, stage: string) => `${work}/${stage}.json`;

/** A failed job made before quiet-tail selection can keep its original frame plan. */
export async function matchesStage(work: string, stage: StageName, keyParts: unknown): Promise<boolean> {
  const saved = await readJsonIfExists<Manifest>(manifestFile(work));
  return saved?.[stage]?.key === hashValue({ stage, keyParts }).slice(0, 24);
}

/** The key later stages see: the stage's own key, changed only after a same-input rerun answered differently. */
const downstreamKey = (key: string, rev = 0) => (rev === 0 ? key : hashValue({ key, rev }).slice(0, 24));

async function storedHash(file: string): Promise<string | null> {
  try {
    return existsSync(file) ? hashValue(await readJson(file)) : null;
  } catch {
    return null;
  }
}

/**
 * Runs `run` unless a previous run stored output under the same key. The key covers the stage's own inputs and
 * the keys of the stages it depends on, so changing anything upstream invalidates everything downstream. A stage run
 * again with the same inputs (`--fresh`) that answers differently also re-runs everything after it; one that gives the
 * same answer leaves later stages cached.
 */
export async function cachedStage<T>(ctx: PipelineContext, stage: StageName, keyParts: unknown, run: () => Promise<T>, intact?: (stored: T) => boolean): Promise<{ value: T; key: string }> {
  throwIfAborted(ctx.signal);
  const key = hashValue({ stage, keyParts }).slice(0, 24);
  const manifest = (await readJsonIfExists<Manifest>(manifestFile(ctx.work))) ?? {};
  const file = stageFile(ctx.work, stage);
  const prior = manifest[stage]?.key === key ? manifest[stage] : undefined;
  if (!ctx.config.fresh.includes(stage) && !ctx.config.fresh.includes('all') && prior && existsSync(file)) {
    const stored = await readJsonIfExists<T>(file);
    // A valid JSON document can still be a different result from the one
    // that downstream stages used. Older manifests have no content hash.
    if (stored !== null && (!prior.contentHash || prior.contentHash === sha256(JSON.stringify(stored))) &&
        (!intact || intact(stored))) {
      ctx.emit({ type: 'stage', stage, status: 'cached' });
      return { value: stored, key: downstreamKey(key, prior.rev) };
    }
  }
  if (stage !== 'assemble' && stage !== 'automate' && stage !== 'knowledge' && (stage !== 'notes' || manifest.notes)) {
    ctx.protect?.(stage, !!manifest[stage]);
  }
  // Later stages may have been built on the stored answer: compare the new one with it.
  const before = prior ? await storedHash(file) : null;
  ctx.emit({ type: 'stage', stage, status: 'start' });
  const started = Date.now();
  let value: T;
  try {
    value = await run();
  } catch (err) {
    ctx.emit({ type: 'stage', stage, status: 'failed', seconds: (Date.now() - started) / 1000 });
    throw err;
  }
  throwIfAborted(ctx.signal);
  await writeJson(file, value);
  const rev = prior ? (prior.rev ?? 0) + (before === hashValue(JSON.parse(JSON.stringify(value))) ? 0 : 1) : 0;
  const seconds = (Date.now() - started) / 1000;
  const latest = (await readJsonIfExists<Manifest>(manifestFile(ctx.work))) ?? {};
  latest[stage] = { key, contentHash: sha256(JSON.stringify(value)), finishedAt: new Date().toISOString(), seconds, ...(rev ? { rev } : {}) };
  await writeJson(manifestFile(ctx.work), latest);
  ctx.emit({ type: 'stage', stage, status: 'done', seconds });
  return { value, key: downstreamKey(key, rev) };
}

export function workDir(dir: string): string {
  return rec.work(dir);
}

/** "01:05.2" — the time format used in every prompt and log line. */
export function fmtT(t: number | null | undefined): string {
  if (t === null || t === undefined || !Number.isFinite(t)) return '--:--';
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`;
}

export function addUsage(u: Usage, inputTokens: number, outputTokens: number, cached: boolean): void {
  u.calls++;
  if (cached) u.cachedCalls++;
  else {
    u.inputTokens += inputTokens;
    u.outputTokens += outputTokens;
  }
}
