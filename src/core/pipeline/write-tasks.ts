// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { GenerateRequest } from '../llm/types.ts';
import type { DraftWorkflow, RunSummary, SegTask } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { addUsage, type PipelineContext } from './context.ts';
import { RebuildRequired } from './resume.ts';

/** Restore individual drafts before scheduling any model calls. Responses are keyed by the exact masked
 * request, model, schema and image bytes. Preserve the original order even when calls finish out of order. */
export async function writeTasks(
  ctx: PipelineContext, tasks: SegTask[], limit: number, request: (task: SegTask) => GenerateRequest<DraftWorkflow>,
  prior: RunSummary | null, protect: boolean,
): Promise<DraftWorkflow[]> {
  const total = tasks.length;
  const drafts = new Array<DraftWorkflow>(total);
  const queue: number[] = [];
  const provider = ctx.reasoning;
  let done = 0;
  for (const [i, task] of tasks.entries()) {
    throwIfAborted(ctx.signal);
    const hit = prior && await provider.lookup?.(request(task));
    if (hit) {
      drafts[i] = hit.value;
      done++;
    } else queue.push(i);
  }
  if (protect && prior?.resume?.stage === 'extract' && done < prior.resume.done) throw new RebuildRequired('extract');

  // A restored draft is counted in the task progress, never as a new engine response.
  const saved = done;
  const progress = (message: string) => ctx.emit({ type: 'progress', stage: 'extract', done, total, message });
  const describe = () => {
    const remaining = queue.filter(i => !drafts[i]).slice(0, limit).map(i => tasks[i]!.title);
    const prefix = saved ? saved + ' reused · ' : '';
    progress(prefix + (remaining.length ? 'Writing “' + remaining.join('” and “') + '”' : 'All tasks saved'));
  };
  if (total) describe();
  const stop = new AbortController();
  const signal = AbortSignal.any([ctx.signal, stop.signal]);
  let next = 0;
  let failed: { index: number; error: unknown } | undefined;
  const worker = async () => {
    while (!signal.aborted && next < queue.length) {
      const i = queue[next++]!;
      try {
        const r = await provider.generate({ ...request(tasks[i]!), signal });
        drafts[i] = r.value;
        addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
        ctx.emit({ type: 'usage', ...ctx.usage });
        done++;
        if (!signal.aborted) describe();
      } catch (error) {
        if (!failed && !ctx.signal.aborted) {
          failed = { index: i, error };
          stop.abort();
        }
      }
    }
  };
  // Drain cancelled siblings before persisting the summary or publishing a failure.
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
  throwIfAborted(ctx.signal);
  if (failed) {
    progress('Could not finish “' + tasks[failed.index]!.title + '”');
    throw failed.error;
  }
  return drafts;
}
