// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Model work may run for minutes. Commit only against the workflow revision it actually read.
import { writeAutomation } from '../export/automation.ts';
import { refreshPack, saveReviewBaseline, writePack, type PackInputs } from '../export/pack.ts';
import { readWorkflow, writeWorkflowJson } from '../library.ts';
import { askQuestion, readQuestions } from '../questions.ts';
import type { Automation, Workflow } from '../schemas.ts';
import { sameRehearsalInputs } from '../workflow-review.ts';
import { withWorkflowWrite } from '../workflow-write.ts';
import { automationGaps } from './automate.ts';

export interface Publication {
  saved: boolean;
  current: Workflow | null;
}

export async function publishProcessedPack(library: string, next: Workflow, expected: Workflow | null, inputs: PackInputs): Promise<Publication> {
  return withWorkflowWrite(library, next.slug, async () => {
    const current = await readWorkflow(library, next.slug).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (current?.version !== expected?.version || current?.updatedAt !== expected?.updatedAt) return { saved: false, current };
    if (current?.status === 'approved' && next.status === 'draft') {
      await saveReviewBaseline(library, current);
      // Readers must see the draft marker before any of its new instructions or frames.
      await writeWorkflowJson(library, next);
    }
    let wf = next;
    if (current && wf.version <= current.version && !sameRehearsalInputs(current, wf)) wf = { ...wf, version: current.version + 1 };
    await writePack(library, wf, inputs);
    return { saved: true, current: wf };
  });
}

/** Preserve a later edit or approval if a slow model finishes with the earlier workflow still in memory. */
export async function publishAutomation(library: string, before: Workflow, brief: Automation): Promise<number | null> {
  return withWorkflowWrite(library, before.slug, async () => {
    const current = await readWorkflow(library, before.slug);
    if (!sameRehearsalInputs(before, current)) return null;
    let added = 0;
    const automation = { ...brief, workflowVersion: current.version };
    for (const g of automationGaps(automation, await readQuestions(library, current.slug))) {
      const result = await askQuestion(library, current.slug, {
        question: g.question, nodeId: g.nodeId, why: g.why, source: 'dry-run',
        by: 'Dry run', assumption: g.assumption, confidence: g.confidence,
      });
      if (result.added) added++;
    }
    await writeAutomation(library, current, automation, await readQuestions(library, current.slug));
    await refreshPack(library, current);
    return added;
  });
}
