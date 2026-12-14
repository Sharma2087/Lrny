// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followRoute, setupScope, type Navigation } from '../src/shared/navigation.ts';
import { parseHash, routeHash } from '../src/shared/routes.ts';

test('a project capture keeps its destination through mode switches and settings, isolated from unrelated work', () => {
  for (const path of ['#/record?mode=screen&project=ops', '#/import?project=ops']) {
    assert.equal(routeHash(parseHash(path)), path);
    const completed = journey('#/project/ops/recordings', path, '#/recording/new');
    assert.deepEqual(completed.parents.map(routeHash), ['#/project/ops/recordings']);
    assert.equal(setupScope(completed, false), null);
    const nav = journey('#/project/ops/recordings', path, '#/settings/engines');
    assert.deepEqual(nav.parents.map(routeHash), ['#/project/ops/recordings', path]);
    assert.equal(setupScope(nav, false), path.startsWith('#/import') ? 'import:ops' : 'record:ops');
    assert.notEqual(setupScope(nav, false), setupScope(journey(path.replace('ops','sales')), false));
  }
  assert.equal(setupScope(journey('#/record?mode=screen&project=ops','#/record?mode=link&project=ops'), false),'record:ops');
  assert.equal(setupScope(journey('#/record?project=ops'), true),null);
  assert.equal(setupScope(journey('#/record?project=..%2Fother'), false),'record');
});

function journey(first: string, ...rest: string[]) {
  return rest.reduce<Navigation>((nav, path) => followRoute(nav, parseHash(path)), { route: parseHash(first), parents: [] });
}

test('a project workflow returns to the original tab and then the original collection', () => {
  const nav = journey('#/library/projects', '#/project/ops/knowledge', '#/project/ops/recordings', '#/workflow/deploy/steps', '#/workflow/deploy/automation');
  assert.deepEqual(nav.parents.map(routeHash), ['#/library/projects', '#/project/ops/recordings']);
  const project = followRoute(nav, nav.parents.at(-1)!);
  assert.deepEqual(project.parents.map(routeHash), ['#/library/projects']);
  assert.deepEqual(followRoute(project, project.parents[0]!).parents, []);
});

test('recording, meeting and step links retain their source without reopening an approval', () => {
  const nav = journey('#/library/recordings', '#/recording/a', '#/workflow/retry/steps?flow=review', '#/project/ops/agents');
  assert.deepEqual(nav.parents.map(routeHash), ['#/library/recordings', '#/recording/a', '#/workflow/retry']);
  const meeting = journey('#/meetings/m1', '#/project/ops/agents', '#/settings/agents', '#/settings/engines');
  assert.deepEqual(meeting.parents.map(routeHash), ['#/meetings/m1', '#/project/ops/agents']);
  assert.deepEqual(followRoute(meeting, parseHash('#/meetings/m1')).parents, []);
});

test('history is bounded, skips cycles and resets at unrelated pages', () => {
  const nav = journey('#/library', ...Array.from({ length: 20 }, (_, i) => '#/workflow/task-' + i + '/steps'));
  assert.equal(nav.parents.length, 6);
  assert.equal(followRoute(nav, nav.parents[3]!).parents.length, 3);
  assert.deepEqual(followRoute(nav, { view: 'record' }).parents, []);
});

test('setup drafts survive only the matching form and settings detour', () => {
  const record = journey('#/record?mode=link', '#/record?mode=screen', '#/settings/recording');
  assert.equal(setupScope(record, false), 'record');
  assert.equal(setupScope(record, true), null);
  assert.equal(setupScope(journey('#/import', '#/settings/engines', '#/settings/privacy'), false), 'import');
  assert.equal(setupScope(journey('#/import', '#/recording/r1'), false), null);
  assert.equal(setupScope(journey('#/import', '#/library', '#/settings/engines'), false), null);
  assert.equal(setupScope(journey('#/project/ops/ask', '#/settings/engines'), false), 'ask:ops');
  assert.equal(setupScope(journey('#/project/ops/ask', '#/project/team/ask'), false), 'ask:team');
  assert.equal(setupScope(journey('#/project/ops/ask', '#/project/ops/agents'), false), null);
});

test('project agents keeps the workflow selected on arrival, including a return from review', () => {
  const path = '#/project/ops/agents?skill=restart-runner';
  const nav = journey('#/project/ops/recordings', '#/workflow/restart-runner/steps?flow=review', path);
  assert.equal(routeHash(nav.route), path);
  assert.equal(routeHash(parseHash('#/project/ops/agents?skill=..%2Fother')), '#/project/ops/agents');
  assert.equal(routeHash(parseHash('#/project/ops/ask?skill=restart-runner')), '#/project/ops/ask');
});
