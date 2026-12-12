// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// workflow.mmd: a Mermaid flowchart of the graph. Stadium start/end, rhombus decisions, hexagon checks,
// rectangles for actions; labelled edges; every label quoted with Mermaid entity codes for unsafe characters.
import { LOW_CONFIDENCE } from '../graph.ts';
import type { Workflow, WorkflowNode } from '../schemas.ts';
import { decisionQuestion, isLowConfidence } from './common.ts';

export { mermaidText } from '../../shared/mermaid-label.ts';
import { decisionClass, mermaidText } from '../../shared/mermaid-label.ts';

/** Mermaid ids: letters, digits and underscores, never a keyword such as `end`. */
export function mermaidIds(nodes: readonly WorkflowNode[]): Map<string, string> {
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const n of nodes) {
    const base = 'n_' + (n.id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40) || 'x');
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    ids.set(n.id, id);
  }
  return ids;
}

function shape(n: WorkflowNode, id: string): string {
  switch (n.type) {
    case 'start':
      return `${id}(["${mermaidText(n.title) || 'Start'}"])`;
    case 'end':
      return `${id}(["${mermaidText(n.title) || 'End'}"])`;
    case 'decision':
      return `${id}{"${mermaidText(decisionQuestion(n)) || 'Decide'}"}`;
    case 'check':
      return `${id}{{"${mermaidText(n.title) || 'Check'}"}}`;
    default:
      return `${id}["${mermaidText(n.title) || 'Step'}"]`;
  }
}

export function renderMermaid(wf: Workflow): string {
  const ids = mermaidIds(wf.nodes);
  const lines = ['flowchart TD'];
  for (const n of wf.nodes) lines.push(`  ${shape(n, ids.get(n.id) as string)}`);
  for (const e of wf.edges) {
    const from = ids.get(e.from);
    const to = ids.get(e.to);
    if (!from || !to) continue;
    // Removing the tail of a condition can invert its meaning or make
    // two opposite branches look identical. Preserve it in the portable graph.
    const label = mermaidText(e.label, Infinity);
    lines.push(label ? `  ${from} -->|"${label}"| ${to}` : `  ${from} --> ${to}`);
  }
  for (const type of ['decision', 'check'] as const) {
    const targets = wf.nodes.filter(node => node.type === type).map(node => ids.get(node.id));
    if (targets.length) {
      lines.push(type === 'decision' ? decisionClass : '  classDef checkNode stroke:#4e877a,stroke-width:2px');
      lines.push('  class ' + targets.join(',') + ' ' + type + 'Node');
    }
  }
  const low = wf.nodes.filter((n) => isLowConfidence(n, LOW_CONFIDENCE)).map((n) => ids.get(n.id) as string);
  if (low.length) {
    lines.push('  classDef low stroke-dasharray: 5 5');
    lines.push(`  class ${low.join(',')} low`);
  }
  return lines.join('\n') + '\n';
}
