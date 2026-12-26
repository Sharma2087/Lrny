// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Agent submissions stay out of project.json until the owner chooses an item.
// Serialize with project changes. A repeated accept after a crash is idempotent.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { addLearning, currentStep, guideSteps, Intake, RunLesson, RunReport, sameStep } from './project-learning.ts';
import { projectRecordingIds, withProjectWrite, writeProject } from './projects.ts';
import { Project } from './schemas.ts';
import { writeFileAtomic } from './util/fs.ts';
import { loadPack, openLibrary, safeName, type LibraryFs } from '../mcp/safe-fs.ts';

const MAX = 100;
const inboxSchema = z.array(RunReport).max(MAX);
const inboxPath = (fs: LibraryFs, slug: string) => join(fs.root, 'projects', safeName(slug), 'learning-inbox.json');
async function readInbox(fs: LibraryFs, slug: string) {
  await fs.resolve('projects', safeName(slug));
  const file = inboxPath(fs, slug);
  const st = await lstat(file).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; return null; });
  if (!st) return [];
  if (!st.isFile() || st.nlink !== 1 || st.size > 2_000_000) throw new Error('Invalid project inbox.');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.ino !== st.ino || actual.dev !== st.dev || actual.nlink !== 1 || actual.size !== st.size) throw new Error('Project inbox changed.');
    // Limit the read even if another process grows the file after stat.
    const bytes = Buffer.alloc(st.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== st.size) throw new Error('Project inbox changed.');
    return inboxSchema.parse(JSON.parse(bytes.toString('utf8', 0, offset)));
  } finally { await handle.close(); }
}

export async function inboxForReview(root: string, slug: string) {
  try { return await readInbox(await openLibrary(root), slug); }
  catch { return null; } // A damaged inbox must not prevent a project from opening.
}

async function checkedProject(fs: LibraryFs, slug: string) {
  const p = Project.parse(JSON.parse(await fs.readText('projects', safeName(slug), 'project.json')));
  if (p.slug !== slug) throw new Error('Project changed. Reopen the project.');
  return p;
}

async function checkedSteps(fs: LibraryFs, slug: string, workflows: string[]) {
  const packs = await Promise.all([...new Set(workflows)].map(id => loadPack(fs, id)));
  const ids = await projectRecordingIds(fs.root, slug, packs.flatMap(w => w.sources.map(s => s.recordingId)));
  return guideSteps(packs, ids);
}

async function writeInbox(fs: LibraryFs, slug: string, reports: RunReport[]) {
  await fs.resolve('projects', safeName(slug));
  await writeFileAtomic(inboxPath(fs, slug), JSON.stringify(inboxSchema.parse(reports)), 0o600);
}

export async function reportSuccess(root: string, slug: string, data: RunLesson) {
  const fs = await openLibrary(root);
  const run = RunLesson.parse(data);
  await fs.resolve('projects', safeName(slug), 'project.json');
  await withProjectWrite(fs.root, slug, async () => {
    await checkedProject(fs, slug);
    currentStep(await checkedSteps(fs, slug, [run.step.workflow]), run.step);
    const items = await readInbox(fs, slug);
    if (items.some(r => sameStep(r.step, run.step) && r.lesson === run.lesson && r.observation === run.observation)) return;
    if (items.length >= MAX) throw new Error('Review outstanding reports in Lrny before submitting another.');
    await writeInbox(fs, slug, [...items, { ...run, id: randomUUID(), at: new Date().toISOString() }]);
  });
}

export async function saveIntake(root: string, slug: string, createdAt: string, data: Intake) {
  const fs = await openLibrary(root);
  const request = Intake.safeParse(data);
  if (!request.success) throw new Error('Check the selected text and step, then try again.');
  const input = request.data;
  await fs.resolve('projects', safeName(slug), 'project.json');
  return withProjectWrite(fs.root, slug, async () => {
    const p = await checkedProject(fs, slug);
    if (p.createdAt !== createdAt) throw new Error('Reopen the current project.');
    // Resolve the IDs inside the write lock so another import cannot enter this review.
    const added = (next: Project) => next.facts.slice(p.facts.length).map(f => f.id);
    if (input.type === 'report') {
      const items = await readInbox(fs, slug);
      const report = items.find(r => r.id === input.report.id);
      if (!report || JSON.stringify(report) !== JSON.stringify(input.report)) throw new Error('This report changed or was already reviewed. Refresh the project.');
      let next = p;
      if (input.action === 'accept') {
        const steps = await checkedSteps(fs, slug, [report.step.workflow]);
        next = addLearning(p, steps, { type: 'run', run: report });
        if (next !== p) await writeProject(fs.root, next);
      }
      await writeInbox(fs, slug, items.filter(r => r.id !== report.id));
      return added(next);
    }
    const refs = input.type === 'run' ? [input.run.step.workflow] : input.notes.flatMap(n => n.step ? [n.step.workflow] : []);
    const next = addLearning(p, await checkedSteps(fs, slug, refs), input);
    if (next !== p) await writeProject(fs.root, next);
    return added(next);
  });
}
