// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { STAGES, type ProgressEvent, type RunSummary, type Session, type StageName } from '../schemas.ts';
import { EngineError } from '../llm/types.ts';
import { readJsonIfExists } from '../util/fs.ts';
import { updateSession } from '../library.ts';
import { withRecordingWrite } from '../recording-write.ts';
import type { Usage } from './context.ts';

export function previousRun(s: Session): RunSummary | null {
  return (s.status === 'failed' || s.status === 'cancelled' || s.status === 'processing') &&
    (s.lastRun?.error || s.lastRun?.finishedAt === null) ? s.lastRun : null;
}

/** Old desktop builds recorded the cap only in run.json, which the next launch replaces.
 * Only read the numeric limit. Paths, models and credentials always come from current settings. */
export async function legacyFrameLimit(file: string, current: number, previous: RunSummary | null): Promise<number> {
  if (!previous || previous.resume) return current;
  const old = (await readJsonIfExists<{ maxFrames?: number }>(file))?.maxFrames;
  return typeof old === 'number' && Number.isInteger(old) && old >= 10 && old <= 1000 ? Math.min(current, old) : current;
}

export function usageFrom(summary: RunSummary | null): Usage {
  return {
    calls: summary?.calls ?? 0, cachedCalls: summary?.cachedCalls ?? 0,
    inputTokens: summary?.inputTokens ?? 0, outputTokens: summary?.outputTokens ?? 0,
  };
}

/** A saved dependency can't be reused. The desktop must ask before a potentially expensive replay. */
export class RebuildRequired extends EngineError {
  stage: StageName;
  constructor(stage: StageName) {
    super('Saved work no longer matches this run.',
      'Restore the earlier inputs and choose Resume, or choose Reprocess changes to use the current settings. Reprocessing can use more tokens.');
    this.stage = stage;
  }
}

/** Track only counters and stage ids. Never put task names, engine prompts or keys in resume metadata. */
export function trackAttempt(dir: string, prior: RunSummary | null, frameLimit: number, notify: (event: ProgressEvent) => void, protectedRetry: boolean) {
  const started = Date.now();
  const usage = usageFrom(prior);
  const baseCalls = usage.calls - usage.cachedCalls;
  const resume: NonNullable<RunSummary['resume']> = {
    attempts: prior ? (prior.resume?.attempts ?? 1) + 1 : 1, newCalls: 0,
    stage: null, done: 0, total: 0, blocked: null, frameLimit,
  };
  // Resume can itself be cancelled before the cache scan finishes. Never
  // replace a verified count with an empty progress event during that scan.
  const saved = protectedRetry ? prior?.resume : null;
  const restoring = () => saved?.stage && (!resume.stage ||
    STAGES.indexOf(resume.stage) < STAGES.indexOf(saved.stage) ||
    (resume.stage === saved.stage && resume.done < saved.done));
  const summary = (finished: boolean, error: string | null = null, fix: string | null = null, blocked: StageName | null = null): RunSummary => ({
    startedAt: prior?.startedAt ?? new Date(started).toISOString(),
    finishedAt: finished ? new Date().toISOString() : null,
    ...usage,
    seconds: Math.round(((prior?.seconds ?? 0) + (Date.now() - started) / 1000) * 10) / 10,
    error, fix,
    resume: {
      ...resume, blocked, newCalls: usage.calls - usage.cachedCalls - baseCalls,
      ...(saved && (blocked || ((!finished || error) && restoring())) ? {
        stage: saved.stage, done: saved.done, total: saved.total, frameLimit: saved.frameLimit,
      } : {}),
    },
  });
  // One writer even if several model answers arrive together. Drain it before the final session write.
  let pending = Promise.resolve();
  let queued = false;
  let warned = false;
  const checkpoint = () => {
    // Usage and item counts arrive together. Coalesce them, including bursts from concurrent batches.
    if (queued) return;
    queued = true;
    pending = pending.then(async () => {
      queued = false;
      const snapshot = summary(false);
      await withRecordingWrite(dir, async () => {
        await updateSession(dir, current => {
          if (current.status === 'processing') current.lastRun = snapshot;
        });
      });
    }).catch(() => {
      if (!warned) notify({ type: 'warning', message: 'Could not save the latest processing totals. Check library access and free disk space.' });
      warned = true;
    });
  };
  const emit = (e: ProgressEvent) => {
    if (e.type === 'stage' && e.status === 'start') {
      resume.stage = e.stage;
      resume.done = resume.total = 0;
      checkpoint();
    } else if (e.type === 'progress' && e.stage === resume.stage && ['extract', 'verify', 'perceive', 'automate'].includes(e.stage)) {
      resume.done = e.done;
      resume.total = e.total;
      if (e.done) checkpoint();
    } else if (e.type === 'usage') checkpoint();
    notify(e);
  };
  const protect = (stage: StageName, recorded: boolean) => {
    if (!prior) return;
    const stopped = prior.resume?.stage;
    // An older app recorded no stage number. Protect any completed entries that are still present.
    if (stopped ? STAGES.indexOf(stage) < STAGES.indexOf(stopped) : recorded) throw new RebuildRequired(stage);
  };
  return { usage, summary, emit, protect, drain: () => pending };
}
