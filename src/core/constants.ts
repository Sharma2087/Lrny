// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Plain constants shared by core and the renderer. No zod here, so the renderer bundle stays small.

export const SESSION_SCHEMA = 'visuallearner/session@1';
export const WORKFLOW_SCHEMA = 'visuallearner/workflow@1';
export const NOTES_SCHEMA = 'visuallearner/notes@1';
export const PROJECT_SCHEMA = 'visuallearner/project@1';
export const AUTOMATION_SCHEMA = 'visuallearner/automation@1';

export const STAGES = ['prepare', 'transcribe', 'keyframes', 'frames', 'perceive', 'evidence', 'segment', 'notes', 'extract', 'verify', 'assemble', 'export', 'automate', 'knowledge'] as const;

/** A project fact whose latest source is older than this is flagged as possibly out of date. */
export const STALE_DAYS = 120;
export type StageName = (typeof STAGES)[number];

/** Evidence weights for confidence = 1 - Π(1 - w·c). */
export const EVIDENCE_WEIGHT = { click: 0.9, qa: 0.9, screen: 0.8, speech: 0.5 } as const;
export const GRADE_VALUE = { high: 1, medium: 0.6, low: 0.3 } as const;
