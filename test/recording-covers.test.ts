// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { recordingCovers } from '../src/core/recording-covers.ts';
import type { Evidence, WorkflowSource } from '../src/core/schemas.ts';
import { node, workflow } from './helpers.ts';

const source = (recordingId: string): WorkflowSource => ({ recordingId, title: recordingId, taskId: 'task', start: 0, end: 10, mode: 'shown' });
const citation = (kind: Evidence['kind'], frameId: string, recordingId: string | null = null): Evidence =>
  ({ kind, grade: 'high', frameId, recordingId, t: 1, qaId: null, clickId: null, quote: null });

test('the recording cover prefers a clicked control, including older single-source evidence', () => {
  const wf = workflow([node('step', 'action', 'Open', { evidence: [citation('screen', 'f001'), citation('click', 'f012')] })], [], { sources: [source('one')] });
  assert.equal(recordingCovers([wf]).get('one'), 'f012');
});

test('a cover requires a safe generated frame ID with an unambiguous source', () => {
  const wf = workflow([node('step', 'action', 'Open', { evidence: [
    citation('screen', 'f008'), citation('click', '../photo', 'one'), citation('screen', 'f026', 'missing'), citation('screen', 'f102', 'two'),
  ] })], [], { sources: [source('one'), source('two')] });
  assert.deepEqual([...recordingCovers([wf])], [['two', 'f102']]);
});
