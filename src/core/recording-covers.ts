// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Workflow } from './schemas.ts';

/** A recording's cover comes from an actual cited moment in that recording. Prefer a demonstrated click. */
export function recordingCovers(workflows: readonly Workflow[]): Map<string, string> {
  const best = new Map<string, { frame: string; rank: number }>();
  for (const workflow of workflows) {
    const ids = new Set(workflow.sources.map(source => source.recordingId));
    for (const node of workflow.nodes) {
      for (const evidence of node.evidence) {
        if (!evidence.frameId || !/^f\d+$/.test(evidence.frameId)) continue;
        if (evidence.kind !== 'click' && evidence.kind !== 'screen') continue;
        const id = evidence.recordingId ?? (ids.size === 1 ? workflow.sources[0]?.recordingId : null);
        if (!id || !ids.has(id)) continue;
        const rank = (evidence.kind === 'click' ? 4 : 0) + (node.confirmed ? 2 : 0) + node.confidence;
        if (!best.has(id) || rank > best.get(id)!.rank) best.set(id, { frame: evidence.frameId, rank });
      }
    }
  }
  return new Map([...best].map(([id, cover]) => [id, cover.frame]));
}
