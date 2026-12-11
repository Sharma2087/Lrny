// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Writes a workflow pack: workflows/<slug>/ with SKILL.md, workflow.json (validated), workflow.mmd, references/
// and frames/ — only the frames the evidence cites (and their zoom crops), copied from each recording's .vl/.
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { compareReview, REVIEW_BASELINE, reviewBaseline, type ReviewChanges } from '../workflow-review.ts';
import { validateGraph } from '../graph.ts';
import { readWorkflow } from '../library.ts';
import { lib, rec } from '../paths.ts';
import { Workflow, type FrameInfo, type TranscriptSegment, type Workflow as WorkflowT } from '../schemas.ts';
import { ensureDir, readJsonIfExists, writeFileAtomic, writeJson } from '../util/fs.ts';
import { framePath, isSafeSegment } from './common.ts';
import { ExportError } from './errors.ts';
import { redactDeep } from '../secrets.ts';
import { renderMermaid } from './mermaid.ts';
import { renderKnowledgeMd, renderStepsMd, renderTimelineMd, renderTranscriptMd } from './references.ts';
import { skillName } from './sanitize.ts';
import { renderSkillMd } from './skill.ts';

export interface PackRecording {
  id: string;
  /** The recording folder (frames are read from <dir>/.vl/<FrameInfo.file>). */
  dir: string;
  frames: readonly FrameInfo[];
  transcript: readonly TranscriptSegment[];
  /** Evidence log lines such as "[01:23] CLICK …". */
  evidenceLog: readonly string[];
}

export interface PackInputs {
  /** Every recording the workflow came from (for a merge: the old ones too, or their frames are kept but their timeline is dropped). */
  recordings: readonly PackRecording[];
}

export interface PackResult {
  dir: string;
  /** The workflow as written (evidence without a recording id gets one when it is unambiguous). */
  workflow: WorkflowT;
  /** Pack-relative paths of the files written. */
  files: string[];
  /** Pack-relative paths of the frames in the pack. */
  frames: string[];
  /** Cited frames that could not be found. */
  missingFrames: string[];
  warnings: string[];
}

export const PACK_FILES = {
  skill: 'SKILL.md',
  json: 'workflow.json',
  mermaid: 'workflow.mmd',
  steps: 'references/steps.md',
  knowledge: 'references/knowledge.md',
  timeline: 'references/timeline.md',
  transcript: 'references/transcript.md',
  /** Written by the automate stage (export/automation.ts); questions.jsonl by core/questions.ts. */
  automation: 'AUTOMATION.md',
  automationJson: 'automation.json',
  questions: 'questions.jsonl',
} as const;

export function packDir(library: string, slug: string): string {
  if (!isSafeSegment(slug)) {
    throw new ExportError('invalid-slug', `“${slug}” is not a valid workflow name.`, 'Use lowercase letters, digits and hyphens only (for example “triage-a-failed-build”).');
  }
  return lib.workflow(library, slug);
}

export function parseWorkflow(wf: unknown): WorkflowT {
  const r = Workflow.safeParse(wf);
  if (r.success) return r.data;
  const first = r.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  throw new ExportError('invalid-workflow', `The workflow does not match visuallearner/workflow@1 (${first}).`, 'Fix the listed fields, or process the recording again.');
}

/** (recordingId, frameId) pairs the workflow's evidence cites, in first-cited order. */
export function citedFrames(wf: WorkflowT): { recordingId: string | null; frameId: string }[] {
  const out: { recordingId: string | null; frameId: string }[] = [];
  const seen = new Set<string>();
  for (const n of wf.nodes) {
    for (const ev of n.evidence) {
      if (!ev.frameId) continue;
      const key = `${ev.recordingId ?? ''}\u0000${ev.frameId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ recordingId: ev.recordingId, frameId: ev.frameId });
    }
  }
  return out;
}

/** Fills in evidence recording ids when only one recording can be meant. */
function withRecordingIds(wf: WorkflowT, recordings: readonly PackRecording[]): WorkflowT {
  const ids = new Set([...wf.sources.map((s) => s.recordingId), ...recordings.map((r) => r.id)]);
  const findByFrame = (frameId: string | null) => {
    if (!frameId) return null;
    const hits = recordings.filter((r) => r.frames.some((f) => f.id === frameId));
    return hits.length === 1 ? (hits[0] as PackRecording).id : null;
  };
  const only = ids.size === 1 ? ([...ids][0] as string) : null;
  return {
    ...wf,
    nodes: wf.nodes.map((n) => ({
      ...n,
      evidence: n.evidence.map((ev) => (ev.recordingId ? ev : { ...ev, recordingId: only ?? findByFrame(ev.frameId) })),
    })),
  };
}

export function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

/** A real directory (a symlink or file in its place is removed first, so copies never land outside the pack). */
async function ensureRealDir(path: string): Promise<void> {
  try {
    const st = await lstat(path);
    if (st.isDirectory()) return;
    await rm(path, { force: true });
  } catch {
    // missing
  }
  await mkdir(path, { recursive: true });
}

async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isFile();
  } catch {
    return false;
  }
}

/** Pack-relative paths of the frames already in a pack. */
export async function listPackFrames(dir: string): Promise<Set<string>> {
  const out = new Set<string>();
  const root = join(dir, 'frames');
  if (!existsSync(root)) return out;
  for (const r of await readdir(root, { withFileTypes: true })) {
    if (!r.isDirectory()) continue;
    for (const f of await readdir(join(root, r.name), { withFileTypes: true })) if (f.isFile()) out.add(`frames/${r.name}/${f.name}`);
  }
  return out;
}

async function copyCitedFrames(dir: string, wf: WorkflowT, recordings: readonly PackRecording[], warnings: string[]): Promise<{ frames: Set<string>; missing: string[] }> {
  const keep = new Set<string>();
  const missing: string[] = [];
  for (const { recordingId, frameId } of citedFrames(wf)) {
    if (!recordingId || !isSafeSegment(recordingId) || !isSafeSegment(frameId)) {
      missing.push(`${recordingId ?? '?'}/${frameId}`);
      continue;
    }
    const main = framePath(recordingId, frameId);
    const zoom = framePath(recordingId, frameId, true);
    const recording = recordings.find((r) => r.id === recordingId);
    const frame = recording?.frames.find((f) => f.id === frameId);
    if (!recording || !frame) {
      // Cited by an earlier export (e.g. before a merge): keep what is already in the pack.
      if (await isRegularFile(join(dir, main))) {
        keep.add(main);
        if (await isRegularFile(join(dir, zoom))) keep.add(zoom);
      } else missing.push(main);
      continue;
    }
    const work = resolve(rec.work(recording.dir));
    const copyOne = async (rel: string | null, to: string): Promise<boolean> => {
      if (!rel) return false;
      const src = resolve(work, rel);
      if (!isInside(work, src)) {
        warnings.push(`Skipped frame ${frameId}: its file is outside the recording's .vl folder.`);
        return false;
      }
      if (!(await isRegularFile(src))) return false;
      await ensureRealDir(join(dir, 'frames'));
      await ensureRealDir(join(dir, 'frames', recordingId));
      await rm(join(dir, to), { force: true });
      await copyFile(src, join(dir, to));
      keep.add(to);
      return true;
    };
    if (!(await copyOne(frame.file, main))) missing.push(main);
    await copyOne(frame.zoomFile, zoom);
  }
  // Remove frames nothing cites any more.
  for (const existing of await listPackFrames(dir)) {
    if (!keep.has(existing)) await rm(join(dir, existing), { force: true });
  }
  const framesRoot = join(dir, 'frames');
  if (existsSync(framesRoot)) {
    for (const r of await readdir(framesRoot, { withFileTypes: true })) {
      if (r.isDirectory()) await rmdir(join(framesRoot, r.name)).catch(() => {});
    }
  }
  if (missing.length) warnings.push(`${missing.length} cited frame(s) could not be found: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''}.`);
  return { frames: keep, missing };
}

function graphWarnings(wf: WorkflowT): string[] {
  const out = validateGraph(wf)
    .filter((i) => i.severity === 'error')
    .map((i) => i.message);
  if (skillName(wf.slug) !== wf.slug) out.push(`The folder name “${wf.slug}” is not a valid skill name, so the skill is named “${skillName(wf.slug)}”; agents expect both to match. Rename the workflow with lowercase letters, digits and hyphens.`);
  return out;
}

async function writeCore(dir: string, input: WorkflowT, frames: ReadonlySet<string>): Promise<string[]> {
  // A credential the model copied from a screenshot never reaches the files agents read.
  const wf = redactDeep(input);
  await writeFileAtomic(join(dir, PACK_FILES.skill), renderSkillMd(wf, { automation: existsSync(join(dir, PACK_FILES.automation)) }));
  await writeJson(join(dir, PACK_FILES.json), wf);
  await writeFileAtomic(join(dir, PACK_FILES.mermaid), renderMermaid(wf));
  await writeFileAtomic(join(dir, PACK_FILES.steps), renderStepsMd(wf, { frames }));
  await writeFileAtomic(join(dir, PACK_FILES.knowledge), renderKnowledgeMd(wf));
  return [PACK_FILES.skill, PACK_FILES.json, PACK_FILES.mermaid, PACK_FILES.steps, PACK_FILES.knowledge];
}

const baselineFields = z.record(z.string(), z.string());
const baselineSchema = z.object({
  version: z.number(), steps: z.array(z.object({ id: z.string(), title: z.string(), fields: baselineFields })), workflow: baselineFields,
});

/** Only the latest approved text is retained. This file stays out of installs and linked folders. */
export async function saveReviewBaseline(library: string, wf: WorkflowT): Promise<void> {
  if (wf.status !== 'approved') throw new Error('Only an approved workflow can be used as its comparison baseline.');
  const dir = packDir(library, wf.slug);
  if (!(await lstat(lib.workflows(library))).isDirectory() || !(await lstat(dir)).isDirectory()) {
    throw new Error('The workflow folder must be a regular directory inside the library to save its review history.');
  }
  await writeJson(join(dir, REVIEW_BASELINE), redactDeep(reviewBaseline(wf)));
}

export async function readReviewChanges(library: string, wf: WorkflowT): Promise<ReviewChanges | null> {
  if (wf.status === 'approved') return null;
  const path = join(packDir(library, wf.slug), REVIEW_BASELINE);
  if (!(await lstat(path).catch(() => null))?.isFile()) return null;
  const baseline = baselineSchema.safeParse(await readJsonIfExists(path));
  return baseline.success ? compareReview(baseline.data, wf) : null;
}

/** Writes (or rewrites) the whole pack for a workflow. */
export async function writePack(library: string, workflow: WorkflowT, inputs: PackInputs): Promise<PackResult> {
  const parsed = parseWorkflow(workflow);
  const dir = packDir(library, parsed.slug);
  await ensureDir(dir);
  const recordings = inputs.recordings.filter((r) => isSafeSegment(r.id));
  const wf = withRecordingIds(parsed, recordings);
  const warnings = graphWarnings(wf);
  const { frames, missing } = await copyCitedFrames(dir, wf, recordings, warnings);
  const files = await writeCore(dir, wf, frames);
  // Timeline and transcript: the recordings this workflow came from, in source order.
  const order = wf.sources.map((s) => s.recordingId);
  const used = [...recordings].sort((a, b) => rank(order, a.id) - rank(order, b.id));
  await writeFileAtomic(join(dir, PACK_FILES.timeline), renderTimelineMd(wf, used));
  await writeFileAtomic(join(dir, PACK_FILES.transcript), renderTranscriptMd(wf, used));
  files.push(PACK_FILES.timeline, PACK_FILES.transcript);
  return { dir, workflow: wf, files, frames: [...frames].sort(), missingFrames: missing, warnings };
}

function rank(order: string[], id: string): number {
  const i = order.indexOf(id);
  return i < 0 ? order.length : i;
}

/** After a review edit: rewrites SKILL.md, workflow.json, workflow.mmd, steps.md and knowledge.md; keeps timeline, transcript and frames. */
export async function refreshPack(library: string, workflow: WorkflowT): Promise<PackResult> {
  const wf = parseWorkflow(workflow);
  const dir = packDir(library, wf.slug);
  await ensureDir(dir);
  const frames = await listPackFrames(dir);
  const files = await writeCore(dir, wf, frames);
  if (wf.status === 'approved') await rm(join(dir, REVIEW_BASELINE), { force: true });
  const missing = citedFrames(wf)
    .filter((c) => !c.recordingId || !frames.has(framePath(c.recordingId, c.frameId)))
    .map((c) => (c.recordingId ? framePath(c.recordingId, c.frameId) : `?/${c.frameId}`));
  return { dir, workflow: wf, files, frames: [...frames].sort(), missingFrames: missing, warnings: graphWarnings(wf) };
}

export type ShowFormat = 'skill' | 'json' | 'steps' | 'mermaid';
export const SHOW_FORMATS: readonly ShowFormat[] = ['skill', 'json', 'steps', 'mermaid'];

/** Renders one view of a workflow (CLI `show --format …`). */
export function renderWorkflow(workflow: WorkflowT, format: ShowFormat, frames?: ReadonlySet<string>): string {
  const wf = parseWorkflow(workflow);
  switch (format) {
    case 'skill':
      return renderSkillMd(wf);
    case 'json':
      return JSON.stringify(wf, null, 2) + '\n';
    case 'steps':
      return renderStepsMd(wf, frames ? { frames } : {});
    case 'mermaid':
      return renderMermaid(wf);
  }
}

/** Reads a pack's workflow.json and renders it (CLI `show <slug> --format …`). */
export async function showWorkflow(library: string, slug: string, format: ShowFormat = 'skill'): Promise<string> {
  const dir = packDir(library, slug);
  let wf: WorkflowT;
  try {
    wf = await readWorkflow(library, slug);
  } catch {
    throw new ExportError('no-workflow', `There is no readable workflow “${slug}” in ${lib.workflows(library)}.`, 'Check the name with `visuallearner list`.');
  }
  return renderWorkflow(wf, format, await listPackFrames(dir));
}
