// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Installs packs into agent skill folders (~/.claude/skills, $CODEX_HOME/skills, ~/.agents/skills). Every install
// carries a .visuallearner.json marker; folders without our marker are hand-written skills and are never touched.
import { existsSync } from 'node:fs';
import { copyFile, lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readWorkflow } from '../library.ts';
import { lib, skillRoots } from '../paths.ts';
import { InstallTarget, type Workflow } from '../schemas.ts';
import { MARKER_FILE, publishSkill, removeManagedSkill } from './managed-skill.ts';
export { MARKER_FILE };
import { writeApprovedInstructions } from './approved-files.ts';
import { isSafeSegment } from './common.ts';
import { ExportError } from './errors.ts';
import { skillName } from './sanitize.ts';
import { ROUTER_SLUG, writeRouterSkill } from './index-files.ts';
import { PACK_FILES, packDir } from './pack.ts';

export type Target = 'claude' | 'codex' | 'agents';
export const INSTALL_TARGETS: readonly Target[] = ['claude', 'codex', 'agents'];
export const TARGET_LABEL: Record<Target, string> = { claude: 'Claude Code', codex: 'Legacy Codex folder', agents: 'Codex & compatible agents' };

export interface InstallMarker {
  tool: 'visuallearner';
  kind: 'workflow' | 'router';
  slug: string;
  version: number;
  status: 'draft' | 'approved';
  installedAt: string;
  library: string;
  /** The pack folder this copy came from. */
  source: string;
}

export interface InstallResult {
  target: Target;
  dir: string;
}

export interface Skipped {
  target: Target;
  reason: string;
}

export interface InstallOptions {
  env?: NodeJS.ProcessEnv;
}

type FolderState = { state: 'absent' } | { state: 'ours'; marker: InstallMarker } | { state: 'foreign' };

export function targetRoot(target: Target, env: NodeJS.ProcessEnv = process.env): string {
  return skillRoots(env)[target];
}

export function installDir(target: Target, slug: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(targetRoot(target, env), slug);
}

function checkTargets(targets: readonly string[]): Target[] {
  const out: Target[] = [];
  for (const t of targets) {
    if (!InstallTarget.safeParse(t).success) {
      throw new ExportError('invalid-target', `“${t}” is not an agent Lrny can install to.`, 'Use claude, codex or agents.');
    }
    if (!out.includes(t as Target)) out.push(t as Target);
  }
  return out;
}

function checkSlug(slug: string): void {
  if (!isSafeSegment(slug)) {
    throw new ExportError('invalid-slug', `“${slug}” is not a valid workflow name.`, 'Use lowercase letters, digits and hyphens only.');
  }
}

export async function readMarker(dir: string): Promise<InstallMarker | null> {
  try {
    const file = join(dir, MARKER_FILE);
    if (!(await lstat(file)).isFile()) return null;
    const m = JSON.parse(await readFile(file, 'utf8')) as Partial<InstallMarker>;
    if (m.tool !== 'visuallearner' || typeof m.slug !== 'string') return null;
    return {
      tool: 'visuallearner',
      kind: m.kind === 'router' ? 'router' : 'workflow',
      slug: m.slug,
      version: typeof m.version === 'number' ? m.version : 0,
      status: m.status === 'approved' ? 'approved' : 'draft',
      installedAt: typeof m.installedAt === 'string' ? m.installedAt : '',
      library: typeof m.library === 'string' ? m.library : '',
      source: typeof m.source === 'string' ? m.source : '',
    };
  } catch {
    return null;
  }
}

async function folderState(dir: string, slug: string): Promise<FolderState> {
  for (const part of [dirname(dirname(dir)), dirname(dir)]) {
    const st = await lstat(part).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
    if (st && !st.isDirectory()) return { state: 'foreign' };
  }
  let st;
  try {
    st = await lstat(dir);
  } catch {
    return { state: 'absent' };
  }
  if (!st.isDirectory()) return { state: 'foreign' };
  const marker = await readMarker(dir);
  return marker && marker.slug === slug ? { state: 'ours', marker } : { state: 'foreign' };
}

function conflictError(dir: string): ExportError {
  return new ExportError(
    'conflict',
    `${dir} already exists and was not installed by Lrny (it has no ${MARKER_FILE}).`,
    'Lrny never changes hand-written skills: move or rename that folder yourself, or rename this workflow, then install again.',
  );
}

async function placeCopy(src: string, dest: string, marker: InstallMarker): Promise<void> {
  if (marker.kind === 'router') {
    return publishSkill(dest, marker, dir => copyFile(join(src, PACK_FILES.skill), join(dir, PACK_FILES.skill)));
  }
  const live = await readWorkflow(marker.library, marker.slug);
  if (live.slug !== marker.slug || live.status !== 'approved' || live.version !== marker.version) {
    throw new ExportError('conflict', 'The workflow changed before installation.', 'Review its current version and add it again.');
  }
  await publishSkill(dest, marker, dir => writeApprovedInstructions(marker.library, live, dir, PACK_FILES.skill, true), async () => {
    const latest = await readWorkflow(marker.library, marker.slug);
    if (JSON.stringify(latest) !== JSON.stringify(live)) throw new ExportError('conflict', 'The workflow changed during installation.', 'Review the current version and add it again.');
  });
}

async function loadWorkflow(library: string, slug: string): Promise<Workflow> {
  checkSlug(slug);
  if (slug === ROUTER_SLUG) {
    throw new ExportError('invalid-slug', `“${slug}” is reserved for the router skill.`, 'Rename this workflow.');
  }
  try {
    return await readWorkflow(library, slug);
  } catch {
    throw new ExportError('no-workflow', `There is no readable workflow “${slug}” in ${lib.workflows(library)}.`, 'Check the name with `visuallearner list`, or process the recording again.');
  }
}

function markerFor(library: string, wf: Workflow): InstallMarker {
  return {
    tool: 'visuallearner',
    kind: 'workflow',
    slug: wf.slug,
    version: wf.version,
    status: wf.status,
    installedAt: new Date().toISOString(),
    library,
    source: packDir(library, wf.slug),
  };
}

async function copyWorkflow(library: string, wf: Workflow, targets: readonly Target[], env: NodeJS.ProcessEnv): Promise<InstallResult[]> {
  if (skillName(wf.slug) !== wf.slug) throw new ExportError('invalid-slug', 'The workflow name does not match the agent skill format.', 'Use a lowercase, hyphen-separated name of up to 64 characters.');
  const src = packDir(library, wf.slug);
  if (!existsSync(join(src, PACK_FILES.skill))) {
    throw new ExportError('not-exported', `The pack for “${wf.title}” has no ${PACK_FILES.skill}.`, 'Export it again (open it in Lrny and save, or run `visuallearner process` on its recording).');
  }
  const out: InstallResult[] = [];
  for (const target of targets) {
    const dest = installDir(target, wf.slug, env);
    await placeCopy(src, dest, markerFor(library, wf));
    out.push({ target, dir: dest });
  }
  return out;
}

/** Installs a pack into each target. Requires approval. A hand-written folder of the same name is never replaced. */
export async function installWorkflow(library: string, slug: string, targets: readonly string[], opts: InstallOptions = {}): Promise<InstallResult[]> {
  const env = opts.env ?? process.env;
  const list = checkTargets(targets);
  const wf = await loadWorkflow(library, slug);
  if (wf.status === 'draft') {
    throw new ExportError(
      'draft',
      `“${wf.title}” is a draft that no person has reviewed yet.`,
      'Approve it in Lrny or run visuallearner approve before installing.',
    );
  }
  for (const target of list) {
    const dest = installDir(target, slug, env);
    if ((await folderState(dest, slug)).state === 'foreign') throw conflictError(dest);
  }
  return copyWorkflow(library, wf, list, env);
}

/** Removes installed copies that carry our marker. Returns the targets it removed from. */
export async function uninstallWorkflow(slug: string, targets: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Target[]> {
  checkSlug(slug);
  const list = checkTargets(targets);
  const ours: Target[] = [];
  for (const target of list) {
    const dest = installDir(target, slug, env);
    const s = await folderState(dest, slug);
    if (s.state === 'foreign') {
      throw new ExportError(
        'conflict',
        `${dest} was not installed by Lrny (it has no ${MARKER_FILE}), so it was left alone.`,
        'If you want it gone, remove that folder yourself.',
      );
    }
    if (s.state === 'ours') ours.push(target);
  }
  for (const target of ours) {
    const dir = installDir(target, slug, env);
    const marker = await readMarker(dir);
    if (marker) await removeManagedSkill(dir, marker);
  }
  return ours;
}

/** Targets where this slug is installed by Lrny. */
export async function installedTargets(slug: string, env: NodeJS.ProcessEnv = process.env): Promise<Target[]> {
  if (!isSafeSegment(slug)) return [];
  const out: Target[] = [];
  for (const target of INSTALL_TARGETS) if ((await folderState(installDir(target, slug, env), slug)).state === 'ours') out.push(target);
  return out;
}

export interface RefreshResult {
  refreshed: Target[];
  skipped: Skipped[];
}

/** Re-copies the pack wherever it is installed. An installed approved copy is not replaced by a draft. */
export async function refreshInstalled(library: string, slug: string, env: NodeJS.ProcessEnv = process.env): Promise<RefreshResult> {
  const result: RefreshResult = { refreshed: [], skipped: [] };
  const where = await installedTargets(slug, env);
  if (!where.length) return result;
  const wf = await loadWorkflow(library, slug);
  const go: Target[] = [];
  for (const target of where) {
    const s = await folderState(installDir(target, slug, env), slug);
    if (s.state !== 'ours') continue;
    if (wf.status === 'draft') {
      result.skipped.push({ target, reason: `“${wf.title}” is now a draft. Approve it again to update the installed copy.` });
    } else go.push(target);
  }
  for (const target of go) {
    try {
      await copyWorkflow(library, wf, [target], env);
      result.refreshed.push(target);
    } catch (err) {
      if (!(err instanceof ExportError && err.code === 'conflict')) throw err;
      result.skipped.push({ target, reason: err.message });
    }
  }
  return result;
}

export interface AutoInstallResult {
  installed: Target[];
  skipped: Skipped[];
  router: Target[];
}

/** For Settings → auto-install: installs an approved workflow (and the router skill) without throwing on conflicts. */
export async function autoInstallApproved(library: string, slug: string, targets: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<AutoInstallResult> {
  const list = checkTargets(targets);
  const result: AutoInstallResult = { installed: [], skipped: [], router: [] };
  if (!list.length) return result;
  const wf = await loadWorkflow(library, slug);
  if (wf.status !== 'approved') {
    for (const target of list) result.skipped.push({ target, reason: `“${wf.title}” is a draft; it installs automatically once it is approved.` });
    return result;
  }
  const go: Target[] = [];
  for (const target of list) {
    const dest = installDir(target, slug, env);
    if ((await folderState(dest, slug)).state === 'foreign') result.skipped.push({ target, reason: conflictError(dest).message });
    else go.push(target);
  }
  for (const target of go) {
    try {
      await copyWorkflow(library, wf, [target], env);
      result.installed.push(target);
      const dest = installDir(target, ROUTER_SLUG, env);
      if ((await folderState(dest, ROUTER_SLUG)).state === 'foreign') continue;
      await installRouterSkill(library, [target], env);
      result.router.push(target);
    } catch (err) {
      if (!(err instanceof ExportError && err.code === 'conflict')) throw err;
      result.skipped.push({ target, reason: err.message });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Router skill (using-recorded-workflows)
// ---------------------------------------------------------------------------

function routerMarker(library: string): InstallMarker {
  return {
    tool: 'visuallearner',
    kind: 'router',
    slug: ROUTER_SLUG,
    version: 1,
    status: 'approved',
    installedAt: new Date().toISOString(),
    library,
    source: lib.routerSkill(library),
  };
}

export async function installRouterSkill(library: string, targets: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<InstallResult[]> {
  const list = checkTargets(targets);
  for (const target of list) {
    const dest = installDir(target, ROUTER_SLUG, env);
    if ((await folderState(dest, ROUTER_SLUG)).state === 'foreign') throw conflictError(dest);
  }
  const src = lib.routerSkill(library);
  await writeRouterSkill(library);
  const out: InstallResult[] = [];
  for (const target of list) {
    const dest = installDir(target, ROUTER_SLUG, env);
    await placeCopy(src, dest, routerMarker(library));
    out.push({ target, dir: dest });
  }
  return out;
}

export async function uninstallRouterSkill(targets: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Target[]> {
  return uninstallWorkflow(ROUTER_SLUG, targets, env);
}

/** Re-copies the router skill wherever it is installed (after the library index changed). */
export async function refreshInstalledRouter(library: string, env: NodeJS.ProcessEnv = process.env): Promise<Target[]> {
  const where = await installedTargets(ROUTER_SLUG, env);
  const refreshed: Target[] = [];
  for (const target of where) {
    try {
      await installRouterSkill(library, [target], env);
      refreshed.push(target);
    } catch (err) {
      if (!(err instanceof ExportError && err.code === 'conflict')) throw err;
    }
  }
  return refreshed;
}
