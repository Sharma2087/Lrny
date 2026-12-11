// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factsForReview, orderReview } from '../src/core/guided-review.ts';
import type { Fact } from '../src/core/schemas.ts';

test('review orders contradictions, flags and then confidence, preserves tied source order and input', () => {
  const cards = [
    { id: 'unscored', confidence: null }, { id: 'first tie', confidence: .8 }, { id: 'second tie', confidence: .8 },
    { id: 'changed', flagged: true }, { id: 'low', confidence: .1 }, { id: 'conflict', contradiction: true, confidence: .95 },
  ];
  assert.deepEqual(orderReview(cards, c => c).map(c => c.id), ['conflict', 'changed', 'low', 'first tie', 'second tie', 'unscored']);
  assert.equal(cards[0]?.id, 'unscored');
  assert.deepEqual(orderReview([], () => ({})), []);
});

test('a project review includes disputed approved facts once and excludes settled and rejected facts', () => {
  function fact(id: string, status: Fact['status'], kinds: Fact['flags'][number]['kind'][]): Fact {
    return { id, status, flags: kinds.map(kind => ({ kind })), kind: 'fact' } as Fact;
  }
  const facts = [fact('a', 'draft', []), fact('b', 'approved', ['contradicts', 'changed']), fact('c', 'rejected', ['contradicts']),
    fact('d', 'approved', []), fact('e', 'draft', ['changed'])];
  assert.deepEqual(factsForReview(facts).map(f => f.id), ['b', 'e', 'a']);
});
