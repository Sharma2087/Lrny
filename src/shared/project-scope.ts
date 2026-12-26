// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { knowledgeSkillName, slugify } from './slug.ts';
import type { AgentFolderLink } from '../core/agent-folders.ts';
import type { Project, Workflow } from '../core/schemas.ts';

/** Publishing to a project's audience requires every recording to belong to that project. */
export function workflowSourcesInProject(workflow: Pick<Workflow, 'sources' | 'nodes' | 'knowledge'>, recordingIds: ReadonlySet<string>): boolean {
  if (!workflow.sources.length || !workflow.sources.every(source => recordingIds.has(source.recordingId))) return false;
  const declared = new Set(workflow.sources.map(source => source.recordingId));
  const belongs = (citation: { recordingId: string | null }) => citation.recordingId === null || declared.has(citation.recordingId);
  return workflow.knowledge.every(belongs) && workflow.nodes.every(node => node.evidence.every(belongs));
}

/** Keep reviewed project statements after a recording moves, but only publish attribution and history from this audience. */
export function scopeProjectEvidence(project: Project, ids: ReadonlySet<string>): Project {
  return {
    ...project,
    merged: project.merged.filter(row => ids.has(row.recordingId)),
    facts: project.facts.map(fact => ({
      ...fact,
      // Entries without a recording come from the project owner, a document or a reviewed run.
      sources: fact.sources.filter(source => source.recordingId === '' || ids.has(source.recordingId)),
      history: fact.history.filter(version => version.recordingId === null || ids.has(version.recordingId)),
    })),
  };
}

export const WORKSPACE_ROOTS = [
  { option: 'claude', rel: '.claude/skills', label: 'Claude Code' },
  { option: 'agents', rel: '.agents/skills', label: 'Codex or Cursor' },
] as const;

export interface WorkspaceStarter {
  slug: string;
  title: string;
  workflow: string | null;
  knowledge: string | null;
}

/** Last sync, grouped by destination. Some skipped files stay tracked for conflict recovery. */
export function workspaceStarters(link: AgentFolderLink, project: string, workflows: readonly Pick<Workflow, 'slug' | 'title' | 'status'>[]) {
  if (!link.syncedAt || link.error) return [];
  const held = new Set(link.skipped.map(item => item.what));
  const written = new Set(link.written);
  const name = knowledgeSkillName(project);
  return WORKSPACE_ROOTS.flatMap(root => {
    if (!link.options[root.option] || held.has(root.rel)) return [];
    const synced = (slug: string) => {
      const path = root.rel + '/' + slug;
      return written.has(path) && !held.has(path) ? path : null;
    };
    const knowledge = link.counts.knowledge ? synced(name) : null;
    const choices: WorkspaceStarter[] = [];
    for (const wf of workflows) {
      if (wf.status !== 'approved' || wf.slug === name || slugify(wf.slug) !== wf.slug || held.has(wf.slug)) continue;
      const workflow = synced(wf.slug);
      if (workflow) choices.push({ slug: wf.slug, title: wf.title, workflow, knowledge });
    }
    if (knowledge) choices.push({ slug: name, title: 'Project knowledge only', workflow: null, knowledge });
    return choices.length ? [{ ...root, choices }] : [];
  });
}

/** Never put the workspace's absolute path, recording content or free-form titles into the clipboard. */
export function workspaceStarterPrompt(choice: WorkspaceStarter): string {
  const files = [choice.workflow, choice.knowledge].filter(Boolean).map(path => path + '/SKILL.md');
  const plan = choice.workflow
    ? 'Identify the applicable branch, cite the steps and say where to stop. For a walkthrough, give the app, screen, control and expected result for each step. If Lrny MCP is available, use check_workflow_access with this session’s tool metadata. Compare only that branch’s requirements with tools already visible in this session. List available, missing or unverified access for the intended account and operation.'
    : 'Explain the relevant project rules, exceptions and owners.';
  return [
    'For my case, read ' + files.join(' and ') + ' in this workspace. Use only the local instructions and relevant workflow, access and knowledge references. Leave screenshots, timelines and transcripts closed. If a required file is missing or the case is unclear, ask me first.',
    plan,
    choice.knowledge ? 'Cite the project fact IDs and flag conflicts.' : 'No project knowledge file is included. Ask me for any needed rules.',
    'Ask for missing inputs and approvals before taking action. This is a planning request only. Do not contact services, run the workflow or change anything.',
  ].join(' ');
}
