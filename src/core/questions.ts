// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Questions for a recording's owner: workflows/<slug>/questions.jsonl. Dry runs, agents (over MCP) and reviewers ask;
// the owner answers in the app, and the answer becomes Q&A knowledge on the workflow. The file is append-only so
// several processes can add to it at once; foldQuestions() turns the events into the current questions.
import { contentKey as norm } from './util/content-key.ts';
import { join } from 'node:path';
import { lib } from './paths.ts';
import { QuestionEvent, type Knowledge, type OwnerQuestion, type QuestionSource, type Workflow } from './schemas.ts';
import { appendJsonl, readJsonl } from './util/fs.ts';
import { touch } from './review.ts';
import { redactSecrets } from './secrets.ts';

export const QUESTIONS_FILE = 'questions.jsonl';
const MAX_QUESTION = 600;

/** An assumption as stored: one line, and a confidence between 0 and 1 only when there is an assumption. */
export function cleanAssumption(assumption: string | null | undefined, confidence: number | null | undefined): { assumption: string | null; confidence: number | null } {
  const text = assumption?.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION) || null;
  const c = typeof confidence === 'number' && Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null;
  return { assumption: text, confidence: text ? c : null };
}

export function questionsFile(library: string, slug: string): string {
  return join(lib.workflow(library, slug), QUESTIONS_FILE);
}

/** Current questions, newest first. Events for unknown ids and malformed lines are ignored. */
export function foldQuestions(rows: readonly unknown[]): OwnerQuestion[] {
  const byId = new Map<string, OwnerQuestion>();
  for (const row of rows) {
    const p = QuestionEvent.safeParse(row);
    if (!p.success) continue;
    const e = p.data;
    if (e.type === 'asked') {
      if (byId.has(e.id)) continue;
      byId.set(e.id, { id: e.id, question: e.question, nodeId: e.nodeId, why: e.why, source: e.source, by: e.by, assumption: e.assumption, confidence: e.confidence, askedAt: e.at, status: 'open', answer: null, answeredBy: null, answeredAt: null });
      continue;
    }
    const q = byId.get(e.id);
    if (!q) continue;
    if (e.type === 'answered') Object.assign(q, { status: 'answered', answer: e.answer, answeredBy: e.by, answeredAt: e.at });
    else if (q.status === 'open') q.status = 'dismissed';
  }
  return [...byId.values()].sort((a, b) => b.askedAt.localeCompare(a.askedAt));
}

export async function readQuestions(library: string, slug: string): Promise<OwnerQuestion[]> {
  return foldQuestions(await readJsonl(questionsFile(library, slug)));
}

export interface AskInput {
  question: string;
  nodeId: string | null;
  why: string | null;
  source: QuestionSource;
  by: string | null;
  /** What the asker goes on until someone answers, and how sure it is (0–1). */
  assumption?: string | null;
  confidence?: number | null;
}

/** The question already on file with the same words (open or answered), so repeated dry runs don't pile up. */
export function findSimilar(questions: readonly OwnerQuestion[], text: string): OwnerQuestion | null {
  const k = norm(text);
  // A dismissed question counts too: the owner set it aside, so a rerun or an agent must not ask it again.
  return questions.find((q) => norm(q.question) === k) ?? null;
}

/** Adds a question unless the same one is on file; returns the question either way. */
export async function askQuestion(library: string, slug: string, input: AskInput, now = new Date()): Promise<{ question: OwnerQuestion; added: boolean }> {
  return askQuestionAt(questionsFile(library, slug), input, now);
}

/** askQuestion() on a given questions.jsonl (the MCP server passes the path it checked is inside the library). */
export async function askQuestionAt(file: string, input: AskInput, now = new Date()): Promise<{ question: OwnerQuestion; added: boolean }> {
  const text = input.question.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION);
  if (!text) throw new Error('A question needs some text.');
  const same = findSimilar(foldQuestions(await readJsonl(file)), text);
  if (same) return { question: same, added: false };
  const id = `q-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const event: QuestionEvent = {
    type: 'asked',
    id,
    at: now.toISOString(),
    question: text,
    nodeId: input.nodeId,
    why: input.why?.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION) || null,
    source: input.source,
    by: input.by?.trim().slice(0, 80) || null,
    ...cleanAssumption(input.assumption, input.confidence),
  };
  await appendJsonl(file, event);
  return { question: foldQuestions([event])[0] as OwnerQuestion, added: true };
}

export async function recordAnswer(library: string, slug: string, id: string, answer: string, by: string | null, now = new Date()): Promise<OwnerQuestion> {
  const q = (await readQuestions(library, slug)).find((x) => x.id === id);
  if (!q) throw new Error('That question is no longer on file. Reload the workflow and try again.');
  const text = redactSecrets(answer.trim());
  if (!text) throw new Error('Type an answer first.');
  await appendJsonl(questionsFile(library, slug), { type: 'answered', id, at: now.toISOString(), answer: text, by } satisfies QuestionEvent);
  return { ...q, status: 'answered', answer: text, answeredBy: by, answeredAt: now.toISOString() };
}

export async function dismissQuestion(library: string, slug: string, id: string, now = new Date()): Promise<void> {
  await appendJsonl(questionsFile(library, slug), { type: 'dismissed', id, at: now.toISOString() } satisfies QuestionEvent);
}

const ASKER: Record<QuestionSource, string> = { 'dry-run': 'Dry run', agent: 'An agent', reviewer: 'A reviewer' };

/** The answer as Q&A knowledge on the workflow (linked to the question's step when it still exists). Pure. */
export function withAnswer(wf: Workflow, q: OwnerQuestion, answer: string, answeredBy: string | null, now: Date = new Date()): Workflow {
  const nodeIds = q.nodeId && wf.nodes.some((n) => n.id === q.nodeId) ? [q.nodeId] : [];
  let n = wf.knowledge.length + 1;
  while (wf.knowledge.some((k) => k.id === `k${n}`)) n++;
  const item: Knowledge = {
    id: `k${n}`,
    kind: 'qa',
    text: answer.trim(),
    question: q.question,
    answer: answer.trim(),
    asker: q.by ?? ASKER[q.source],
    answerer: answeredBy?.trim() || 'The owner',
    t: null,
    nodeIds,
    quote: null,
    recordingId: null,
  };
  return touch({ ...wf, knowledge: [...wf.knowledge, item] }, now);
}
