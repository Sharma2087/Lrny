// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STAGES } from '../src/core/constants.ts';
import { applyEvent } from '../src/core/progress.ts';
import type { ProcessingState } from '../src/shared/api.ts';
import { jobProgress, overallProgress, stageWork, resumeHint, runFigures } from '../src/renderer/views/stages.ts';

function job(): ProcessingState {
  return {
    recordingId: 'demo', running: true, warnings: [], error: null, summary: null, workflows: [],
    usage: { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 },
    stages: STAGES.map(stage => ({ stage, status: 'pending', done: 0, total: 0, seconds: null, message: null })),
  };
}

test('the Library distinguishes finished stages, extraction tasks and the overall estimate', () => {
  const p = job();
  for (const stage of STAGES.slice(0, 8)) applyEvent(p, {type: 'stage', stage, status: stage === 'prepare' ? 'cached' : 'done'});
  applyEvent(p, {type: 'stage', stage: 'extract', status: 'start'});
  const start = jobProgress(p).active?.startedAt;
  assert.ok(start);
  assert.equal(overallProgress(p), 8/14);
  applyEvent(p, {type:'progress', stage:'extract', done:0, total:5});
  assert.equal(jobProgress(p).work, '0/5 tasks');
  applyEvent(p, {type:'progress', stage:'extract', done:4, total:5});
  const readout = jobProgress(p);
  assert.equal(readout.active?.startedAt, start);
  assert.equal(readout.label, 'Write the steps');
  assert.equal(readout.work, '4/5 tasks');
  assert.equal(readout.summary, '8/14 stages done · 63% overall');
});

test('queue, skipped, failed, partial and finishing states never imply unmeasured completion', () => {
  const p = job();
  assert.equal(jobProgress({...p, queued:true}).label, 'Queued');
  p.stages[3]!.status = 'skipped';
  p.stages[4]!.status = 'failed';
  assert.equal(jobProgress(p).count, '0/13 stages done');
  assert.match(jobProgress(p).summary, /1 skipped/);
  assert.equal(stageWork({...p.stages[4]!, status:'running', done:1, total:2}), '1/2 batches');
  assert.equal(stageWork({...p.stages[1]!, status:'running', done:31, total:100}), '31% of stage');
  for (const s of p.stages) s.status = 'done';
  assert.equal(jobProgress(p).percent, '99%');
  p.running = false;
  assert.equal(overallProgress(p), 1);
});

test('failure and retries show cumulative usage while excluding local cache hits', () => {
  const p = job();
  const previous = {
    startedAt: '2026-01-01', finishedAt: '2026-01-02', seconds: 2786, error: 'Timeout', fix: null,
    calls: 24, cachedCalls: 0, inputTokens: 4110000, outputTokens: 69000,
    resume: { stage: 'extract' as const, attempts: 1, done: 3, total: 4, newCalls: 24, blocked: null, frameLimit: 160 },
  };
  applyEvent(p, { type:'error', message:'Timeout', fix:null, summary:previous });
  assert.match(resumeHint(p.summary), /3 of 4 tasks saved/);
  const next = { ...job(), previous };
  applyEvent(next,{ type:'usage', calls:27, cachedCalls:3, inputTokens:4110000, outputTokens:69000 });
  const view = runFigures(next, previous);
  assert.equal(view.calls, 24);
  assert.equal(view.added, 0);
  assert.equal(view.attempts, 2);
  assert.equal(view.usage?.inputTokens, 4110000);
});
