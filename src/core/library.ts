// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The library: plain folders under ~/Documents/VisualLearner — recordings/<id>/ and workflows/<slug>/.
import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { lib, rec } from './paths.ts';
import {
  SESSION_SCHEMA,
  Session,
  TimelineEvent,
  Workflow,
  type Session as SessionT,
  type TimelineEvent as TimelineEventT,
  type Workflow as WorkflowT,
} from './schemas.ts';
import { redactDeep } from './secrets.ts';
import { ensureDir, readJson, readJsonl, slugify, writeJson } from './util/fs.ts';

export interface RecordingEntry {
  id: string;
  dir: string;
  session: SessionT;
}

export interface WorkflowEntry {
  slug: string;
  dir: string;
  workflow: WorkflowT;
}

export function newRecordingId(title = '', date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  const slug = slugify(title, 40);
  return title.trim() && slug !== 'workflow' ? `${stamp}-${slug}` : stamp;
}

export function blankSession(id: string, title: string, init: Partial<SessionT> = {}): SessionT {
  return {
    schema: SESSION_SCHEMA,
    id,
    title,
    notes: '',
    createdAt: new Date().toISOString(),
    recordedAt: null,
    source: 'live',
    link: null,
    project: null,
    display: null,
    media: { file: 'recording.webm', durationSec: null, width: null, height: null, fps: null, mediaStartedAt: null, hasAudio: false },
    audioLayout: 'none',
    audioCheck: null,
    idleEnding: null,
    participants: [],
    transcript: null,
    capture: null,
    meetingConsent: false,
    status: 'recorded',
    warnings: [],
    workflows: [],
    lastRun: null,
    ...init,
  };
}

export async function createRecording(library: string, title: string, init: Partial<SessionT> = {}): Promise<RecordingEntry> {
  let id = newRecordingId(title);
  for (let i = 2; existsSync(lib.recording(library, id)); i++) id = `${newRecordingId(title)}-${i}`;
  const dir = await ensureDir(lib.recording(library, id));
  await ensureDir(rec.work(dir));
  const session = blankSession(id, title, init);
  await writeSession(dir, session);
  return { id, dir, session };
}

export async function readSession(dir: string): Promise<SessionT> {
  return Session.parse(await readJson(rec.session(dir)));
}

export async function writeSession(dir: string, session: SessionT): Promise<void> {
  await writeJson(rec.session(dir), Session.parse(session));
}

/** Read-modify-write; the updater may mutate the session in place or return a new one. */
export async function updateSession(dir: string, update: (s: SessionT) => SessionT | void): Promise<SessionT> {
  const s = await readSession(dir);
  const next = update(s) ?? s;
  await writeSession(dir, next);
  return next;
}

export async function listRecordings(library: string): Promise<RecordingEntry[]> {
  const root = lib.recordings(library);
  if (!existsSync(root)) return [];
  const out: RecordingEntry[] = [];
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    const dir = join(root, d.name);
    try {
      out.push({ id: d.name, dir, session: await readSession(dir) });
    } catch {
      // not a recording folder (or a damaged session.json)
    }
  }
  return out.sort((a, b) => b.session.createdAt.localeCompare(a.session.createdAt));
}

export function recordingDir(library: string, id: string): string {
  return lib.recording(library, id);
}

export async function readTimeline(dir: string): Promise<TimelineEventT[]> {
  const rows = await readJsonl(rec.timeline(dir));
  const out: TimelineEventT[] = [];
  for (const r of rows) {
    const p = TimelineEvent.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out.sort((a, b) => a.t - b.t);
}

export async function listWorkflows(library: string): Promise<WorkflowEntry[]> {
  const root = lib.workflows(library);
  if (!existsSync(root)) return [];
  const out: WorkflowEntry[] = [];
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    const dir = join(root, d.name);
    try {
      out.push({ slug: d.name, dir, workflow: Workflow.parse(await readJson(join(dir, 'workflow.json'))) });
    } catch {
      // not a pack
    }
  }
  return out.sort((a, b) => b.workflow.updatedAt.localeCompare(a.workflow.updatedAt));
}

export function workflowDir(library: string, slug: string): string {
  return lib.workflow(library, slug);
}

export async function readWorkflow(library: string, slug: string): Promise<WorkflowT> {
  return Workflow.parse(await readJson(join(lib.workflow(library, slug), 'workflow.json')));
}

export async function writeWorkflowJson(library: string, wf: WorkflowT): Promise<void> {
  await writeJson(join(lib.workflow(library, wf.slug), 'workflow.json'), Workflow.parse(redactDeep(wf)));
}

/** A slug for a new workflow that does not collide with an existing pack. */
export function uniqueSlug(library: string, title: string, taken: ReadonlySet<string> = new Set()): string {
  const base = slugify(title, 56);
  let slug = base;
  for (let i = 2; existsSync(lib.workflow(library, slug)) || taken.has(slug); i++) slug = `${base}-${i}`;
  return slug;
}

export async function deleteRecording(library: string, id: string): Promise<void> {
  if (!id || id.includes('/') || id.includes('\\') || id.startsWith('.')) throw new Error(`Invalid recording id: ${id}`);
  await rm(lib.recording(library, id), { recursive: true, force: true });
}

export async function deleteWorkflow(library: string, slug: string): Promise<void> {
  if (!slug || slug.includes('/') || slug.includes('\\') || slug.startsWith('.')) throw new Error(`Invalid workflow: ${slug}`);
  await rm(lib.workflow(library, slug), { recursive: true, force: true });
}
