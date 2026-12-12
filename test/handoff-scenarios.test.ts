// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Field cases use the same graph, access comparison and skill formatter as the desktop app.
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateGraph } from '../src/core/graph.ts';
import { renderSkillMd, stepDetails } from '../src/core/export/skill.ts';
import { accessGroups, accessQuestions, compareAccess, pathAccess, type AgentCapability } from '../src/core/service-access.ts';
import type { ServiceUse, WorkflowNode } from '../src/core/schemas.ts';
import { node, edge, workflow } from './helpers.ts';

function task(id: string, title: string, service: string, component: string, scope: string, operation: ServiceUse['operations'][number], decision = false) {
  return node(id, decision ? 'decision' : 'action', title, {
    question: decision ? title : null,
    serviceUse: { service, component, scope, operations: [operation], tool: null },
    confirmed: true,
  });
}

function capability(n: WorkflowNode): AgentCapability {
  const { service, component, scope, operations } = n.serviceUse!;
  return { identity: 'service:' + service!.toLowerCase(), service, component, scope: scope!, operations: [...operations], tool: 'connector', targetConfirmed: true };
}

test('a CI promotion stops at missing approval, keeps environments separate and verifies the rollout before notifying', () => {
  const run = task('ci','Read the successful run and artifact digest','BuildBoard','Artifacts','team/payments','read');
  const stage = task('staging','Compare the candidate digest with staging','Deploy','Release','staging/payments','read');
  const ticket = task('approval','Does the approved change match this digest and environment?', 'Change desk','Change requests','production/payments','read',true);
  const release = task('deploy','Promote the approved digest','Deploy','Release','production/payments','execute');
  const health = task('health','Is the new revision healthy?', 'Monitor','Canary','production/payments','read',true);
  const reply = task('notify','Post the verified result','Teamspace','Releases','team/payments','send');
  // The file order deliberately differs from execution order.
  const wf = workflow([node('s','start'), release, stage, run, health, ticket, reply,
    node('hold','end','Pause for the release owner'), node('done','end','Release verified')], [
    edge('s','ci'), edge('ci','staging'), edge('staging','approval'),
    edge('approval','hold','Approval missing, expired or for a different digest'),
    edge('approval','deploy','Exact approval'), edge('deploy','health'),
    edge('health','hold','Unhealthy or inconclusive'), edge('health','notify','Healthy'), edge('notify','done'),
  ]);
  assert.deepEqual(validateGraph(wf).filter(i => i.severity === 'error'), []);
  const prefix = ['s-ci','ci-staging','staging-approval'];
  const promoted = [...prefix,'approval-deploy','deploy-health'];
  const hold = pathAccess(wf, [...prefix,'approval-hold'])!;
  const unhealthy = pathAccess(wf, [...promoted,'health-hold'])!;
  const success = pathAccess(wf, [...promoted,'health-notify','notify-done'])!;
  assert.deepEqual(hold.confirmSteps, []);
  assert.deepEqual(unhealthy.confirmSteps, ['deploy']);
  assert.deepEqual(success.confirmSteps, ['deploy','notify']);
  assert.deepEqual(hold.requirements.map(r => r.step), ['ci','staging','approval']);
  assert.equal(pathAccess(wf, [...prefix,'deploy-health','health-hold']), null);
  assert.equal(pathAccess(wf, promoted), null);
  assert.equal(accessGroups(success.requirements, true).filter(g => g.title === 'Deploy').length, 2);

  const inventory = [run,stage,ticket,health].map(capability);
  inventory[1]!.operations.push('execute'); // A staging runner is available. Production access is still unknown.
  const checks = compareAccess(success.requirements, inventory, true);
  assert.deepEqual(checks.map(c => c.status), ['available','available','available','unverified','available','missing']);
  assert.deepEqual(accessQuestions(compareAccess(hold.requirements, inventory, true)), []);
  assert.equal(accessQuestions(compareAccess(unhealthy.requirements, inventory, true)).length, 1);
  assert.equal(accessQuestions(checks).length, 2);
  const full = compareAccess(success.requirements, [...inventory,capability(release),capability(reply)], true);
  assert(full.every(c => c.status === 'available'));
  assert.equal(full.at(-1)?.confirmation, 'confirm exact action and target');
  assert.match(stepDetails(release,wf).join(' '), /confirm the exact target and effect.*Run.*production\/payments/);
  const skill = renderSkillMd(wf);
  assert.match(skill, /Approval missing, expired or for a different digest/);
  assert.match(skill, /Unhealthy or inconclusive/);
  assert.match(skill, /Pause for the release owner\. End this path here\./);
  assert.doesNotMatch(skill, /Nothing more to do|Done: the workflow ends/);
});

test('a payment mismatch does not request a ledger change or customer communication', () => {
  const request = task('request','Read the approved case reference','Cases','Returns','west','read');
  const match = task('match','Does the original payment reference match?', 'Ledger','Payments','west','read',true);
  const refund = task('refund','Record the authorized amount','Ledger','Payments','west','write');
  const message = task('reply','Send the receipt after verification','Inbox','Customer mail','west','send');
  const wf = workflow([node('s','start'), request, match, refund, message, node('pause','end','Ask the returns lead'), node('done','end')], [
    edge('s','request'),edge('request','match'),edge('match','pause','Mismatch'),edge('match','refund','Match and authorized'),
    edge('refund','reply'),edge('reply','done'),
  ]);
  const prefix = ['s-request','request-match'];
  const stop = pathAccess(wf, [...prefix,'match-pause'])!;
  const proceed = pathAccess(wf, [...prefix,'match-refund','refund-reply','reply-done'])!;
  const inventory = [request,match].map(capability);
  assert.deepEqual(stop.confirmSteps, []);
  assert.deepEqual(accessQuestions(compareAccess(stop.requirements,inventory,true)), []);
  assert.deepEqual(compareAccess(proceed.requirements,inventory,true).map(c => c.status), ['available','available','missing','missing']);
  assert.deepEqual(proceed.confirmSteps,['refund','reply']);
  refund.serviceUse!.operations.push('unknown');
  const unresolved = pathAccess(wf, [...prefix,'match-refund','refund-reply','reply-done'])!;
  assert.deepEqual(unresolved.clarifySteps, ['refund']);
  assert(compareAccess(unresolved.requirements,[capability(refund)],true).filter(c => c.step === 'refund').every(c => c.status === 'unverified'));
});