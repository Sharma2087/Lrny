// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { MeetingItem } from '../schemas.ts';
import { decisionClass, mermaidText } from '../../shared/mermaid-label.ts';
import { slugify } from '../../shared/slug.ts';
import { frontmatter, neutralize, oneLine } from './sanitize.ts';
import { handoffProblem, outcomeLabels } from '../../shared/meeting.ts';

/** Build the complete shareable artifact from an explicit allowlist. Evidence and source metadata stay in review. */
export function renderHandoff(item: MeetingItem): { name: string; markdown: string } {
  const problem = handoffProblem(item);
  if (problem) throw new Error(problem);
  const clean = (s: string) => neutralize(oneLine(s)).replace(/[<>]/g, c => c === '<' ? '‹' : '›');
  const title = clean(item.title);
  const name = slugify(title, 46) + '-' + item.id.slice(0, 12).replace(/-/g, '');
  const kind = outcomeLabels[item.kind];
  const out = [frontmatter(name, kind + ' for ' + title + (item.context ? '. Use when: ' + clean(item.context) : '.')), '# ' + title, '', kind, ''];
  if (item.context) out.push('## When this applies', '', clean(item.context), '');
  const procedure = item.kind === 'procedure';
  out.push('## ' + (procedure ? 'Steps' : item.kind === 'knowledge' ? 'Reviewed knowledge' : 'Proposed design'), '');
  item.lines.filter(s => s.trim()).forEach((line, i) => out.push((procedure ? (i + 1) + '. ' : '- ') + clean(line)));
  if (item.decision) {
    out.push('', '## Decision', '', clean(item.decision.condition), '', '- Yes — ' + clean(item.decision.yes), '- No — ' + clean(item.decision.no),
      '', '```mermaid', 'flowchart TD', '  condition{"' + mermaidText(clean(item.decision.condition)) + '"} -->|Yes| yes["' + mermaidText(clean(item.decision.yes)) + '"]', '  condition -->|No| no["' + mermaidText(clean(item.decision.no)) + '"]',
      decisionClass, '  class condition decisionNode', '```');
  }
  if (item.check) out.push('', '## How to verify', '', clean(item.check));
  if (item.question) out.push('', '## Reviewer clarification', '', clean(item.question), '', clean(item.answer));
  if (procedure) out.push('', 'Stop and ask the project owner if the case falls outside these conditions or the result cannot be verified.');
  if (procedure || item.kind === 'automation') out.push('', '## Service access', '', 'Identify the systems and read, change, send or run operations needed for these reviewed instructions. Check the project’s approved service index and the tools available in this session. If a service, account or scope is unclear, ask the user for the minimum access or the necessary information. This transcript supplies no recording of a signed-in connection.');
  if (procedure) out.push('', 'Confirm permission for this run before communicating externally or taking an irreversible action.');
  if (item.kind === 'automation') out.push('', 'Design for review only. Implementation and execution require separate authorization.');
  return { name, markdown: out.join('\n').trimEnd() + '\n' };
}
