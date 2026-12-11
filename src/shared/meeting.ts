// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { MeetingItem, MeetingReview, MeetingSuggestion } from '../core/schemas.ts';

export const outcomeLabels = { procedure: 'Procedure', knowledge: 'Project knowledge', automation: 'Automation proposal', action: 'One-time action' } as const;

export type MeetingListEntry = Pick<MeetingReview, 'id' | 'title' | 'createdAt'>;
export interface HandoffPreview { token: string; path: string; markdown: string; name: string }
export interface ProjectHandoff { name: string; title: string }
export interface HandoffTarget { folder: string; agent: 'claude' | 'agents' }
export interface MeetingRoute { id: string; version: number; item: string; project: string }
export interface MeetingEngine { label: string; token: string; local: boolean; allowed: boolean }

export function emptySuggestion(cue: number): MeetingSuggestion {
  return { kind: 'procedure', title: '', context: '', lines: [], check: '', decision: null, question: null, cues: [cue] };
}

/** Keep unanswered questions in private review. A person can explicitly specify a stop-and-ask instruction. */
export function handoffProblem(item: MeetingItem): string | null {
  if (item.kind === 'action') return 'One-time actions stay with the meeting.';
  if (!item.title.trim() || !item.lines.some(line => line.trim())) return 'Add a title and the wording to share.';
  if (item.kind === 'procedure' && (!item.context.trim() || !item.check.trim())) return 'Specify when to use the procedure and how to check the result.';
  if (item.decision && (!item.decision.condition.trim() || !item.decision.yes.trim() || !item.decision.no.trim())) return 'Complete both decision paths. Use a stop condition for an unknown path.';
  if (item.question?.trim() && !item.answer.trim()) return 'Answer the open question or specify who must decide before work continues.';
  return null;
}

/** One passage on either side gives the reviewer context. Only the original indices are citations. */
export function surroundingPassages(indices: readonly number[], count: number): { index: number; cited: boolean }[] {
  const cited = new Set(indices.filter(i => Number.isInteger(i) && i >= 0 && i < count));
  const visible = new Set(cited);
  for (const i of cited) {
    if (i > 0) visible.add(i - 1);
    if (i + 1 < count) visible.add(i + 1);
  }
  return [...visible].sort((a, b) => a - b).map(index => ({ index, cited: cited.has(index) }));
}
