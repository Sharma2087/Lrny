// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Export, install and library index: the public surface the CLI, the app and the MCP server use.
import type { InstallTarget, Workflow } from '../schemas.ts';
import { writeLibraryIndex, type LibraryIndexResult } from './index-files.ts';
import { autoInstallApproved, refreshInstalled, refreshInstalledRouter, type AutoInstallResult, type RefreshResult } from './install.ts';
import { refreshPack, writePack, type PackInputs, type PackResult } from './pack.ts';

export * from './errors.ts';
export * from './sanitize.ts';
export { renderSkillMd, skillDescriptionOf, DRAFT_LINE, MERMAID_MAX_NODES, SKILL_SECTIONS } from './skill.ts';
export { renderMermaid, mermaidText } from './mermaid.ts';
export { renderStepsMd, renderKnowledgeMd, renderTimelineMd, renderTranscriptMd, speakerOf } from './references.ts';
export * from './pack.ts';
export * from './install.ts';
export * from './index-files.ts';
export { workflowStats, layoutSteps, framePath, type WorkflowStats } from './common.ts';

export interface SyncOptions {
  /** Where to find agent skill folders (HOME, CODEX_HOME). */
  env?: NodeJS.ProcessEnv;
  /** Settings → auto-install targets for approved workflows. */
  autoInstall?: readonly InstallTarget[];
  /** Full export inputs (after processing or a merge); without them only the review-editable files are rewritten. */
  inputs?: PackInputs;
}

export interface SyncResult {
  pack: PackResult;
  index: LibraryIndexResult;
  refreshed: RefreshResult;
  autoInstalled: AutoInstallResult | null;
  router: InstallTarget[];
}

/**
 * After a workflow is created, edited, approved or merged: rewrite its pack, the library index and router skill,
 * refresh installed copies, and auto-install it when it is approved.
 */
export async function syncWorkflow(library: string, wf: Workflow, opts: SyncOptions = {}): Promise<SyncResult> {
  const env = opts.env ?? process.env;
  const pack = opts.inputs ? await writePack(library, wf, opts.inputs) : await refreshPack(library, wf);
  const index = await writeLibraryIndex(library);
  const refreshed = await refreshInstalled(library, pack.workflow.slug, env);
  const autoInstalled =
    pack.workflow.status === 'approved' && opts.autoInstall?.length ? await autoInstallApproved(library, pack.workflow.slug, opts.autoInstall, env) : null;
  const router = await refreshInstalledRouter(library, env);
  return { pack, index, refreshed, autoInstalled, router };
}
