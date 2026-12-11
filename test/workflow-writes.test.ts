// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LibraryWrites } from '../src/main/library-writes.ts';

test('overlapping saves check the committed version and a failed save cannot block a retry', async () => {
  const queue = new LibraryWrites();
  const first = Promise.withResolvers<void>();
  let version = 1;
  const save = (expected: number, wait: Promise<void>) => queue.run('workflow', async () => {
    if (version !== expected) throw new Error('Version changed');
    await wait;
    return ++version;
  });
  const writing = save(1, first.promise);
  const late = save(1, Promise.resolve());
  assert.equal(await queue.run('another workflow', async () => version), 1);
  first.resolve();
  assert.equal(await writing, 2);
  await assert.rejects(late, /Version changed/);
  assert.equal(await save(2, Promise.resolve()), 3);
});
