// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


import test from 'node:test';
import assert from 'node:assert/strict';
import { ChunkQueue, MAX_PENDING_BYTES } from '../src/shared/recorder.ts';

test('waiting for a write blocks every subsequent chunk, overflow retains only the prefix', async () => {
  const q = new ChunkQueue();
  const seen: number[] = [];
  let stopped = 0;
  const stop = () => stopped++;
  const send = async (n: number) => { seen.push(n); return true; };
  q.enqueue(new Blob(['a']), send, stop);
  q.enqueue(new Blob(['b']), send, stop);
  q.enqueue({ size: MAX_PENDING_BYTES } as Blob, send, stop);
  q.enqueue(new Blob(['c']), send, stop);
  assert.equal(q.bytes, 2);
  assert.equal(stopped, 1);
  await q.pending;
  assert.deepEqual(seen, [0, 1]);
  assert.equal(q.issue, 'backlog');
  assert.equal(q.bytes, 0);
});

test('a failed write stops capture and drops later chunks without reporting them saved', async () => {
  const q = new ChunkQueue();
  let count = 0;
  for (let i = 0; i < 3; i++) q.enqueue(new Blob(['a']), async () => { count++; throw new Error('disk'); }, () => {});
  await q.pending;
  assert.equal(q.next, 0);
  assert.equal(q.bytes, 0);
  assert.equal(count, 1);
  assert.equal(q.issue, 'write');
});
