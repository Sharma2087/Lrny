// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The knowledge pack: one Markdown file a person uploads to Perplexity Spaces, ChatGPT Projects, Claude Projects or
// NotebookLM. Project-scoped facts, approved meeting handoffs, and workflows with branch graphs. The person chooses
// whether to include attribution. Text from recordings is untrusted: every piece is neutralised on its own,
// and none of it starts a line, so it can't open a heading, a fence or a second front matter.
import { accessLines } from './service-access.ts';
import { nodeById, type StepItem } from '../graph.ts';
import { FACT_KIND_LABEL, FACT_KIND_ORDER, factState } from '../knowledge.ts';
import { factScope } from '../knowledge.ts';
import type { Fact, FactSource, Knowledge, Project, Workflow } from '../schemas.ts';
import { slugify } from '../../shared/slug.ts';
import { scopeProjectEvidence, workflowSourcesInProject } from '../../shared/project-scope.ts';
import { renderMermaid } from './mermaid.ts';
import { branchLabel, branchTerminal, decisionQuestion, branchEnding, layoutSteps, paramToken, sentence, stepRefs, time, type StepLayout } from './common.ts';
import { boldText, code, neutralize, oneLine, yamlString } from './sanitize.ts';
import { stepDetails } from './skill.ts';

export interface KnowledgePackOptions {
  now?: Date;
  /** Include personal attribution and cited excerpts only when the person selects that option. */
  includeSources?: boolean;
  /** Reviewed responsibility, independently selected from source attribution. */
  includeOwners?: boolean;
  /** Current project recordings, used to restrict attribution and merged workflows on export. */
  recordingIds?: ReadonlySet<string>;
  /** Immutable project files verified against their approval receipts by the caller. */
  handoffs?: readonly { markdown: string }[];
  /** Total UTF-8 bytes. Workflows are omitted from the end when necessary. */
  maxBytes?: number;
}

const MAX_BYTES = 4_000_000;

const safe = (s: string | null | undefined) => neutralize(oneLine(s));
const day = (iso: string | null | undefined) => safe((iso ?? '').slice(0, 10));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** build-reliability-knowledge-2026-11-25.md */
export function knowledgePackFileName(project: Project, now: Date = new Date()): string {
  const raw = project.slug || project.title;
  const slug = slugify(raw, 80);
  // slugify falls back to "workflow" when nothing is left of the text.
  return `${slug === 'workflow' && !/workflow/i.test(raw) ? 'project' : slug}-knowledge-${now.toISOString().slice(0, 10)}.md`;
}

export function renderKnowledgePack(project: Project, workflows: readonly Workflow[], opts: KnowledgePackOptions = {}): string {
  return compileKnowledgePack(project, workflows, opts).text;
}

export function compileKnowledgePack(project: Project, workflows: readonly Workflow[], opts: KnowledgePackOptions = {}) {
  const now = opts.now ?? new Date();
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const scoped = opts.recordingIds ? scopeProjectEvidence(project, opts.recordingIds) : project;
  const facts = scoped.facts.filter(f => f.status === 'approved');
  const shown = workflows.filter(w => w.status === 'approved' && (!opts.recordingIds || workflowSourcesInProject(w, opts.recordingIds)));
  const sections = shown.map(wf => workflowSection(wf, !!opts.includeSources).join('\n') + '\n');
  const handoffs = (opts.handoffs ?? []).map(file => {
    // Skill frontmatter is for discovery in an agent directory. The project file embeds the approved body.
    const body = file.markdown.replace(/^---\n[\s\S]*?\n---\n+/, '').trimEnd();
    return body.replace(/^(#{1,4}) /gm, '##$1 ') + '\n\n';
  });
  const sizes = sections.map(bytes);

  const title = `${safe(project.title) || 'Project'} — project knowledge`;
  const front = (kept: number) =>
    ['---', `title: ${JSON.stringify(title)}`, `project: ${yamlString(safe(project.slug))}`, `generated: ${now.toISOString().slice(0, 10)}`, `facts: ${facts.length}`, `workflows: ${kept}`, ...(handoffs.length ? [`meeting_handoffs: ${handoffs.length}`] : []), 'source: Lrny', '---', '', ''].join('\n');
  const middle = [`# ${title}`, '', ...intro(project), '## Knowledge', '', ...knowledgeLines(facts, opts, now), ...(handoffs.length ? ['## Approved meeting handoffs', '', ...handoffs] : [])].join('\n') + '\n';
  const workflowsHead = (kept: number) => {
    const lines = ['## Workflows', ''];
    const out = sections.length - kept;
    if (out) lines.push(`${plural(out, 'workflow was', 'workflows were')} left out to keep this file under ${megabytes(maxBytes)} (${kept} of ${sections.length} included).`, '');
    else if (!sections.length) lines.push(handoffs.length ? 'Procedures approved from meetings are in the handoffs section above.' : 'No approved workflows in this project.', '');
    return lines.join('\n') + '\n';
  };

  // The front matter and the note change with the count, so they are measured again for each candidate; the rest is
  // summed. Every part ends with a blank line, and the file ends with one line break: one byte less than the sum.
  const fixed = bytes(middle) - 1;
  let kept = sections.length;
  let rest = sizes.reduce((a, b) => a + b, 0);
  while (kept > 0 && bytes(front(kept)) + fixed + bytes(workflowsHead(kept)) + rest > maxBytes) rest -= sizes[--kept] ?? 0;
  if (bytes(front(kept)) + fixed + bytes(workflowsHead(kept)) + rest > maxBytes) throw new Error('The approved project knowledge and meeting handoffs exceed the file size limit. Share individual approved handoffs from the project instead.');
  const text = (front(kept) + middle + workflowsHead(kept) + sections.slice(0, kept).join('')).replace(/\n+$/, '\n');
  return { text, counts: { facts: facts.length, workflows: kept, handoffs: handoffs.length, omittedWorkflows: sections.length - kept } };
}

function megabytes(n: number): string {
  return n >= 1_000_000 ? `${Math.round(n / 100_000) / 10} MB` : `${Math.max(1, Math.round(n / 1000))} KB`;
}

function intro(project: Project): string[] {
  const lines: string[] = [];
  if (project.description.trim()) lines.push(`About this project: ${safe(project.description)}`, '');
  lines.push('Use the applicable approved workflow and its decision branches. Cite the relevant step or fact. Ask the project owner when inputs, authority or evidence are missing. Confirm before acting outside this conversation.', '');
  return lines;
}

// ---------------------------------------------------------------------------
// Knowledge
// ---------------------------------------------------------------------------

function knowledgeLines(facts: readonly Fact[], opts: KnowledgePackOptions, now: Date): string[] {
  if (!facts.length) return ['No approved facts in this project.', ''];
  const lines: string[] = [];
  for (const kind of FACT_KIND_ORDER) for (const f of facts.filter((x) => x.kind === kind)) lines.push(...factBlock(f, opts, now));
  return lines;
}

/** "who — recording — date — time — quote", always five parts so a reader can tell which is which. */
function sourceEntry(s: FactSource): string {
  if (s.learning) return [s.learning.kind === 'run' ? 'Reported success' : 'Document', safe(s.recordingTitle), day(s.recordedAt)].join(' — ');
  return [s.speaker ? safe(s.speaker) : 'speaker not recorded', `“${safe(s.recordingTitle)}”`, day(s.recordedAt), time(s.t) || 'time not recorded', s.quote ? `“${safe(s.quote)}”` : 'no quote recorded'].join(' — ');
}

function factBlock(f: Fact, opts: KnowledgePackOptions, now: Date): string[] {
  const sources = [...f.sources];
  const st = factState(f, now);
  const label = FACT_KIND_LABEL[f.kind];
  const lines = [`### ${label} ${safe(f.id)}`, ''];
  if (f.kind === 'qa' && f.question) lines.push(`**Question:** ${safe(f.question)}`, '', `**Answer:** ${safe(f.text)}`, '');
  else lines.push(`**${label}:** ${safe(f.text)}`, '');
  if (factScope(f)) lines.push('- Scope: ' + safe(factScope(f)));
  if (opts.includeOwners && f.owner) lines.push(`- Owner: ${safe(f.owner)}`);
  if (f.due) lines.push(`- Due: ${safe(f.due)}`);
  const status = `approved by a person${f.approvedAt ? ` on ${day(f.approvedAt)}` : ''}`;
  lines.push(`- Status: ${status}${f.version > 1 ? `, version ${f.version}` : ''}`);
  lines.push(`- Last confirmed: ${st.lastSeen ? day(st.lastSeen) : 'not recorded'}`);
  if (st.disputed) lines.push('- Warning: disputed. Ask a person before relying on it.');
  if (st.changed) lines.push('- Warning: changed by a later recording. Check the latest wording in Lrny.');
  if (st.stale) lines.push(`- Warning: possibly out of date. Nothing has confirmed it since ${day(st.lastSeen)}; check with a person.`);
  if (opts.includeSources) {
    sources.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || (a.t ?? 0) - (b.t ?? 0));
    for (const source of sources) lines.push(`- Source: ${sourceEntry(source)}`);
  }
  if (opts.includeSources && !sources.length) lines.push('- Source: unavailable in this project');
  lines.push('');
  return lines;
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

function workflowSection(wf: Workflow, includeSources: boolean): string[] {
  const layout = layoutSteps(wf);
  const list = (items: readonly string[]) => items.map(safe).filter(Boolean);
  const lines = [`### Workflow: ${safe(wf.title) || 'Recorded workflow'}`, ''];
  if (wf.summary.trim()) lines.push(`- Summary: ${safe(wf.summary)}`);
  if (wf.goal.trim()) lines.push(`- Goal: ${safe(wf.goal)}`);
  const apps = list(wf.apps);
  if (apps.length) lines.push(`- Apps: ${apps.join(', ')}`);
  lines.push(`- Status: approved by a person${wf.approvedAt ? ` on ${day(wf.approvedAt)}` : ''}, version ${wf.version}`);
  const recordings = wf.sources.map((s) => safe(s.title) || safe(s.recordingId)).filter(Boolean);
  if (includeSources && recordings.length) lines.push(`- Recorded in: ${[...new Set(recordings)].map((r) => `“${r}”`).join(', ')}`);
  lines.push(`- Id: ${safe(wf.slug)}`, '');

  const when = list(wf.whenToUse);
  if (when.length) lines.push('**When to use**', '', ...when.map((w) => `- ${w}`), '');
  if (wf.parameters.length) {
    lines.push('**Parameters**', '');
    for (const p of wf.parameters) {
      const examples = p.examples.map((e) => code(e)).join(', ');
      lines.push(neutralize(`- ${code(paramToken(p.name))}${oneLine(p.description) ? ` – ${sentence(oneLine(p.description))}` : ''}${examples ? ` Examples: ${examples}.` : ''}`));
    }
    lines.push('');
  }
  const rules = list(wf.rules);
  if (rules.length) lines.push('**Rules**', '', ...rules.map((r) => `- ${r}`), '');

  lines.push('**Service access**', '', ...accessLines(wf, layout.numbers), '');
  lines.push('**Steps**', '');
  if (layout.items.length) stepLines(wf, layout, layout.items, '', false, lines);
  else lines.push('No steps yet.');
  lines.push('');

  if (wf.nodes.length) lines.push('**Workflow graph**', '', '```mermaid', neutralize(renderMermaid(wf)).trimEnd(), '```', '');
  const qa = wf.knowledge.filter((k) => k.kind === 'qa');
  if (qa.length) {
    lines.push('**Questions and answers**', '');
    for (const k of qa) lines.push(...qaLines(wf, k, layout, includeSources));
    lines.push('');
  }
  const notes = wf.knowledge.filter((k) => k.kind !== 'qa');
  if (notes.length) {
    lines.push('**Tips and warnings**', '');
    for (const k of notes) {
      const refs = neutralize(stepRefs(k.nodeIds, wf, layout.numbers));
      lines.push(`- ${NOTE_LABEL[k.kind]}: ${safe(k.text)}${refs ? ` (${refs})` : ''}`);
    }
    lines.push('');
  }
  return lines;
}

const NOTE_LABEL: Record<Knowledge['kind'], string> = { qa: 'Q&A', tip: 'Tip', warning: 'Warning', fact: 'Fact' };

/** The numbered procedure as SKILL.md lays it out: decisions hold their branches, the walk resumes after them. */
function stepLines(wf: Workflow, layout: StepLayout, items: readonly StepItem[], indent: string, nested: boolean, out: string[]): void {
  for (const it of items) {
    if (it.kind === 'goto') {
      const target = nodeById(wf, it.nodeId);
      const text = it.number ? `Continue with step ${it.number}${target ? ` (${safe(target.title)})` : ''}.` : `Continue with “${target ? safe(target.title) : safe(it.nodeId)}”.`;
      out.push(nested ? `${indent}- ${text}` : `${indent}- Then: ${text}`);
      continue;
    }
    const title = safe(it.node.title) || 'Untitled step';
    const heading = it.kind === 'decision' ? `Decide → ${safe(decisionQuestion(it.node))}` : it.node.type === 'check' && !/^(check|verify|confirm|make sure|ensure)\b/i.test(title) ? `Check: ${title}` : title;
    out.push(nested ? `${indent}- ${it.number}. ${heading}` : `${indent}${it.number}. ${heading}`);
    const child = nested ? `${indent}  ` : indent + ' '.repeat(it.number.length + 2);
    for (const line of stepDetails(it.node, wf)) out.push(`${child}- ${neutralize(line)}`);
    if (it.kind !== 'decision') continue;
    const join = layout.ipdom.get(it.node.id) ?? null;
    for (const b of it.branches) {
      out.push(`${child}- ${neutralize(boldText(branchLabel(b.label)))}`);
      const inner = `${child}  `;
      stepLines(wf, layout, b.items, inner, true, out);
      const terminal = branchTerminal(wf, b.items, b.edge.to);
      const end = terminal ? nodeById(wf, terminal) : undefined;
      if (end?.type === 'end') {
        out.push(`${inner}- ${neutralize(branchEnding(end))}`);
      } else if (!b.items.length && terminal && terminal === join) {
        const num = layout.numbers.get(terminal);
        out.push(`${inner}- Nothing to do here${num ? `; continue with step ${num}` : ''}.`);
      }
    }
  }
}

function qaLines(wf: Workflow, k: Knowledge, layout: StepLayout, includeSources: boolean): string[] {
  const q = safe(k.question) || safe(k.text);
  const answer = safe(k.answer);
  const who = [`asked by ${safe(k.asker) || 'someone'}`, answer ? `answered by ${safe(k.answerer) || 'someone'}` : '', time(k.t) ? `at ${time(k.t)}` : ''].filter(Boolean).join(', ');
  const lines = [`- Q: ${q}${includeSources ? ` (${who})` : ''}`, `  - A: ${answer || 'No verified answer. Ask the owner before relying on it.'}`];
  const refs = neutralize(stepRefs(k.nodeIds, wf, layout.numbers));
  if (refs) lines.push(`  - Applies to ${refs}.`);
  return lines;
}
