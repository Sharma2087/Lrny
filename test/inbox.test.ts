// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { NOTES_SCHEMA } from '../src/core/constants.ts';
import { writeJson } from '../src/core/util/fs.ts';
import { listInbox, inboxAction, inboxMessage, inboxTotal } from '../src/core/inbox.ts';
import { readyCounts, readyMessage, readLibraryInbox } from '../src/core/ready.ts';
import { askQuestion } from '../src/core/questions.ts';
import { createRecording, writeWorkflowJson } from '../src/core/library.ts';
import type { Automation, Fact, OwnerQuestion } from '../src/core/schemas.ts';
import { tempDir } from './export-fixture.test.ts';
import { node, workflow } from './helpers.ts';

const q = (id: string, extra: Partial<OwnerQuestion> = {}): OwnerQuestion => ({
  id, question: 'What happens here?', status: 'open', source: 'agent', nodeId: null, assumption: null, confidence: null,
  answeredAt: null, askedAt: '2026-11-01', answer: null, why: null, by: null, answeredBy: null, ...extra,
});
const fact = (id: string, status: Fact['status'], ...flags: Fact['flags'][number]['kind'][]): Fact =>
  ({ id, status, flags: flags.map(kind => ({ kind })) } as Fact);

test('each flagged fact is counted once across draft, confirmed and multiple-flag cases', () => {
  const project = { slug: 'research', title: 'Research', facts: [
    fact('a', 'draft', 'changed', 'contradicts'), fact('b', 'draft'), fact('c', 'approved', 'contradicts'),
    fact('d', 'approved'), fact('e', 'rejected', 'contradicts'),
  ] };
  const list = listInbox([], [project]);
  assert.deepEqual(list.map(i => [i.kind, i.count, i.route.scope]), [['flagged', 2, 'flagged'], ['facts', 1, 'drafts']]);
  assert.deepEqual(list.map(i => i.title), ['Research', 'Research']);
  assert.equal(inboxTotal(list), 3);
});

test('a question with a dry-run assumption is one answer card, including one inherited from its step', () => {
  const wf = workflow([node('a'), node('b'), node('c')], []);
  const questions = [q('plain'), q('with', { assumption: 'Use A' }), q('inherits', { nodeId: 'b' }),
    q('done', { status: 'answered' }), q('dismissed', { status: 'dismissed' })];
  const automation = { workflowVersion: wf.version, createdAt: wf.createdAt, dryRun: { walkthrough: [
    { nodeId: 'b', outcome: 'unclear', assumption: 'Use B' }, { nodeId: 'c', outcome: 'unclear', assumption: 'Use C' },
  ] } } as Automation;
  const list = listInbox([{ workflow: wf, questions, automation }], []);
  assert.deepEqual(list.map(item => [item.kind, item.count, item.route.flow, item.route.scope]), [
    ['workflow', 1, 'review', undefined], ['questions', 1, 'answer', 'questions'], ['assumptions', 3, 'answer', 'assumptions'],
  ]);
  assert.equal(inboxTotal(list), 5);
  assert.equal(inboxAction(list[1]!), 'Answer questions');
});

test('empty libraries and fully reviewed projects have an explicit zero state', () => {
  const approved = workflow([], [], { status: 'approved' });
  const list = listInbox([{ workflow: approved, questions: [q('done', { status: 'answered' })], automation: null }],
    [{ slug: 'p', title: 'P', facts: [fact('a', 'approved')] }]);
  assert.deepEqual(list, []);
  assert.equal(inboxTotal(list), 0);
  assert.equal(inboxMessage(list), 'Nothing is waiting for review.');
});

test('recording notifications read the same whole-library inbox even for unrelated work', async () => {
  const library = await tempDir('vl-inbox-');
  const rec = await createRecording(library, 'Training');
  await writeWorkflowJson(library, workflow([node('a')], [], { slug: 'older', title: 'Earlier project' }));
  await askQuestion(library, 'older', { question: 'Which account receives the report?', source: 'agent', by: 'Codex', nodeId: null, why: null });
  const expected = await readLibraryInbox(library);
  const ready = await readyCounts(library, rec.id, []);
  assert.deepEqual(ready.inbox, expected);
  assert.equal(inboxTotal(expected), 2);
  assert.ok(readyMessage(ready).body.endsWith(inboxMessage(expected)));
});

test('a recording with only a fact has notes ready in its receipt', async () => {
  const library = await tempDir('vl-inbox-notes-');
  const recording = await createRecording(library, 'Fact only');
  await writeJson(join(recording.dir, 'notes.json'), {
    schema: NOTES_SCHEMA, recordingId: recording.id, createdAt: recording.session.createdAt,
    summary: '', topics: [], decisions: [], actions: [], qa: [], people: [], workflows: [],
    facts: [{ id: 'f1', kind: 'fact', text: 'Builds run locally.', speaker: null, t: null, quote: null, taskId: null }],
  });
  const receipt = readyMessage(await readyCounts(library, recording.id, []));
  assert.equal(receipt.title, 'Notes ready');
  assert.match(receipt.body, /notes for “Fact only” are ready/);
});
