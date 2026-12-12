// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Workflow } from '../schemas.ts';
import { accessGroups, operationNames, workflowAccess } from '../service-access.ts';
import { layoutSteps } from './common.ts';
import { code, neutralize } from './sanitize.ts';

export const ACCESS_FILE = 'references/access.json';
export const ACCESS_CHECK = 'For this run, inspect the tools actually exposed by the current agent. Use the approved project knowledge skill or get_project_knowledge with includeServices to identify known systems. Check only the branch you are following. Do not request permissions for other branches. Compare the selected steps with each live tool’s service, account, component, scope and supported operations. Report Available, Missing or Unverified for each. Before reading external data, confirm the account and scope with the user unless this run already authorizes that read. A matching name, an installed skill, a recorded login or a previous run is insufficient. When Lrny MCP is connected, use check_workflow_access with this session’s tool metadata and the current workflow version. For a complete path pass ordered edgeIds from the approved workflow.json graph. Use stepIds for partial checks before a decision. Pass the project identifier from a linked skill’s access manifest on both calls. Never send credentials. Ask once for the narrowest missing access or offer manual input. Confirm the exact target and effect with the user before a change, send or execution. Respect the receiving client’s permissions. Do not call a service to test a write.';

export function accessLines(wf: Workflow, numbers = layoutSteps(wf).numbers): string[] {
  const groups = accessGroups(workflowAccess(wf));
  return [...groups.map(g => {
    const interfaces = g.surfaces.map(s => (s.kind === 'origin' ? 'web ' : 'app ') + code(s.value)).join(', ');
    const uses = g.steps.map(r => {
      const step = numbers.get(r.step);
      const ops = r.operations.map(op => operationNames[op]).join(' + ');
      return [
        step ? 'Step ' + step : null, code(r.step) + ' ' + ops,
        r.component && code(r.component), r.demonstratedTool && 'via ' + code(r.demonstratedTool),
        r.scope && code(r.scope), r.alternatives.length ? 'conflicting requirements, ask owner' : null,
      ].filter(Boolean).join(' · ');
    });
    return neutralize('- ' + code(g.title) + (interfaces ? ' (recorded ' + interfaces + ')' : ' (identity to check)') + ' — ' + uses.join('; '));
  }), '', ACCESS_CHECK];
}

export function accessManifest(wf: Workflow, project: string | null = null) {
  return { schema: 'visuallearner/access@1', project, workflow: wf.slug, version: wf.version, requirements: workflowAccess(wf) };
}

export function projectServiceLines(workflows: readonly Workflow[]): string[] {
  const groups = new Map<string, { title: string; refs: Set<string> }>();
  for (const wf of workflows) {
    if (wf.status !== 'approved') continue;
    for (const g of accessGroups(workflowAccess(wf))) {
      if (g.identities.length !== 1 || g.steps.every(s => s.alternatives.length > 0)) continue;
      const name = code(g.title) + ' · ' + code(g.identities[0]!);
      const group = groups.get(name) ?? { title: name, refs: new Set<string>() };
      group.refs.add(wf.slug);
      groups.set(name, group);
    }
  }
  return [...groups.values()].sort((a,b) => a.title.localeCompare(b.title)).map(g => '- ' + g.title + ' — ' + [...g.refs].sort().map(code).join(', '));
}
