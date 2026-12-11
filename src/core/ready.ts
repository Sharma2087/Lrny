// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Library-wide work waiting for a person plus the results specific to a newly finished recording.
import { readAutomation } from './export/automation.ts';
import { inboxMessage, listInbox, type InboxItem, type InboxWorkflow } from './inbox.ts';
import { listWorkflows, recordingDir, readSession, type WorkflowEntry } from './library.ts';
import { rec } from './paths.ts';
import { listProjects } from './projects.ts';
import { readQuestions } from './questions.ts';
import { MeetingNotes } from './schemas.ts';
import { readJsonIfExists } from './util/fs.ts';

export interface ReadyCounts {
  title: string;
  workflows: number;
  decisions: number;
  actions: number;
  hasNotes: boolean;
  projectSlug: string | null;
  inbox: InboxItem[];
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function readyMessage(c: ReadyCounts): { title: string; body: string } {
  const made = [
    c.workflows ? plural(c.workflows, 'workflow') : '',
    c.decisions ? plural(c.decisions, 'decision') : '',
    c.actions ? plural(c.actions, 'action item') : '',
  ].filter(Boolean);
  const title = c.workflows ? 'Workflow processing finished' : c.hasNotes || made.length ? 'Notes ready' : 'Processing finished';
  const result = made.length ? `“${c.title}” produced ${made.join(', ')}.` : c.hasNotes ? `The notes for “${c.title}” are ready.` : `No repeatable task or notes were found in “${c.title}”.`;
  return { title, body: result + ' ' + inboxMessage(c.inbox) };
}

/** Only local library files participate, including questions from agents and assumptions from a rehearsal. */
export async function readInboxWorkflows(library: string, entries: readonly WorkflowEntry[]): Promise<InboxWorkflow[]> {
  return Promise.all(entries.map(async ({ slug, workflow }) => {
    const [questions, automation] = await Promise.all([readQuestions(library, slug), readAutomation(library, slug)]);
    return { workflow, questions, automation };
  }));
}

export async function readLibraryInbox(library: string): Promise<InboxItem[]> {
  const [entries, projects] = await Promise.all([listWorkflows(library), listProjects(library)]);
  return listInbox(await readInboxWorkflows(library, entries), projects.map((p) => p.project));
}

export async function readyCounts(library: string, recordingId: string, workflows: readonly string[]): Promise<ReadyCounts> {
  const dir = recordingDir(library, recordingId);
  const [session, rawNotes, inbox] = await Promise.all([
    readSession(dir).catch(() => null), readJsonIfExists(rec.notes(dir)), readLibraryInbox(library),
  ]);
  const notes = MeetingNotes.safeParse(rawNotes);
  return {
    title: session?.title ?? 'The recording', workflows: new Set(workflows).size,
    decisions: notes.success ? notes.data.decisions.length : 0, actions: notes.success ? notes.data.actions.length : 0,
    hasNotes: notes.success && Boolean(notes.data.summary.trim() || notes.data.facts.length || notes.data.qa.length || notes.data.topics.length || notes.data.actions.length || notes.data.decisions.length),
    projectSlug: session?.project ?? null, inbox,
  };
}
