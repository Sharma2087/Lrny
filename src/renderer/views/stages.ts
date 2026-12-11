// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Friendly names for the pipeline stages, and overall progress of a run.
import type { StageName } from '../../core/schemas.ts';
import type { ProcessingState } from '../../shared/api.ts';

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

/** 0..1 across all stages; a running stage counts by its own progress. */
export function overallProgress(p: ProcessingState): number {
  if (!p.stages.length) return 0;
  let sum = 0;
  for (const s of p.stages) {
    if (s.status === 'done' || s.status === 'cached' || s.status === 'skipped') sum += 1;
    else if (s.status === 'running') sum += s.total > 0 ? Math.min(0.95, s.done / s.total) : 0.3;
  }
  return sum / p.stages.length;
}
