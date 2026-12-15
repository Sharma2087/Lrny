// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkQueue } from '../src/core/work-queue.ts';

test('capture holds pending work, serializes jobs and respects cancel and duplicate starts', () => {
  const q = new WorkQueue();
  const started: string[] = [];
  const add = (id: string) => q.enqueue(id, () => started.push(id));
  add('one'); add('one'); add('two'); add('three'); add('four');
  assert.deepEqual(started,['one']);
  q.hold(true);
  q.finish('one');
  q.cancel('two');
  assert.deepEqual(started,['one']);
  q.hold(false);
  q.finish('old');
  assert.deepEqual(started,['one','three']);
  q.finish('three');
  assert.deepEqual(started,['one','three','four']);
});
