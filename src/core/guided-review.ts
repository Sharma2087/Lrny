// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { FactScope } from '../shared/routes.ts';
import type { Fact } from './schemas.ts';

interface ReviewPriority {
  contradiction?: boolean;
  flagged?: boolean;
  confidence?: number | null;
}

/** Keep source order among ties, including facts for which no confidence was recorded. */
export function orderReview<T>(items: readonly T[], priority: (item: T) => ReviewPriority): T[] {
  const rank = (p: ReviewPriority) => p.contradiction ? 0 : p.flagged ? 1 : 2;
  return items.toSorted((a, b) => {
    const pa = priority(a);
    const pb = priority(b);
    return rank(pa) - rank(pb) || (pa.confidence ?? Infinity) - (pb.confidence ?? Infinity) || 0;
  });
}

export function awaitsFactReview(f: Fact): boolean {
  return f.status === 'draft' || (f.status === 'approved' && f.flags.length > 0);
}

export function factsForReview(facts: readonly Fact[], scope: 'all' | FactScope = 'all'): Fact[] {
  const pending = facts.filter(f => awaitsFactReview(f) && (scope === 'all' || (scope === 'flagged') === Boolean(f.flags.length)));
  return orderReview(pending, (f) => ({
    contradiction: f.flags.some((flag) => flag.kind === 'contradicts'),
    flagged: f.flags.length > 0,
  }));
}
