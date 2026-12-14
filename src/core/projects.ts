// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Projects: projects/<slug>/project.json (the facts, their versions, sources and flags) plus KNOWLEDGE.md, the approved
// facts for agents. Recordings point at their project (session.project); a project's workflows are the ones made from
// its recordings.
import { existsSync } from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafeSegment } from './export/common.ts';
import { renderProjectKnowledgeMd } from './export/project.ts';
import { listRecordings, readSession, writeSession, type RecordingEntry, type WorkflowEntry } from './library.ts';
import { withRecordingWrite } from './recording-write.ts';
import { lib } from './paths.ts';
import { PROJECT_SCHEMA, Project, type Project as ProjectT } from './schemas.ts';
import { withWriteLock } from './util/write-lock.ts';
import { ensureDir, readJson, sha256, slugify, writeFileAtomic, writeJson } from './util/fs.ts';

export const PROJECT_FILES = { json: 'project.json', knowledge: 'KNOWLEDGE.md' } as const;

export interface ProjectEntry {
  slug: string;
  dir: string;
  project: ProjectT;
}

function checkSlug(slug: string): string {
  if (!slug || slug.includes('/') || slug.includes('\\') || slug.startsWith('.')) throw new Error(`“${slug}” is not a valid project.`);
  return slug;
}

export function projectDir(library: string, slug: string): string {
  return lib.project(library, checkSlug(slug));
}

export async function readProject(library: string, slug: string): Promise<ProjectT> {
  const file = join(projectDir(library, slug), PROJECT_FILES.json);
  if (!existsSync(file)) throw new Error(`There is no project “${slug}”. It may have been deleted; reload the library.`);
  return Project.parse(await readJson(file));
}

/** Validates and writes project.json, and rewrites KNOWLEDGE.md from it. */
export async function writeProject(library: string, project: ProjectT): Promise<ProjectT> {
  const p = Project.parse(project);
  const dir = await ensureDir(projectDir(library, p.slug));
  await writeJson(join(dir, PROJECT_FILES.json), p);
  await writeFileAtomic(join(dir, PROJECT_FILES.knowledge), renderProjectKnowledgeMd(p));
  return p;
}

/** Hold only while committing changes. Never hold a project lock across a model call.
 * The parent lock survives a deletion. Always acquire the project before a recording. */
export async function withProjectWrite<T>(library: string, slug: string, apply: () => Promise<T>): Promise<T> {
  const dir = projectDir(library, slug);
  const root = lib.projects(library);
  const key = sha256(slug.normalize('NFC').toLowerCase()).slice(0, 32);
  if (!(await lstat(root)).isDirectory()) throw new Error('Check the project library folder.');
  return withWriteLock(root, 'project-' + key, async () => {
    if (!(await lstat(dir)).isDirectory()) throw new Error('The project must be a regular folder in the library.');
    return apply();
  });
}

/** Read-modify-write. */
export async function updateProject(library: string, slug: string, update: (p: ProjectT) => ProjectT): Promise<ProjectT> {
  return withProjectWrite(library, slug, async () => {
    const next = update(await readProject(library, slug));
    if (next.slug !== slug) throw new Error('The destination project changed. Reopen the project.');
    return writeProject(library, next);
  });
}

export async function createProject(library: string, title: string, description = '', now = new Date()): Promise<ProjectT> {
  const name = title.trim();
  if (!name) throw new Error('Give the project a name.');
  return withWriteLock(await ensureDir(lib.projects(library)), 'new-project', () => createUnique(library, name, description, now));
}

async function createUnique(library: string, name: string, description: string, now: Date) {
  const base = slugify(name, 48);
  let slug = base;
  for (let i = 2; existsSync(lib.project(library, slug)); i++) slug = `${base}-${i}`;
  const at = now.toISOString();
  return writeProject(library, { schema: PROJECT_SCHEMA, slug, title: name, description: description.trim(), createdAt: at, updatedAt: at, facts: [], merged: [] });
}

export async function listProjects(library: string): Promise<ProjectEntry[]> {
  const root = lib.projects(library);
  if (!existsSync(root)) return [];
  const out: ProjectEntry[] = [];
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    try {
      out.push({ slug: d.name, dir: join(root, d.name), project: Project.parse(await readJson(join(root, d.name, PROJECT_FILES.json))) });
    } catch {
      // not a project folder
    }
  }
  return out.sort((a, b) => a.project.title.localeCompare(b.project.title));
}

/** Deletes the project folder; its recordings stay, unfiled. */
export async function deleteProject(library: string, slug: string): Promise<void> {
  return withProjectWrite(library, slug, () => removeProject(library, slug));
}

async function removeProject(library: string, slug: string) {
  const dir = projectDir(library, slug);
  for (const r of await listRecordings(library)) {
    if (r.session.project !== slug) continue;
    await withRecordingWrite(r.dir, async () => {
      const session = await readSession(r.dir);
      if (session.project === slug) await writeSession(r.dir, { ...session, project: null });
    });
  }
  await rm(dir, { recursive: true, force: true });
}

export function projectRecordings(recordings: readonly RecordingEntry[], slug: string): RecordingEntry[] {
  return recordings.filter((r) => r.session.project === slug);
}

/** Current assignment for publication, from regular session files under the real recordings directory. */
export async function projectRecordingIds(library: string, slug: string, candidates?: Iterable<string>): Promise<Set<string>> {
  const root = lib.recordings(library);
  const ids = new Set<string>();
  if (!(await lstat(root).catch(() => null))?.isDirectory()) return ids;
  const names = candidates ?? (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  for (const id of new Set(names)) {
    if (!isSafeSegment(id)) continue;
    const dir = join(root, id);
    if (!(await lstat(dir).catch(() => null))?.isDirectory() || !(await lstat(join(dir, 'session.json')).catch(() => null))?.isFile()) continue;
    const session = await readSession(dir).catch(() => null);
    if (session?.id === id && session.project === slug) ids.add(id);
  }
  return ids;
}

/** Workflows made from any of the project's recordings. */
export function projectWorkflows(workflows: readonly WorkflowEntry[], recordings: readonly RecordingEntry[], slug: string): WorkflowEntry[] {
  const ids = new Set(projectRecordings(recordings, slug).map((r) => r.id));
  return workflows.filter((w) => w.workflow.sources.some((s) => ids.has(s.recordingId)));
}

/** The project of the recordings a workflow came from (the first one filed under a project). */
export function workflowProject(workflow: WorkflowEntry['workflow'], recordings: readonly RecordingEntry[]): string | null {
  for (const s of workflow.sources) {
    const r = recordings.find((x) => x.id === s.recordingId);
    if (r?.session.project) return r.session.project;
  }
  return null;
}

const TITLE_STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'how', 'your', 'from', 'into', 'up']);
const titleWords = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !TITLE_STOP.has(w)));

/**
 * Workflows of the same project that a new workflow may be another recording of: not from this recording, sharing at
 * least two title words (or all of a short title's), best first. The model then decides whether it is the same task.
 */
export function mergeCandidates(project: readonly WorkflowEntry[], recordingId: string, title: string, limit = 3): string[] {
  const mine = titleWords(title);
  return project
    .filter((w) => !w.workflow.sources.some((s) => s.recordingId === recordingId))
    .map((w) => {
      const theirs = titleWords(w.workflow.title);
      const shared = [...mine].filter((x) => theirs.has(x)).length;
      return { slug: w.slug, shared, enough: shared >= Math.min(2, mine.size, theirs.size) && shared > 0 };
    })
    .filter((c) => c.enough)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, limit)
    .map((c) => c.slug);
}
