// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage 5 (perception role): what each key frame shows. Batches hold ≤ 12 images; a click's before, zoom and after
// frames always share a batch (grouped by click id, because rapid clicks interleave), with the narration from ±6 s.
import { join } from 'node:path';
import type { GenerateRequest, LLMImage, LLMProvider } from '../llm/types.ts';
import { PerceiveResult, type FrameInfo, type FramePerception, type TranscriptSegment } from '../schemas.ts';
import { mapLimit } from '../util/abort.ts';
import { addUsage, fmtT, type PipelineContext } from './context.ts';
import { PERCEIVE_SYSTEM } from './prompts.ts';

export const MAX_BATCH_IMAGES = 12;
const NARRATION_WINDOW = 6;

export interface FrameGroup {
  clickId: string | null;
  frames: FrameInfo[];
  images: number;
}

export interface PerceiveBatch {
  groups: FrameGroup[];
  images: number;
}

const imagesOf = (f: FrameInfo) => 1 + (f.zoomFile ? 1 : 0);

/** Groups a click's frames together and packs groups into batches without splitting any group. */
export function planBatches(frames: readonly FrameInfo[], maxImages = MAX_BATCH_IMAGES): PerceiveBatch[] {
  const byClick = new Map<string, FrameGroup>();
  const groups: FrameGroup[] = [];
  for (const f of [...frames].sort((a, b) => a.t - b.t)) {
    if (f.clickId) {
      let g = byClick.get(f.clickId);
      if (!g) {
        g = { clickId: f.clickId, frames: [], images: 0 };
        byClick.set(f.clickId, g);
        groups.push(g);
      }
      g.frames.push(f);
      g.images += imagesOf(f);
    } else {
      groups.push({ clickId: null, frames: [f], images: imagesOf(f) });
    }
  }
  const batches: PerceiveBatch[] = [];
  let cur: PerceiveBatch = { groups: [], images: 0 };
  for (const g of groups) {
    if (cur.images + g.images > maxImages && cur.groups.length) {
      batches.push(cur);
      cur = { groups: [], images: 0 };
    }
    cur.groups.push(g);
    cur.images += g.images;
  }
  if (cur.groups.length) batches.push(cur);
  return batches;
}

export function narrationAround(transcript: readonly TranscriptSegment[], times: readonly number[], window = NARRATION_WINDOW): TranscriptSegment[] {
  return transcript.filter((s) => times.some((t) => s.end >= t - window && s.start <= t + window));
}

function describeFrame(f: FrameInfo): string {
  const where = [f.app, f.window && `“${f.window}”`].filter(Boolean).join(' — ');
  if (f.kind === 'before') {
    const label = f.click?.label ? `the control “${f.click.label}”` : 'a control';
    return `BEFORE click ${f.clickId} at ${fmtT(f.t)}. Recorded: click on ${label}${where ? ` in ${where}` : ''}. A red box marks the click point.`;
  }
  if (f.kind === 'after') return `AFTER click ${f.clickId} at ${fmtT(f.t)} (screen settled). In focus: ${where || 'unknown'}.`;
  if (f.kind === 'open') return `OPENING screen at ${fmtT(f.t)}. In focus: ${where || 'unknown'}.`;
  if (f.kind === 'change') return `SCREEN CHANGE at ${fmtT(f.t)} (not explained by a click). In focus: ${where || 'unknown'}.`;
  return `COVERAGE frame at ${fmtT(f.t)}. In focus: ${where || 'unknown'}.`;
}

export function buildPerceiveRequest(ctx: Pick<PipelineContext, 'work' | 'session'>, batch: PerceiveBatch, transcript: readonly TranscriptSegment[]): GenerateRequest<PerceiveResult> {
  const frames = batch.groups.flatMap((g) => g.frames);
  const images: LLMImage[] = [];
  const lines: string[] = [];
  for (const f of frames) {
    images.push({ id: f.id, path: join(ctx.work, f.file), mediaType: 'image/jpeg' });
    lines.push(`- Image "${f.id}": ${describeFrame(f)}`);
    if (f.zoomFile) {
      images.push({ id: `${f.id}-zoom`, path: join(ctx.work, f.zoomFile), mediaType: 'image/jpeg' });
      lines.push(`- Image "${f.id}-zoom": zoom of the area around the click in ${f.id} (read small text here).`);
    }
  }
  const narration = narrationAround(transcript, frames.map((f) => f.t));
  const prompt = [
    `Recording: “${ctx.session.title}”${ctx.session.notes ? ` — about: ${ctx.session.notes}` : ''}`,
    '',
    'Images in this request, in order:',
    ...lines,
    '',
    narration.length ? 'Narration around these moments (context only; the screen is the source of truth):' : 'No narration around these moments.',
    ...narration.map((s) => `[${fmtT(s.start)}] ${s.speaker ?? 'Speaker'}: ${s.text}`),
    '',
    `Return exactly one entry per frame id: ${frames.map((f) => f.id).join(', ')}.`,
  ].join('\n');
  return { system: PERCEIVE_SYSTEM, prompt, images, schema: PerceiveResult, schemaName: 'perceive_frames' };
}

/** Recorded metadata stands in for frames the model skipped. */
export function fallbackPerception(f: FrameInfo): FramePerception {
  return {
    frameId: f.id,
    app: f.app,
    screen: f.window,
    target: f.kind === 'before' && f.click ? { label: f.click.label, role: null, location: null } : null,
    changed: null,
    texts: [],
    alerts: [],
    summary: `${f.kind} frame${f.app ? ` in ${f.app}` : ''}`,
  };
}

export async function perceiveFrames(
  ctx: PipelineContext,
  provider: LLMProvider,
  frames: readonly FrameInfo[],
  transcript: readonly TranscriptSegment[],
): Promise<FramePerception[]> {
  const maxImages = Math.max(3, Math.min(MAX_BATCH_IMAGES, provider.capabilities.maxImages));
  const batches = planBatches(frames, maxImages);
  let done = 0;
  ctx.emit({ type: 'progress', stage: 'perceive', done, total: batches.length, message: `${frames.length} frames in ${batches.length} batches` });
  const results = await mapLimit(
    batches,
    provider.capabilities.concurrency,
    async (batch) => {
      const req = buildPerceiveRequest(ctx, batch, transcript);
      const ids = new Set(batch.groups.flatMap((g) => g.frames.map((f) => f.id)));
      let out: FramePerception[] = [];
      try {
        const r = await provider.generate({ ...req, signal: ctx.signal });
        addUsage(ctx.usage, r.usage.inputTokens, r.usage.outputTokens, r.cached);
        ctx.emit({ type: 'usage', ...ctx.usage });
        out = r.value.frames.filter((p) => ids.has(p.frameId));
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        ctx.warn('perceive', `A batch of ${ids.size} frames could not be read: ${(err as Error).message}`, 'Recorded metadata is used for these frames; rerun processing to retry.');
      }
      done++;
      ctx.emit({ type: 'progress', stage: 'perceive', done, total: batches.length });
      return out;
    },
    ctx.signal,
  );
  const byId = new Map(results.flat().map((p) => [p.frameId, p] as const));
  return [...frames].sort((a, b) => a.t - b.t).map((f) => byId.get(f.id) ?? fallbackPerception(f));
}
