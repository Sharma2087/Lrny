// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage "automate" (reasoning): for each workflow, an automation brief (trigger, inputs, systems, per-step mode,
// exception checks, when to ask a person, gaps) and a dry run on paper. Gaps from both become questions for the
// person who recorded the workflow. Also used on demand (`visuallearner automate <slug>`) after a workflow is edited.
import { contentKey as norm } from '../util/content-key.ts';
import { stepNodes } from '../export/common.ts';
import type { LLMProvider } from '../llm/types.ts';
import { assessRehearsal } from '../understanding.ts';
import { cleanUse } from '../service-access.ts';
import { cleanAssumption } from '../questions.ts';
import { AUTOMATION_SCHEMA, BriefResult, DryRunResult, type Automation, type Gap, type OwnerQuestion, type Workflow } from '../schemas.ts';
import { PROMPT_VERSION, BRIEF_SYSTEM, DRYRUN_SYSTEM } from './prompts.ts';

export const AUTOMATE_VERSION = `${PROMPT_VERSION.brief}+${PROMPT_VERSION.dryRun}`;

/** New owner questions one brief + dry run may add. A long list goes unanswered; the next refresh asks the rest. */
export const MAX_NEW_QUESTIONS = 6;

/** The workflow as the brief and dry-run prompts see it: the procedure, without evidence and bookkeeping. */
export function workflowForPrompt(wf: Workflow): string {
  const view = {
    title: wf.title,
    summary: wf.summary,
    goal: wf.goal,
    whenToUse: wf.whenToUse,
    apps: wf.apps,
    parameters: wf.parameters,
    rules: wf.rules,
    nodes: wf.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      detail: n.detail,
      app: n.app,
      screen: n.screen,
      // Carry reviewed distinctions (read vs. change, staging vs. production)
      // without adding observed URLs, screenshots or a tool inventory.
      serviceUse: cleanUse(n.serviceUse),
      conflictingAccess: !!n.serviceAlternatives?.length,
      target: n.target,
      action: n.action,
      value: n.value,
      example: n.example,
      why: n.why,
      expect: n.expect,
      question: n.question,
      confidence: Math.round(n.confidence * 100) / 100,
      confirmed: n.confirmed,
    })),
    edges: wf.edges.map((e) => ({ from: e.from, to: e.to, label: e.label })),
    knowledge: wf.knowledge.map((k) => ({ kind: k.kind, text: k.text, question: k.question, answer: k.answer, steps: k.nodeIds })),
  };
  return `WORKFLOW (version ${wf.version}, ${wf.status})\n${JSON.stringify(view, null, 1)}`;
}

/** Keeps only entries that name real nodes; unknown node ids on gaps and ask-a-person points become null. */
export function cleanBrief(wf: Workflow, brief: BriefResult): BriefResult {
  const ids = new Set(stepNodes(wf).map((n) => n.id));
  const nodeOrNull = <T extends { nodeId: string | null }>(x: T): T => ({ ...x, nodeId: x.nodeId && ids.has(x.nodeId) ? x.nodeId : null });
  const seen = new Set<string>();
  return {
    ...brief,
    steps: brief.steps.filter((s) => ids.has(s.nodeId) && !seen.has(s.nodeId) && seen.add(s.nodeId)),
    askHuman: brief.askHuman.map(nodeOrNull),
    gaps: brief.gaps.map(nodeOrNull).map((g) => ({ ...g, ...cleanAssumption(g.assumption, g.confidence) })),
  };
}

export function cleanDryRun(wf: Workflow, run: DryRunResult): DryRunResult {
  const ids = new Set(stepNodes(wf).map((n) => n.id));
  const checked = assessRehearsal(wf, run).run;
  return {
    ...checked,
    // Only an unclear step is walked on an assumption: a ready one needs none, a blocked one can't go on.
    walkthrough: checked.walkthrough.map((w) => ({ ...w, ...(w.outcome === 'unclear' ? cleanAssumption(w.assumption, w.confidence) : { assumption: null, confidence: null }) })),
    gaps: run.gaps.map((g) => ({ ...g, nodeId: g.nodeId && ids.has(g.nodeId) ? g.nodeId : null, ...cleanAssumption(g.assumption, g.confidence) })),
  };
}

export interface AutomateOutcome {
  automation: Automation;
  usage: { calls: number; cachedCalls: number; inputTokens: number; outputTokens: number };
}

function askedBlock(asked: readonly string[]): string {
  return asked.length ? `\n\nQUESTIONS ALREADY ASKED (don't repeat or rephrase these)\n${asked.map((q) => `- ${q}`).join('\n')}` : '';
}

/**
 * Brief, then dry run. A failed dry run leaves the brief (dryRun null) rather than failing the whole step.
 * `asked`: questions already on file for this workflow (open or set aside), so neither prompt asks them again; the
 * dry run also sees the brief's gaps.
 */
export async function automateWorkflow(
  provider: LLMProvider,
  wf: Workflow,
  opts: { signal?: AbortSignal; now?: Date; onWarning?: (m: string) => void; asked?: readonly string[] } = {},
): Promise<AutomateOutcome> {
  const usage = { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 };
  const count = (r: { usage: { inputTokens: number; outputTokens: number }; cached: boolean }) => {
    usage.calls++;
    if (r.cached) usage.cachedCalls++;
    else {
      usage.inputTokens += r.usage.inputTokens;
      usage.outputTokens += r.usage.outputTokens;
    }
  };
  const prompt = workflowForPrompt(wf);
  const asked = (opts.asked ?? []).map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const b = await provider.generate({ system: BRIEF_SYSTEM, prompt: prompt + askedBlock(asked), images: [], schema: BriefResult, schemaName: 'automation_brief', signal: opts.signal });
  count(b);
  const brief = cleanBrief(wf, b.value);
  let dryRun: DryRunResult | null = null;
  try {
    const dryPrompt = prompt + askedBlock([...asked, ...brief.gaps.map((g) => g.question)]);
    const d = await provider.generate({ system: DRYRUN_SYSTEM, prompt: dryPrompt, images: [], schema: DryRunResult, schemaName: 'dry_run', signal: opts.signal });
    count(d);
    dryRun = cleanDryRun(wf, d.value);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    opts.onWarning?.(`The dry run of “${wf.title}” failed: ${(err as Error).message}`);
  }
  return {
    automation: {
      schema: AUTOMATION_SCHEMA,
      slug: wf.slug,
      workflowVersion: wf.version,
      createdAt: (opts.now ?? new Date()).toISOString(),
      engine: `${provider.id}${provider.model ? `:${provider.model}` : ''}`,
      brief,
      dryRun,
    },
    usage,
  };
}

/**
 * The gaps worth asking the owner, from the brief and then the dry run: once each (same words), at most one per step
 * and two about the workflow as a whole, at most MAX_NEW_QUESTIONS. Models rephrase one point several ways, so one
 * per step is what keeps the list answerable.
 */
export function automationGaps(a: Automation, onFile: readonly OwnerQuestion[] = [], limit = MAX_NEW_QUESTIONS): Gap[] {

  // What's on file first: repeats are skipped before the caps, so they can't crowd out a new question, and a step
  // (or the general pool) that already has an open question isn't asked about again.
  const seen = new Set(onFile.map((q) => norm(q.question)));
  const open = onFile.filter((q) => q.status === 'open');
  const steps = new Set(open.flatMap((q) => (q.nodeId ? [q.nodeId] : [])));
  let general = open.filter((q) => !q.nodeId).length;
  const out: Gap[] = [];
  for (const g of [...a.brief.gaps, ...(a.dryRun?.gaps ?? [])]) {
    const k = norm(g.question);
    if (!k || seen.has(k)) continue;
    if (g.nodeId ? steps.has(g.nodeId) : general >= 2) continue;
    seen.add(k);
    if (g.nodeId) steps.add(g.nodeId);
    else general++;
    out.push(g);
    if (out.length >= limit) break;
  }
  return out;
}
