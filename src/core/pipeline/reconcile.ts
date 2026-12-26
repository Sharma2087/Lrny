// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stage "knowledge" (reasoning + code): merges one recording's notes into its project. The model only pairs each new
// item with an existing fact (same / updates / contradicts / new); applyReconcile() in core/knowledge.ts does the merge.
import { activeFacts, factLine, factState, type NewItem } from '../knowledge.ts';
import type { LLMProvider } from '../llm/types.ts';
import { ReconcileResult, type Project } from '../schemas.ts';
import { RECONCILE_SYSTEM } from './prompts.ts';

export interface ReconcileCall {
  pairs: ReconcileResult['pairs'];
  /** False when no model call was needed (an empty project, or nothing new). */
  called: boolean;
  inputTokens: number;
  outputTokens: number;
  cached: boolean;
}

export async function reconcileItems(provider: LLMProvider, project: Project, items: readonly NewItem[], recordingTitle: string, signal?: AbortSignal): Promise<ReconcileCall> {
  // A narrowly scoped lesson must not be treated as a project-wide recording rule.
  const existing = activeFacts(project).filter(f => !f.sources.some(s => s.learning?.step || (s.learning && f.status !== 'approved')));
  if (!existing.length || !items.length) {
    return { pairs: items.map((i) => ({ newId: i.id, existingId: null, relation: 'new' as const, note: null })), called: false, inputTokens: 0, outputTokens: 0, cached: false };
  }
  const recordedAt = items[0]?.source.recordedAt.slice(0, 10) ?? '';
  const prompt = [
    `PROJECT “${project.title}”${project.description ? `: ${project.description}` : ''}`,
    '',
    'EXISTING FACTS',
    ...existing.map((f) => `${factLine(f)} — last said ${factState(f).lastSeen?.slice(0, 10) ?? 'unknown'}`),
    '',
    `NEW ITEMS from “${recordingTitle}” (recorded ${recordedAt})`,
    ...items.map((i) => factLine(i)),
    '',
    `Return one pair for every new item id: ${items.map((i) => i.id).join(', ')}.`,
  ].join('\n');
  const r = await provider.generate({ system: RECONCILE_SYSTEM, prompt, images: [], schema: ReconcileResult, schemaName: 'reconcile_facts', signal });
  return { pairs: r.value.pairs, called: true, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, cached: r.cached };
}
