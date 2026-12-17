// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Friendly names for the pipeline stages, and overall progress of a run.
import type { RunSummary, StageName } from '../../core/schemas.ts';
import type { ProcessingState, StageProgress } from '../../shared/api.ts';

export const STAGE_LABEL: Record<StageName, string> = {
  prepare: 'Prepare video',
  transcribe: 'Transcribe speech',
  keyframes: 'Find key moments',
  frames: 'Capture frames',
  perceive: 'Read the screens',
  evidence: 'Build the timeline',
  segment: 'Find tasks and questions',
  notes: 'Write meeting notes',
  extract: 'Write the steps',
  verify: 'Check against the evidence',
  assemble: 'Assemble the workflow',
  export: 'Write the workflow pack',
  automate: 'Prepare for automation',
  knowledge: 'Update project knowledge',
};

export const STAGE_HINT: Record<StageName, string> = {
  prepare: 'Probes the media and makes it seekable.',
  transcribe: 'Uses the imported transcript, or uses your selected speech model to transcribe each audio channel.',
  keyframes: 'Finds the moments the screen changed, anchored on clicks.',
  frames: 'Writes before/after frames with a click marker and a zoomed crop.',
  perceive: 'The perception engine reads each frame: app, screen, the clicked control, alerts.',
  evidence: 'Merges speech, clicks, apps and frames into one log.',
  segment: 'The reasoning engine finds each task and every question with its answer.',
  notes: 'Decisions, action items with owners, facts and risks.',
  extract: 'Turns each task into steps, decisions and parameters.',
  verify: 'A critic pass fixes steps that don’t match the evidence.',
  assemble: 'Attaches evidence, scores confidence and repairs the graph.',
  export: 'Writes SKILL.md, workflow.json and the cited frames.',
  automate: 'Writes an automation brief and dry-runs each workflow; gaps become questions for you.',
  knowledge: 'Merges decisions and facts into the project; repeats, changes and contradictions are flagged for review.',
};

/** Only count measured work. Each stage has the same weight, regardless of duration. */
export function overallProgress(p: ProcessingState): number {
  if (!p.stages.length || p.queued) return 0;
  let sum = 0;
  for (const s of p.stages) {
    if (s.status === 'done' || s.status === 'cached' || s.status === 'skipped') sum++;
    else if (s.status === 'running' && s.total > 0) sum += Math.min(1, Math.max(0, s.done / s.total));
  }
  return Math.min(p.running ? 0.99 : 1, sum / p.stages.length);
}

const units: Partial<Record<StageName, string>> = {
  extract: 'task', verify: 'task', automate: 'workflow', segment: 'section', notes: 'section',
  frames: 'frame', perceive: 'batch',
};

export function stageWork(s: StageProgress): string {
  if (s.total <= 0 || s.status !== 'running') return '';
  const label = units[s.stage];
  if (!label) return Math.min(100, Math.floor(s.done * 100 / s.total)) + '% of stage';
  return s.done + '/' + s.total + ' ' + label + (s.total === 1 ? '' : label === 'batch' ? 'es' : 's');
}

export function jobProgress(p: ProcessingState) {
  const active = p.queued ? undefined : p.stages.find(s => s.status === 'running');
  const complete = p.stages.filter(s => s.status === 'done' || s.status === 'cached').length;
  const skipped = p.stages.filter(s => s.status === 'skipped').length;
  const total = p.stages.length - skipped;
  const count = total ? complete + '/' + total + ' stages done' : '';
  const percent = Math.round(overallProgress(p) * 100) + '%';
  const label = p.queued ? 'Queued' : active ? STAGE_LABEL[active.stage] :
    p.stages.some(s => s.status === 'pending') ? 'Preparing' : 'Finishing';
  const work = active ? stageWork(active) : '';
  const summary = p.queued ? 'Waiting to process' : [count, skipped ? skipped + ' skipped' : '', total ? percent + ' overall' : ''].filter(Boolean).join(' · ');
  return { active, label, work, count, percent, summary };
}

/** The summary counts completed responses. Retrieving a saved response never increases the model count. */
export function runFigures(proc: ProcessingState | null, summary: RunSummary | null) {
  const previous = proc?.previous;
  const usage = proc?.summary ?? proc?.usage ?? summary;
  const calls = usage ? Math.max(0, usage.calls - usage.cachedCalls) : 0;
  const attempts = previous ? (previous.resume?.attempts ?? 1) + 1 : proc?.running ? 1 : summary?.resume?.attempts ?? 1;
  const added = previous ? Math.max(0, calls - (previous.calls - previous.cachedCalls)) : summary?.resume?.newCalls ?? calls;
  return { usage, calls, attempts, added };
}

export function resumeHint(summary: RunSummary | null) {
  const point = summary?.resume;
  if (point?.blocked === 'keyframes') return 'The saved frame selection cannot be reused. Check the frame limit in Settings → Advanced.';
  if (point?.blocked === 'frames') return 'The screenshots are missing or the recording timeline changed.';
  if (point?.blocked === 'extract') return 'Some saved drafts are missing or no longer match the current task inputs.';
  if (point?.blocked) return '“' + STAGE_LABEL[point.blocked] + '” needs to run again. Its inputs changed or its saved result is missing.';
  if (!point?.stage) return 'Resume checks for saved work before sending any new requests.';
  if (point.stage === 'extract' && point.total) {
    return 'Write the steps · ' + point.done + ' of ' + point.total + ' tasks saved. Resume checks and reuses matching drafts.';
  }
  return 'Stopped at “' + STAGE_LABEL[point.stage] + '”. Resume reuses matching work.';
}
