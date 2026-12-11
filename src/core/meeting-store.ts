// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile, mkdtemp } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { z } from 'zod';
import { MeetingNotes, MeetingReview, Transcript, Workflow } from './schemas.ts';
import { parseSubtitles } from './asr/subtitles.ts';
import { renderHandoff } from './export/meeting-handoff.ts';
import { addSuggestions, createMeeting, fromProcessedEvidence } from './meeting-review.ts';
import { hashValue } from './util/fs.ts';
import { withWriteLock } from './util/write-lock.ts';
import { safeName } from '../mcp/safe-fs.ts';
import { checkFolder } from './export/agent-folder.ts';
import { readAgentFolders } from './agent-folders.ts';
import { readProject } from './projects.ts';
import type { HandoffPreview, HandoffTarget, MeetingListEntry, MeetingRoute, ProjectHandoff } from '../shared/meeting.ts';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
async function childDir(parent: string, name: string, create = false): Promise<string> {
  const path = join(parent, name);
  if (create) await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(path)).isDirectory()) throw new Error('A meeting or project folder was replaced by a file or link.');
  return path;
}
async function regularText(path: string, max: number): Promise<string> {
  const st = await lstat(path);
  if (!st.isFile() || st.size > max) throw new Error('Choose a regular file within the supported size.');
  return readFile(path, 'utf8');
}
export async function importMeetingFile(file: string, keepSpeakers: boolean): Promise<MeetingReview> {
  return importMeetingText(basename(file), await regularText(file, 4 * 1024 * 1024), keepSpeakers);
}
export function importMeetingText(file: string, text: string, keepSpeakers: boolean): MeetingReview {
  if (!/\.(vtt|srt)$/i.test(file)) throw new Error('Choose a VTT or SRT transcript.');
  if (typeof text !== 'string' || Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error('Choose a transcript under 4 MiB.');
  const segments = parseSubtitles(text, basename(file));
  return createMeeting(basename(file, extname(file)), {
    source: 'imported',
    model: null,
    segments: keepSpeakers ? segments : segments.map(s => ({ ...s, speaker: null, channel: null }))
  });
}

export async function meetingFromRecording(library: string, id: string, keepSpeakers: boolean): Promise<MeetingReview> {
  const dir = await childDir(await childDir(library, 'recordings'), safeName(id, 'recording'));
  const session = JSON.parse(await regularText(join(dir, 'session.json'), 1024 * 1024));
  if (session.id !== id || session.status !== 'processed') throw new Error('Finish processing the recording before reviewing its transcript.');
  const work = await childDir(dir, '.vl');
  const transcript = Transcript.parse(JSON.parse(await regularText(join(work, 'transcribe.json'), 16 * 1024 * 1024)));
  if (!keepSpeakers) transcript.segments = transcript.segments.map(s => ({ ...s, speaker: null, channel: null }));
  const meeting = createMeeting(session.title, transcript);
  const optional = async (p: string) => {
    const text = await regularText(p, 20 * 1024 * 1024).catch(e => {
      if (missing(e)) return null;
      throw e;
    });
    return text ? JSON.parse(text) : null;
  };
  const graphs = z.object({ workflows: z.array(Workflow) }).safeParse(await optional(join(work, 'assemble.json')));
  const notes = MeetingNotes.safeParse(await optional(join(dir, 'notes.json')));
  return addSuggestions(meeting, fromProcessedEvidence(meeting, graphs.data?.workflows ?? [], notes.data ?? null, id));
}

const REVIEW = 'review.json';
function encodeReview(meeting: MeetingReview): string {
  const text = JSON.stringify(meeting);
  if (Buffer.byteLength(text) > 32 * 1024 * 1024) throw new Error('This review exceeds the local size limit. Split the transcript into smaller files.');
  return text;
}
export async function storeMeeting(library: string, meeting: MeetingReview): Promise<MeetingReview> {
  await mkdir(library, { recursive: true });
  const root = await childDir(library, '.meeting-reviews', true);
  const dir = join(root, z.uuid().parse(meeting.id));
  const staging = await mkdtemp(join(root, '.new-'));
  try {
    await writeFile(join(staging, REVIEW), encodeReview(meeting), { mode: 0o600, flag: 'wx' });
    await rename(staging, dir);
  } finally { await rm(staging, { recursive: true, force: true }); }
  return meeting;
}
export async function meetingDir(library: string, id: string): Promise<string> {
  return childDir(await childDir(library, '.meeting-reviews'), z.uuid().parse(id));
}
async function readAt(dir: string): Promise<MeetingReview> {
  const meeting = MeetingReview.parse(JSON.parse(await regularText(join(dir, REVIEW), 32 * 1024 * 1024)));
  if (meeting.id !== basename(dir) || meeting.revision !== hashValue(meeting.transcript)) {
    throw new Error('The saved transcript changed on disk. Import the authorized source again to start a new revision.');
  }
  return meeting;
}
export async function getMeeting(library: string, id: string): Promise<MeetingReview> { return readAt(await meetingDir(library, id)); }
export async function listMeetings(library: string): Promise<MeetingListEntry[]> {
  const root = await childDir(library, '.meeting-reviews').catch(e => {
    if (missing(e)) return null;
    throw e;
  });
  if (!root) return [];
  const items = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !z.uuid().safeParse(entry.name).success) continue;
    const review = await readAt(join(root, entry.name)).catch(e => {
      if (missing(e)) return null;
      throw e;
    });
    if (!review) continue;
    const { id, title, createdAt } = review;
    items.push({ id, title, createdAt });
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export async function updateMeeting(library: string, id: string, version: number, apply: (current: MeetingReview) => MeetingReview | Promise<MeetingReview>): Promise<MeetingReview> {
  const dir = await meetingDir(library, id);
  return withWriteLock(resolve(dir, '..'), id, async () => {
    const current = await readAt(dir);
    if (current.version !== version) throw new Error('This review changed. Reopen it to see the latest version.');
    const next = MeetingReview.parse({ ...await apply(current), version: current.version + 1 });
    const tmp = join(dir, randomUUID() + '.tmp');
    await writeFile(tmp, encodeReview(next), { mode: 0o600, flag: 'wx' });
    await rename(tmp, join(dir, REVIEW));
    return next;
  });
}
export async function deleteMeeting(library: string, id: string, version: number): Promise<void> {
  const dir = await meetingDir(library, id);
  const tomb = join(resolve(dir, '..'), '.deleted-' + randomUUID());
  await withWriteLock(resolve(dir, '..'), id, async () => {
    if ((await readAt(dir)).version !== version) throw new Error('The meeting changed. Reopen it before deleting.');
    await rename(dir, tomb);
  });
  await rm(tomb, { recursive: true });
}

async function projectDir(library: string, project: string): Promise<string> {
  const dir = await childDir(await childDir(library, 'projects'), safeName(project, 'project'));
  await regularText(join(dir, 'project.json'), 20 * 1024 * 1024);
  if ((await readProject(library, project)).slug !== project) throw new Error('The destination project changed.');
  return dir;
}
const leaf = (name: string) => z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64).parse(name);
async function previewFor(library: string, r: MeetingRoute, meeting: MeetingReview): Promise<HandoffPreview> {
  if (r.version !== meeting.version) throw new Error('This meeting changed. Reopen the review.');
  const item = meeting.items.find(row => row.id === r.item);
  if (!item || item.savedTo || meeting.setAside?.includes(item.id)) throw new Error('Choose a private outcome to review.');
  const project = await projectDir(library, r.project);
  const { name, markdown } = renderHandoff(item);
  const path = join(project, 'handoffs', name, 'SKILL.md');
  const projectIdentity = (await readProject(library, r.project)).createdAt;
  return {
    path,
    markdown,
    name,
    token: hashValue([projectIdentity, meeting.id, meeting.version, meeting.revision, item.id, path, markdown])
  };
}
export async function previewHandoff(library: string, route: MeetingRoute): Promise<HandoffPreview> {
  return previewFor(library, route, await getMeeting(library, route.id));
}

/** An immutable, single-file skill. A retry may reuse exactly the same bytes. Never adopt a folder of other files. */
const RECEIPT = '.approved.sha256';
async function putSkill(root: string, name: string, markdown: string, projectCopy = false) {
  const destination = join(root, leaf(name));
  await withWriteLock(root, name, async () => {
    if (await lstat(destination).then(() => true, e => {
      if (missing(e)) return false;
      throw e;
    })) {
      const dir = await childDir(root, name);
      const entries = await readdir(dir);
      const expected = projectCopy ? ['SKILL.md', RECEIPT] : ['SKILL.md'];
      if (entries.length === expected.length && expected.every(file => entries.includes(file)) &&
        await regularText(join(dir, 'SKILL.md'), 512000) === markdown &&
        (!projectCopy || await regularText(join(dir, RECEIPT), 256) === hashValue(markdown))) return;
      throw new Error('A different skill already exists at this destination. Its files were preserved.');
    }
    const tmp = await mkdtemp(join(root, '.handoff-'));
    try {
      await writeFile(join(tmp, 'SKILL.md'), markdown, { flag: 'wx', mode: 0o600 });
      if (projectCopy) await writeFile(join(tmp, RECEIPT), hashValue(markdown), { flag: 'wx', mode: 0o600 });
      await rename(tmp, destination);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });
}
export async function approveHandoff(library: string, route: MeetingRoute, token: string): Promise<MeetingReview> {
  return updateMeeting(library, route.id, route.version, async meeting => {
    const preview = await previewFor(library, route, meeting);
    if (token !== preview.token) throw new Error('Preview the current wording and destination before approving.');
    const root = await childDir(await projectDir(library, route.project), 'handoffs', true);
    await putSkill(root, preview.name, preview.markdown, true);
    return { ...meeting, items: meeting.items.map(item => item.id === route.item ? { ...item, savedTo: route.project } : item) };
  });
}

export async function listHandoffs(library: string, project: string): Promise<ProjectHandoff[]> {
  const dir = await projectDir(library, project);
  const root = await childDir(dir, 'handoffs').catch(e => {
    if (missing(e)) return null;
    throw e;
  });
  const out = [];
  for (const e of root ? await readdir(root, { withFileTypes: true }) : []) {
    if (!e.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(e.name)) continue;
    const stamped = await lstat(join(root!, e.name, RECEIPT)).catch(err => {
      if (missing(err)) return null;
      throw err;
    });
    if (!stamped?.isFile()) continue;
    const md = await regularText(join(root!, e.name, 'SKILL.md'), 512000);
    out.push({ name: e.name, title: /^# (.+)$/m.exec(md)?.[1] ?? e.name });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}
export async function getProjectHandoff(library: string, project: string, name: string): Promise<HandoffPreview> {
  const root = await childDir(await projectDir(library, project), 'handoffs');
  const path = join(await childDir(root, leaf(name)), 'SKILL.md');
  const markdown = await regularText(path, 512000);
  if (await regularText(join(root, name, RECEIPT), 256) !== hashValue(markdown)) throw new Error('The approved project file changed on disk. Review the new wording before sharing it.');
  return { name, markdown, path, token: hashValue([path, markdown]) };
}
export async function copyHandoff(library: string, project: string, name: string, target: HandoffTarget, token?: string): Promise<HandoffPreview> {
  const { path: source, markdown } = await getProjectHandoff(library, project, name);
  const agent = z.enum(['claude', 'agents']).parse(target.agent);
  const folder = (await readAgentFolders(library, project)).find(f => f.path === target.folder && f.options[agent]);
  if (!folder) throw new Error('Choose an enabled agent in a folder linked to this project.');
  const base = await checkFolder(folder.path);
  const path = join(base.real, '.' + agent, 'skills', name, 'SKILL.md');
  const preview = { name, markdown, path, token: hashValue([project, source, path, markdown]) };
  if (token !== undefined) {
    if (token !== preview.token) throw new Error('The file or destination changed. Open its preview again.');
    const skills = await childDir(await childDir(base.real, '.' + agent, true), 'skills', true);
    await putSkill(skills, name, markdown);
  }
  return preview;
}
