// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Folds the CLI's JSON-lines progress events into the ProcessingState the app shows (pure; shared by main and tests).
import type { ProgressEvent } from './schemas.ts';
import type { ProcessingState } from '../shared/api.ts';

export function applyEvent(state: ProcessingState, e: ProgressEvent): void {
  const stage = 'stage' in e && e.stage ? state.stages.find((s) => s.stage === e.stage) : undefined;
  switch (e.type) {
    case 'stage':
      if (!stage) return;
      if (e.status === 'start') stage.startedAt = Date.now();
      stage.status = e.status === 'start' ? 'running' : e.status;
      if (e.seconds !== undefined) stage.seconds = e.seconds;
      break;
    case 'progress':
      if (!stage) return;
      stage.done = e.done;
      stage.total = e.total;
      if (e.message) stage.message = e.message;
      break;
    case 'warning':
      state.warnings.push({ message: e.message, fix: e.fix ?? null });
      break;
    case 'usage':
      state.usage = { calls: e.calls, cachedCalls: e.cachedCalls, inputTokens: e.inputTokens, outputTokens: e.outputTokens };
      break;
    case 'result':
      state.summary = e.summary;
      state.workflows = e.workflows;
      break;
    case 'error':
      if (e.summary) state.summary = e.summary;
      state.error = { message: e.message, fix: e.fix };
      break;
    case 'log':
      break;
  }
}
