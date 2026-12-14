// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// NativeWorkerHost with real eval workers: replies, hard budgets, reported errors, crashes, fatal init.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CaptureError } from '../src/main/capture/types.ts';
import { NativeWorkerHost, type WorkerMain } from '../src/main/capture/worker-host.ts';

/** A test worker: replies `x * 2`; `slow` busy-waits `ms`; `fail` reports an error; `crash` throws in the handler. */
const testWorker: WorkerMain = (_req, wt) => {
  const port = wt.parentPort;
  if (!port) return;
  const data = wt.workerData as { fatal?: boolean };
  if (data.fatal) {
    port.postMessage({ type: 'fatal', code: 'control-native', message: 'library missing' });
    return;
  }
  port.on('message', (m: { type: string; id: number; deadline: number; x?: number; ms?: number }) => {
    if (m.type === 'slow') {
      const end = Date.now() + (m.ms ?? 0);
      while (Date.now() < end) {
        // busy, like a blocked native call
      }
    }
    if (m.type === 'fail') return port.postMessage({ type: 'result', id: m.id, ok: false, code: 'accessibility', message: 'no permission' });
    if (m.type === 'crash') throw new Error('boom');
    if (m.type === 'deadline') return port.postMessage({ type: 'result', id: m.id, ok: true, data: m.deadline });
    port.postMessage({ type: 'result', id: m.id, ok: true, data: (m.x ?? 0) * 2 });
  });
};

test('replies resolve; requests carry a deadline', async (t) => {
  const host = new NativeWorkerHost({ name: 'test', main: testWorker, workerData: {}, budgetMs: 1000 });
  t.after(() => host.close());
  assert.equal(await host.request<number>({ type: 'echo', x: 21 }), 42);
  const before = Date.now();
  const deadline = await host.request<number>({ type: 'deadline' });
  assert.ok(deadline !== null && deadline >= before + 900 && deadline <= Date.now() + 1000);
});

test('a slow worker resolves null within the budget, and the host recovers', async (t) => {
  const host = new NativeWorkerHost({ name: 'test', main: testWorker, workerData: {}, budgetMs: 80, stuckMs: 400 });
  t.after(() => host.close());
  assert.equal(await host.request<number>({ type: 'echo', x: 1 }, 2000), 2); // warm up the thread
  const t0 = Date.now();
  assert.equal(await host.request({ type: 'slow', ms: 300 }), null);
  assert.ok(Date.now() - t0 < 250, 'returned at the budget, not when the worker finished');
  // Wait for an actual reply behind the timed-out work. A fixed sleep assumes a free CPU.
  assert.equal(await host.request<number>({ type: 'echo', x: 3 }, 2000), 6);
  // The recovered worker must answer within the original 80 ms budget.
  assert.equal(await host.request<number>({ type: 'echo', x: 5 }), 10);
  // stuck for longer than stuckMs: the worker is replaced and later requests still work
  assert.equal(await host.request({ type: 'slow', ms: 2000 }), null);
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(await host.request<number>({ type: 'echo', x: 7 }, 2000), 14);
});

test('worker-reported errors reject with their code; crashes reject and the worker respawns', async (t) => {
  const host = new NativeWorkerHost({ name: 'test', main: testWorker, workerData: {}, budgetMs: 2000, maxRestarts: 1 });
  t.after(() => host.close());
  await assert.rejects(host.request({ type: 'fail' }), (e: unknown) => e instanceof CaptureError && e.code === 'accessibility');
  await assert.rejects(host.request({ type: 'crash' }), (e: unknown) => e instanceof CaptureError && e.code === 'control-worker');
  assert.equal(await host.request<number>({ type: 'echo', x: 2 }), 4);
  await assert.rejects(host.request({ type: 'crash' }), (e: unknown) => e instanceof CaptureError && e.code === 'control-worker');
  await assert.rejects(host.request({ type: 'echo', x: 2 }), (e: unknown) => e instanceof CaptureError && e.code === 'control-unavailable');
});

test('a worker that cannot initialise disables the probe', async (t) => {
  const host = new NativeWorkerHost({ name: 'test', main: testWorker, workerData: { fatal: true }, budgetMs: 2000 });
  t.after(() => host.close());
  await assert.rejects(host.request({ type: 'echo', x: 1 }), (e: unknown) => e instanceof CaptureError && e.code === 'control-native');
  await assert.rejects(host.request({ type: 'echo', x: 1 }), /library missing/);
  assert.ok(host.disabled);
});

test('close settles waiting requests with null', async (t) => {
  const host = new NativeWorkerHost({ name: 'test', main: testWorker, workerData: {}, budgetMs: 5000 });
  t.after(() => host.close());
  const p = host.request({ type: 'slow', ms: 500 });
  await new Promise((r) => setTimeout(r, 20));
  await host.close();
  assert.equal(await p, null);
  assert.equal(await host.request({ type: 'echo', x: 1 }), null);
});
