// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The code folders a project is saved into, so the agents that work there (Claude Code, Codex, Cursor, …) find its
// approved workflows and knowledge as skills. The links live next to the project, in projects/<slug>/agent-folders.json,
// apart from project.json: they are this computer's paths and what this installation wrote there, not knowledge.
// What gets written, and how carefully, is in export/agent-folder.ts.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { knowledgeSkillName } from '../shared/slug.ts';
import { workspaceStarters, workspaceStarterPrompt, workflowSourcesInProject, scopeProjectEvidence } from '../shared/project-scope.ts';
import { guideLines, guideSteps } from './project-learning.ts';
import { projectServiceLines } from './export/service-access.ts';
import { DEFAULT_AGENT_FOLDER_OPTIONS, checkFolder, verifyFolderSkill, renderKnowledgeSkill, syncAgentFolder, unsyncAgentFolder, type AgentFolderOptions } from './export/agent-folder.ts';
import { listRecordings, listWorkflows } from './library.ts';
import { listProjects, projectDir, projectRecordingIds, projectWorkflows, readProject } from './projects.ts';
import { readJsonIfExists, writeJson } from './util/fs.ts';

export const AGENT_FOLDERS_FILE = 'agent-folders.json';
const SCHEMA = 'visuallearner/agent-folders@1';

const Link = z.object({
  path: z.string(),
  options: z.object({ claude: z.boolean(), agents: z.boolean(), memory: z.boolean(), screenshots: z.boolean() }),
  /** Folder-relative paths this installation wrote there last time: only these are ever removed. */
  written: z.array(z.string()),
  syncedAt: z.string().nullable(),
  counts: z.object({ workflows: z.number(), knowledge: z.number(), memory: z.number() }),
  skipped: z.array(z.object({ what: z.string(), reason: z.string() })),
  /** Why the last sync failed (the folder is gone, not writable…), or null. */
  error: z.string().nullable(),
});
export type AgentFolderLink = z.infer<typeof Link>;
const File = z.object({ schema: z.literal(SCHEMA), folders: z.array(Link) });

const file = (library: string, slug: string) => join(projectDir(library, slug), AGENT_FOLDERS_FILE);

/** Only the known switches, and only true or false: anything else would spoil the links file for every folder. */
function cleanOptions(options: Partial<AgentFolderOptions> | null | undefined): Partial<AgentFolderOptions> {
  const out: Partial<AgentFolderOptions> = {};
  for (const key of ['claude', 'agents', 'memory', 'screenshots'] as const) {
    const v = (options as Record<string, unknown> | null | undefined)?.[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

export async function readAgentFolders(library: string, slug: string): Promise<AgentFolderLink[]> {
  const p = File.safeParse(await readJsonIfExists(file(library, slug)));
  return p.success ? p.data.folders : [];
}

async function save(library: string, slug: string, folders: AgentFolderLink[]): Promise<AgentFolderLink[]> {
  await writeJson(file(library, slug), { schema: SCHEMA, folders } satisfies z.infer<typeof File>);
  return folders;
}

/** Re-resolve the UI selection against the linked folder, reviewed sources and the files on disk. */
export async function getWorkspaceStarter(library: string, slug: string, folder: string, path: string, syncedAt: string): Promise<string> {
  const stale = new Error('The selected skill or its project knowledge changed or could not be verified. Choose Sync now and review skipped items before copying.');
  const link = (await readAgentFolders(library, slug)).find(l => l.path === folder);
  if (!link || !syncedAt || link.syncedAt !== syncedAt) throw stale;
  const [base, project, ids, entries] = await Promise.all([checkFolder(link.path), readProject(library, slug), projectRecordingIds(library, slug), listWorkflows(library)]);
  const workflows = entries.map(entry => entry.workflow).filter(w => w.status === 'approved' && workflowSourcesInProject(w, ids));
  const choice = workspaceStarters(link, slug, workflows).flatMap(r => r.choices).find(c => (c.workflow ?? c.knowledge) === path);
  if (!choice) throw stale;
  try {
    if (choice.workflow) {
      const workflow = workflows.find(w => w.slug === choice.slug)!;
      await verifyFolderSkill(base, choice.workflow, slug, 'workflow', choice.slug, workflow.version);
    }
    if (choice.knowledge) {
      const dir = await verifyFolderSkill(base, choice.knowledge, slug, 'knowledge', knowledgeSkillName(slug), 1);
      const current = renderKnowledgeSkill(scopeProjectEvidence(project, ids), new Date(syncedAt), projectServiceLines(workflows), guideLines(guideSteps(workflows, ids), project.facts));
      if (!current || await readFile(join(dir, 'SKILL.md'), 'utf8') !== current.skill
        || await readFile(join(dir, 'references', 'KNOWLEDGE.md'), 'utf8') !== current.knowledge
        || (current.guide && await readFile(join(dir, 'references', 'GUIDE.md'), 'utf8') !== current.guide)) throw stale;
    }
  } catch {
    throw stale;
  }
  return workspaceStarterPrompt(choice);
}

/** One folder's sync; a failure is recorded on the link instead of thrown, and leaves what was written before on file. */
async function syncOne(library: string, slug: string, link: AgentFolderLink, now: Date, home?: string): Promise<AgentFolderLink> {
  try {
    const [project, recs, wfs] = await Promise.all([readProject(library, slug), listRecordings(library), listWorkflows(library)]);
    const r = await syncAgentFolder({
      library,
      project,
      workflows: projectWorkflows(wfs, recs, slug).map((w) => w.workflow),
      folder: link.path,
      options: link.options,
      now,
      home,
      previouslyWritten: link.written,
    });
    const count = (kind: 'workflow' | 'knowledge' | 'memory') => new Set(r.written.filter((w) => w.kind === kind).map((w) => (kind === 'memory' ? w.rel : w.slug))).size;
    return { ...link, written: r.writtenRel, syncedAt: now.toISOString(), counts: { workflows: count('workflow'), knowledge: count('knowledge'), memory: count('memory') }, skipped: r.skipped, error: null };
  } catch (err) {
    return { ...link, error: (err as Error).message };
  }
}

/**
 * Links a folder to the project (or changes its options) and syncs it. A folder that can't be used at all (missing,
 * not a folder, the home folder itself) is refused with the reason and not linked.
 */
export async function linkAgentFolder(library: string, slug: string, folder: string, options: Partial<AgentFolderOptions> = {}, opts: { now?: Date; home?: string } = {}): Promise<AgentFolderLink[]> {
  const links = await readAgentFolders(library, slug);
  const existing = links.find((l) => l.path === folder);
  const wanted = cleanOptions(options);
  const link: AgentFolderLink = existing
    ? { ...existing, options: { ...existing.options, ...wanted } }
    : { path: folder, options: { ...DEFAULT_AGENT_FOLDER_OPTIONS, ...wanted }, written: [], syncedAt: null, counts: { workflows: 0, knowledge: 0, memory: 0 }, skipped: [], error: null };
  const synced = await syncOne(library, slug, link, opts.now ?? new Date(), opts.home);
  if (!existing && synced.error) throw new Error(synced.error);
  return save(library, slug, existing ? links.map((l) => (l.path === folder ? synced : l)) : [...links, synced]);
}

/** Writes the project's approved workflows and knowledge into every linked folder (or one). */
export async function syncAgentFolders(library: string, slug: string, opts: { only?: string; now?: Date; home?: string } = {}): Promise<AgentFolderLink[]> {
  const links = await readAgentFolders(library, slug);
  if (!links.length) return links;
  const out: AgentFolderLink[] = [];
  for (const l of links) out.push(opts.only && l.path !== opts.only ? l : await syncOne(library, slug, l, opts.now ?? new Date(), opts.home));
  return save(library, slug, out);
}

/**
 * Removes what this installation wrote in the folder for this project, then forgets the link. A folder that is gone
 * has nothing left to remove; one that is there but can't be cleaned stays linked, with the reason, so what was
 * written is not forgotten.
 */
export async function unlinkAgentFolder(library: string, slug: string, folder: string, opts: { home?: string } = {}): Promise<AgentFolderLink[]> {
  const links = await readAgentFolders(library, slug);
  const link = links.find((l) => l.path === folder);
  if (!link) return links;
  if (existsSync(folder)) {
    try {
      await unsyncAgentFolder(slug, folder, link.written, opts);
    } catch (err) {
      await save(library, slug, links.map((l) => (l.path === folder ? { ...l, error: (err as Error).message } : l)));
      throw err;
    }
  }
  return save(library, slug, links.filter((l) => l.path !== folder));
}

/**
 * Before a project is deleted: what it saved into its linked folders is removed, since nothing would keep it up to
 * date afterwards. Best effort: a folder that can't be reached is left as it is.
 */
export async function unlinkAllAgentFolders(library: string, slug: string, opts: { home?: string } = {}): Promise<void> {
  for (const link of await readAgentFolders(library, slug)) await unlinkAgentFolder(library, slug, link.path, opts).catch(() => undefined);
}

/** After an approval or an answer anywhere in the library: every project that has linked folders is synced again. */
export async function syncLinkedProjects(library: string, opts: { now?: Date; home?: string } = {}): Promise<number> {
  let synced = 0;
  for (const p of await listProjects(library)) {
    const links = await readAgentFolders(library, p.slug);
    if (!links.length) continue;
    await syncAgentFolders(library, p.slug, opts);
    synced += links.length;
  }
  return synced;
}
