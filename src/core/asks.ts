// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// "Ask" on a project: every question a person asks, the answer the reasoning engine gave from the project's own
// knowledge, the sources it cited, how sure it was and what it assumed — kept in projects/<slug>/asks.jsonl (append-only).
// When the project didn't cover a question and the person supplies the answer, that answer becomes an approved fact
// with their name on it, and the ask points to it.
import { join } from 'node:path';
import { z } from 'zod';
import { askProject, type AskResult } from './ask.ts';
import { addOwnerFact } from './knowledge.ts';
import { listRecordings, listWorkflows } from './library.ts';
import type { LLMProvider } from './llm/types.ts';
import { scopeAskEvidence, workflowSourcesInProject } from '../shared/project-scope.ts';
import { projectDir, projectRecordings, readProject, withProjectWrite, writeProject } from './projects.ts';
import { readQuestions } from './questions.ts';
import type { OwnerQuestion, Project } from './schemas.ts';
import { redactDeep } from './secrets.ts';
import { appendJsonl, readJsonl } from './util/fs.ts';

export const ASKS_FILE = 'asks.jsonl';
export const asksFile = (library: string, slug: string) => join(projectDir(library, slug), ASKS_FILE);
/** The log of what Ask sent to the engine for this project (same format as a recording's sent.jsonl). */
export const projectSentFile = (library: string, slug: string) => join(projectDir(library, slug), 'sent.jsonl');

const Citation = z.object({
  id: z.string(),
  kind: z.enum(['fact', 'step', 'workflow', 'answer']),
  ref: z.object({ factId: z.string().optional(), workflow: z.string().optional(), nodeId: z.string().optional(), questionId: z.string().optional() }),
  title: z.string(),
  text: z.string(),
  evidence: z.string().nullable(),
  status: z.enum(['approved', 'draft']),
});

const Asked = z.object({
  type: z.literal('asked'),
  id: z.string(),
  at: z.string(),
  /** Who asked. */
  by: z.string().nullable(),
  question: z.string(),
  answer: z.string(),
  confidence: z.number(),
  citations: z.array(Citation),
  assumptions: z.array(z.object({ text: z.string(), confidence: z.number() })),
  /** What the project doesn't cover, as a question for its owner; null when the answer stands on its sources. */
  missing: z.string().nullable(),
  engine: z.string(),
});
const Resolved = z.object({ type: z.literal('resolved'), id: z.string(), at: z.string(), factId: z.string(), by: z.string().nullable() });
const AskEvent = z.discriminatedUnion('type', [Asked, Resolved]);

export type AskEntry = Omit<z.infer<typeof Asked>, 'type'> & {
  /** The fact the owner's own answer became, once they supplied what was missing. */
  resolvedFact: string | null;
};

/** Asks, newest first. Malformed lines are skipped. */
export function foldAsks(rows: readonly unknown[]): AskEntry[] {
  const byId = new Map<string, AskEntry>();
  for (const row of rows) {
    const p = AskEvent.safeParse(row);
    if (!p.success) continue;
    if (p.data.type === 'asked') {
      const { type: _type, ...entry } = p.data;
      if (!byId.has(entry.id)) byId.set(entry.id, { ...entry, resolvedFact: null });
    } else {
      const e = byId.get(p.data.id);
      if (e) e.resolvedFact = p.data.factId;
    }
  }
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export async function readAsks(library: string, slug: string, limit = 30): Promise<AskEntry[]> {
  return foldAsks(await readJsonl(asksFile(library, slug))).slice(0, limit);
}

/** Everything Ask may answer from: the project, its workflows and the questions their owners answered. */
async function askInput(library: string, slug: string): Promise<{ project: Project; workflows: import('./schemas.ts').Workflow[]; questions: Record<string, OwnerQuestion[]> }> {
  const [project, recs, wfs] = await Promise.all([readProject(library, slug), listRecordings(library), listWorkflows(library)]);
  // Ask sends evidence to an engine. A mixed workflow visible in the library
  // must meet the same full membership requirement as a linked workspace.
  const ids = new Set(projectRecordings(recs, slug).map(r => r.id));
  const workflows = wfs.map(w => w.workflow).filter(w => workflowSourcesInProject(w, ids));
  const scoped = scopeAskEvidence(project, ids);
  const questions: Record<string, OwnerQuestion[]> = {};
  for (const w of workflows) questions[w.slug] = await readQuestions(library, w.slug);
  return { project: scoped, workflows, questions };
}

/** Asks the engine, keeps the question and its answer on file, and returns it. `provider` is already audited. */
export async function runAsk(provider: LLMProvider, library: string, slug: string, question: string, opts: { by?: string | null; signal?: AbortSignal; now?: Date } = {}): Promise<{ entry: AskEntry; result: AskResult }> {
  const now = opts.now ?? new Date();
  const input = await askInput(library, slug);
  const result = await askProject(provider, { question, ...input }, { signal: opts.signal, now });
  const entry: AskEntry = {
    id: `a-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: result.at,
    by: opts.by?.trim() || null,
    question: result.question,
    answer: result.answer,
    confidence: result.confidence,
    citations: result.citations,
    assumptions: result.assumptions,
    missing: result.missing,
    engine: result.engine,
    resolvedFact: null,
  };
  const { resolvedFact: _resolved, ...row } = entry;
  // A slow answer must never land in a replacement project with the same name.
  await withProjectWrite(library, slug, async () => {
    const destination = await readProject(library, slug);
    if (destination.slug !== slug || destination.createdAt !== input.project.createdAt) {
      throw new Error('The project changed while answering. Reopen the intended project and ask again.');
    }
    await appendJsonl(asksFile(library, slug), redactDeep({ type: 'asked', ...row } satisfies z.infer<typeof Asked>));
  });
  return { entry, result };
}

/**
 * The owner supplies what the project didn't cover: it becomes an approved fact (a question and its answer) under
 * their name, and the ask points to it.
 */
export async function resolveAsk(library: string, slug: string, askId: string, answer: string, by: string | null, now = new Date()): Promise<{ factId: string }> {
  return withProjectWrite(library, slug, () => resolveUnderLock(library, slug, askId, answer, by, now));
}

async function resolveUnderLock(library: string, slug: string, askId: string, answer: string, by: string | null, now: Date) {
  const ask = (await readAsks(library, slug, Number.MAX_SAFE_INTEGER)).find((a) => a.id === askId);
  if (!ask) throw new Error('That question is no longer on file. Ask it again.');
  if (ask.resolvedFact) return { factId: ask.resolvedFact };
  const text = answer.trim();
  if (!text) throw new Error('Type what you know first.');
  const latest = await readProject(library, slug);
  if (latest.slug !== slug) throw new Error('Reopen the intended project before answering.');
  const { project, factId } = addOwnerFact(latest, { question: ask.missing ?? ask.question, answer: text, by }, now);
  await writeProject(library, project);
  await appendJsonl(asksFile(library, slug), { type: 'resolved', id: askId, at: now.toISOString(), factId, by } satisfies z.infer<typeof Resolved>);
  return { factId };
}
