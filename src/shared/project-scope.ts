// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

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
      // An empty ID is the project owner's answer entered directly in Lrny.
      sources: fact.sources.filter(source => source.recordingId === '' || ids.has(source.recordingId)),
      history: fact.history.filter(version => version.recordingId === null || ids.has(version.recordingId)),
    })),
  };
}

/** Choose one real, synced skill path per name, even when multiple agents share this folder. */
export function workspaceStarterPrompt(written: readonly string[], skipped: readonly { what: string }[] = []): string | null {
  // A managed but edited file stays tracked so a future sync can recover. Only offer verified copies.
  const withheld = new Set(skipped.map(item => item.what));
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const path of written) {
    const match = /^\.(?:agents|claude|cursor)\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
    if (!match || withheld.has(path) || withheld.has(match[1]!) || withheld.has(path.slice(0, path.lastIndexOf('/'))) || seen.has(match[1]!)) continue;
    seen.add(match[1]!);
    paths.push(path + '/SKILL.md');
  }
  if (!paths.length) return null;
  return 'Read the approved project skills in this workspace, starting with ' + paths.slice(0, 3).join(', ') +
    '. Identify which workflow applies to my case, cite its relevant steps and project facts, and check its service requirements against tools visible in this session. Show what is available, missing or unverified for the intended account and operation. Ask for any missing inputs and approvals before taking action.';
}
