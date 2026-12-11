// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHash, routeHash, type Route } from '../src/shared/routes.ts';

test('review and answer links preserve their project or workflow and the underlying tab', () => {
  const routes: Route[] = [
    { view: 'workflow', slug: 'triage', tab: 'steps', flow: 'review' },
    { view: 'workflow', slug: 'triage', tab: 'automation', flow: 'answer' },
    { view: 'project', slug: 'release', tab: 'knowledge', flow: 'review' },
    { view: 'project', slug: 'release', tab: 'automation', flow: 'answer' },
  ];
  for (const route of routes) assert.deepEqual(parseHash(routeHash(route)), route);
});

test('ordinary deep links retain the original behavior and unknown flows are ignored', () => {
  assert.deepEqual(parseHash('#/project/board/ask'), { view: 'project', slug: 'board', tab: 'ask' });
  assert.deepEqual(parseHash('#/workflow/board?flow=anything'), { view: 'workflow', slug: 'board', tab: 'steps' });
});

test('inbox links preserve the selected work and ignore a scope belonging to another flow', () => {
  for (const scope of ['questions', 'assumptions'] as const) {
    const w = { view: 'workflow', slug: 'ops sync', tab: 'automation', flow: 'answer', scope } as const;
    assert.deepEqual(parseHash(routeHash(w)), w);
  }
  for (const scope of ['drafts', 'flagged'] as const) {
    const p = { view: 'project', slug: 'operations', tab: 'knowledge', flow: 'review', scope } as const;
    assert.deepEqual(parseHash(routeHash(p)), p);
  }
  assert.deepEqual(parseHash('#/workflow/triage/automation?flow=answer&scope=flagged'), { view: 'workflow', slug: 'triage', tab: 'automation', flow: 'answer' });
  assert.deepEqual(parseHash('#/project/lib?scope=drafts'), { view: 'project', slug: 'lib', tab: 'knowledge' });
  assert.deepEqual(parseHash('#/project/lib?flow=review&scope=questions'), { view: 'project', slug: 'lib', tab: 'knowledge', flow: 'review' });
});

test('a damaged encoded link returns to the Library', () => {
  assert.deepEqual(parseHash('#/workflow/%ZZ?flow=answer&scope=questions'), { view: 'library' });
});

test('search links preserve exact step, fact, question, note and capture choice including punctuation', () => {
  const routes: Route[] = [
    { view: 'workflow', slug: 'a & b', tab: 'steps', nodeId: 'n #1%' },
    { view: 'workflow', slug: 'a & b', tab: 'automation', questionId: 'q/?x+' },
    { view: 'project', slug: 'ops', tab: 'knowledge', factId: 'k:2' },
    { view: 'project', slug: 'ops', tab: 'ask', askId: 'ask:1' },
    { view: 'recording', id: 'stand up', noteId: 'action:a/2&3' },
    { view: 'recording', id: 'stand up', noteId: 'summary' },
    { view: 'record', mode: 'link' }, { view: 'record', mode: 'screen' }, { view: 'record' },
  ];
  for (const r of routes) assert.deepEqual(parseHash(routeHash(r)), r);
});
