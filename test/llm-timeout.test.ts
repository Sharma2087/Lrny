// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runProcess } from '../src/core/llm/proc.ts';

test('a silent worker is terminated before the hard timeout', async () => {
  await assert.rejects(runProcess(process.execPath, ['-e', 'setInterval(()=>{},5000)'], {
    timeoutMs: 5000, idleTimeoutMs: 350, label: 'Test worker',
  }), /sent no progress/);
});

test('progress extends the idle window but never the hard deadline', async () => {
  const script = 'setInterval(()=>console.log("progress"),80);';
  const complete = await runProcess(process.execPath, ['-e', script + 'setTimeout(()=>process.exit(0),1250)'], {
    idleTimeoutMs: 900, timeoutMs: 4000,
  });
  assert.equal(complete.code, 0);
  await assert.rejects(runProcess(process.execPath, ['-e', script], {
    idleTimeoutMs: 900, timeoutMs: 1300,
  }), /did not answer within/);
});
