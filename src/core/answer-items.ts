// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { OwnerQuestion } from './schemas.ts';
import type { Understanding } from './understanding.ts';

/** One thing to settle: an open question (with or without an assumption), or a dry-run assumption with no question yet. */
export interface FlowItem {
  key: string;
  slug: string;
  /** Shown when the flow spans several workflows. */
  workflowTitle: string | null;
  step: { nodeId: string; number: string; title: string } | null;
  question: OwnerQuestion | null;
  assumption: { text: string; confidence: number | null; because: string | null } | null;
}

export function flowItems(u: Pick<Understanding, 'needs' | 'assumed'>, slug: string, stepOf: (nodeId: string | null) => FlowItem['step'], workflowTitle: string | null = null): FlowItem[] {
  const fromQuestions: FlowItem[] = u.needs.map((q) => {
    // A question asked without an assumption still gets the one the dry run made on its step, if it made one.
    const walked = q.assumption ? null : u.assumed.find((a) => a.questionId === q.id && a.id !== q.id);
    return {
      key: `${slug}:${q.id}`,
      slug,
      workflowTitle,
      step: stepOf(q.nodeId),
      question: q,
      assumption: q.assumption ? { text: q.assumption, confidence: q.confidence, because: q.why } : walked ? { text: walked.text, confidence: walked.confidence, because: walked.because } : null,
    };
  });
  const fromDryRun: FlowItem[] = u.assumed
    .filter((a) => a.questionId === null)
    .map((a) => ({ key: `${slug}:${a.id}`, slug, workflowTitle, step: stepOf(a.nodeId), question: null, assumption: { text: a.text, confidence: a.confidence, because: a.because } }));
  return [...fromQuestions, ...fromDryRun];
}

