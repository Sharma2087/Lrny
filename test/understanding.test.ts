// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What is known, what was assumed and what is needed from the owner: one view from a workflow, its dry run and its
// questions. Also: assumptions on questions survive the append-only log, and lines written before they existed read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAssumption, foldQuestions } from '../src/core/questions.ts';
import { AUTOMATION_SCHEMA, Automation, Gap, type OwnerQuestion, type Workflow } from '../src/core/schemas.ts';
import { cleanDryRun, workflowForPrompt } from '../src/core/pipeline/automate.ts';
import { renderAutomationMd } from '../src/core/export/automation.ts';
import { confidenceBand, understand, understandProject, workflowReadiness } from '../src/core/understanding.ts';
import { triageWorkflow } from './export-fixture.test.ts';

const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-02T10:00:00.000Z';
const T2 = '2026-11-03T10:00:00.000Z';

const steps = (wf: Workflow) => wf.nodes.filter((n) => n.type === 'action' || n.type === 'check' || n.type === 'decision');

function automation(wf: Workflow, walk: Record<string, { outcome: 'ready' | 'unclear' | 'blocked'; assumption?: string; confidence?: number }>, verdict: 'ready' | 'needs-answers' | 'not-ready' = 'needs-answers'): Automation {
  return Automation.parse({
    schema: AUTOMATION_SCHEMA,
    slug: wf.slug,
    workflowVersion: wf.version,
    createdAt: T1,
    engine: 'fake',
    brief: { summary: 's', trigger: { kind: 'event', description: 'd', signals: [] }, inputs: [], outputs: [], systems: [], steps: [], rules: [], exceptions: [], askHuman: [], gaps: [] },
    dryRun: { scenario: 'x', inputs: [], walkthrough: steps(wf).map((n) => ({ nodeId: n.id, note: 'note', outcome: 'ready', ...(walk[n.id] ?? {}) })), verdict, gaps: [] },
  });
}

const question = (o: Partial<OwnerQuestion> & Pick<OwnerQuestion, 'id' | 'question'>): OwnerQuestion => ({
  nodeId: null,
  why: null,
  source: 'dry-run',
  by: 'Dry run',
  assumption: null,
  confidence: null,
  askedAt: T1,
  status: 'open',
  answer: null,
  answeredBy: null,
  answeredAt: null,
  ...o,
});

test('confidence is shown in three bands; no number means a guess', () => {
  assert.deepEqual([0.9, 0.75, 0.6, 0.45, 0.3, 0].map(confidenceBand), ['likely', 'likely', 'unsure', 'unsure', 'guess', 'guess']);
  assert.equal(confidenceBand(null), 'guess');
  assert.equal(confidenceBand(Number.NaN), 'guess');
});

test('files written before assumptions existed still read, with no assumption', () => {
  assert.deepEqual(Gap.parse({ question: 'q', nodeId: null, why: 'w' }), { question: 'q', nodeId: null, why: 'w', assumption: null, confidence: null });
  const old = foldQuestions([{ type: 'asked', id: 'q1', at: T0, question: 'Old question?', nodeId: 'n2', why: null, source: 'agent', by: 'Codex' }]);
  assert.equal(old.length, 1);
  assert.equal(old[0]?.assumption, null);
  const now = foldQuestions([
    { type: 'asked', id: 'q2', at: T0, question: 'New?', nodeId: null, why: null, source: 'dry-run', by: null, assumption: 'It is 10 minutes.', confidence: 0.6 },
    { type: 'answered', id: 'q2', at: T1, answer: 'It is 10 minutes.', by: 'Maya' },
  ]);
  assert.deepEqual([now[0]?.assumption, now[0]?.confidence, now[0]?.answeredBy], ['It is 10 minutes.', 0.6, 'Maya']);
  assert.deepEqual(cleanAssumption('  two\nlines ', 3), { assumption: 'two lines', confidence: 1 });
  assert.deepEqual(cleanAssumption('', 0.9), { assumption: null, confidence: null }, 'no confidence without an assumption');
  assert.deepEqual(cleanAssumption('x', Number.NaN), { assumption: 'x', confidence: null });
});

test('a missing branch, a blocked duplicate or conflicting target cannot be rehearsed as ready', () => {
  const wf = triageWorkflow();
  const first = steps(wf)[0]!;
  first.confirmed = true;
  const a = automation(wf, {}, 'ready');
  const run = a.dryRun!;
  const omitted = run.walkthrough.shift()!;
  assert.equal(cleanDryRun(wf, run).verdict, 'not-ready');
  assert.equal(understand(wf, a, []).verdict, 'not-ready');
  assert.equal(understand(wf, a, []).readiness[first.id], 'unknown', 'confirmation is separate from rehearsal');
  assert.match(renderAutomationMd(wf, a), /NOT REHEARSED/);
  run.walkthrough.push({ ...omitted, outcome: 'blocked' }, omitted);
  const checked = cleanDryRun(wf, run);
  assert.equal(checked.walkthrough.length, steps(wf).length);
  assert.equal(checked.verdict, 'needs-answers');
  assert.equal(understand(wf, a, []).readiness[first.id], 'needs-you');
  assert.doesNotMatch(renderAutomationMd(wf, a), /Ready: every step/);
  first.serviceUse = { service: 'Deploy', tool: null, component: 'Rollouts', scope: 'staging/orders', operations: ['execute'] };
  first.serviceAlternatives = [{ ...first.serviceUse, scope: 'production/orders' }];
  first.surfaces = [{ kind: 'origin', value: 'https://internal.example' }];
  const prompt = workflowForPrompt(wf);
  assert.match(prompt, /staging\/orders/);
  assert.match(prompt, /"conflictingAccess": true/);
  assert.doesNotMatch(prompt, /internal\.example/);
  assert.equal(understand(wf, automation(wf, {}, 'ready'), []).verdict, 'needs-answers');
});

test('each step is ready, assumed or waiting for its owner; the shakiest assumption comes first', () => {
  const wf = triageWorkflow();
  const [s1, s2, s3, s4] = steps(wf).map((n) => n.id) as [string, string, string, string];
  const a = automation(wf, { [s2]: { outcome: 'unclear', assumption: 'The limit is 4096 MB.', confidence: 0.8 }, [s3]: { outcome: 'blocked' }, [s4]: { outcome: 'unclear', assumption: 'Nobody is mentioned.', confidence: 0.3 } });
  const u = understand(wf, a, []);
  assert.equal(u.readiness[s1], 'ready');
  assert.equal(u.readiness[s2], 'assumed');
  assert.equal(u.readiness[s3], 'needs-you');
  assert.equal(u.readiness[s4], 'assumed');
  assert.deepEqual(u.assumed.map((x) => [x.nodeId, x.band, x.questionId]), [[s4, 'guess', null], [s2, 'likely', null]]);
  assert.equal(u.steps.total, steps(wf).length);
  assert.equal(u.steps.ready + u.steps.assumed + u.steps.needsYou + u.steps.unknown, u.steps.total);
  assert.equal(u.verdict, 'needs-answers');
  // Nothing unclear, nothing open: ready.
  assert.equal(understand(wf, automation(wf, {}, 'ready'), []).verdict, 'ready');
});

test('an open question carries its assumption; without one the step waits for the owner', () => {
  const wf = triageWorkflow();
  const [s1, s2] = steps(wf).map((n) => n.id) as [string, string];
  const a = automation(wf, { [s2]: { outcome: 'unclear', assumption: 'From the dry run.', confidence: 0.5 } });
  const qs = [question({ id: 'qa', question: 'Which limit?', nodeId: s2, assumption: 'The limit is 4096 MB.', confidence: 0.7 }), question({ id: 'qb', question: 'Who approves?', nodeId: s1 })];
  const u = understand(wf, a, qs);
  assert.equal(u.readiness[s2], 'assumed');
  assert.equal(u.readiness[s1], 'needs-you', 'a question with no safe assumption blocks its step');
  assert.deepEqual(u.assumed.map((x) => [x.id, x.text, x.questionId]), [['qa', 'The limit is 4096 MB.', 'qa']], 'the question’s assumption, once: not the dry run’s again');
  assert.deepEqual(u.needs.map((q) => q.id), ['qb', 'qa'], 'what blocks an agent first');
  // A question asked without an assumption (an older one, or an agent's): the dry run's assumption for its step
  // stands in, linked to the question, and the step counts as assumed rather than blocked.
  const older = understand(wf, a, [question({ id: 'qc', question: 'Which limit, exactly?', nodeId: s2 })]);
  assert.equal(older.readiness[s2], 'assumed');
  assert.deepEqual(older.assumed.map((x) => [x.id, x.questionId, x.text]), [[`walk:${s2}`, 'qc', 'From the dry run.']]);
});

test('an answer newer than the dry run settles its step; confirming the assumption is recorded as such', () => {
  const wf = triageWorkflow();
  const [, s2] = steps(wf).map((n) => n.id) as [string, string];
  const a = automation(wf, { [s2]: { outcome: 'unclear', assumption: 'The limit is 4096 MB.', confidence: 0.7 } });
  const answered = question({ id: 'qa', question: 'Which limit?', nodeId: s2, assumption: 'The limit is 4096 MB.', confidence: 0.7, status: 'answered', answer: ' the limit is 4096 mb. ', answeredBy: 'Maya Chen', answeredAt: T2 });
  const u = understand(wf, a, [answered]);
  assert.equal(u.readiness[s2], 'ready');
  assert.equal(u.assumed.length, 0);
  assert.deepEqual(u.answers, [{ questionId: 'qa', nodeId: s2, question: 'Which limit?', answer: ' the limit is 4096 mb. ', confirmedAssumption: true, by: 'Maya Chen', at: T2 }]);
  assert.equal(understand(wf, a, [{ ...answered, answer: 'No: 8192 MB.' }]).answers[0]?.confirmedAssumption, false);
  // An answer older than the dry run doesn't settle what the dry run found afterwards.
  assert.equal(understand(wf, a, [{ ...answered, answeredAt: T0 }]).readiness[s2], 'assumed');
});

test('a brief written for an older version vouches for no step; a project adds its workflows up', () => {
  const wf = triageWorkflow();
  const a = automation(wf, {}, 'ready');
  const stale = understand(wf, a, [], false);
  assert.equal(stale.steps.ready, steps(wf).filter((n) => n.confirmed).length);
  assert.equal(stale.verdict, 'unknown');
  const r = workflowReadiness({ ...wf, version: wf.version + 1 }, a, []);
  assert.equal(r.rehearsed, false);
  const fresh = understand(wf, a, []);
  const p = understandProject([fresh, stale], []);
  assert.equal(p.workflows, 2);
  assert.equal(p.readyWorkflows, 1);
  assert.equal(p.steps.total, fresh.steps.total * 2);
  assert.deepEqual(p.facts, { approved: 0, drafts: 0, flagged: 0 });
});
