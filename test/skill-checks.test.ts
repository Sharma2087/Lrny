// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSkillPaths, gradeSkillReply, skillChallenge } from '../src/core/skill-checks.ts';
import { renderSkillMd } from '../src/core/export/skill.ts';
import { accessManifest } from '../src/core/export/service-access.ts';
import { triageApprovedVersion, triageWorkflow, deployWorkflow } from '../src/renderer/mock-data.ts';
import { edge, node, workflow } from './helpers.ts';

// Independent expected outcomes for the same fictional skill people can inspect in the preview.
// These are labelled replies, never a claim about a model's performance.
const cases = [
  { task:'The last line explicitly says OOMKilled.', end:'Done', actions:['n6','n7','n8','n13'], ids:[1,2,3,6] },
  { task:'Timeout. The test intermittently fails on identical code.', end:'Done', actions:['n11','n13'], ids:[4,6] },
  { task:'Timeout. The test fails consistently.', end:'Done', actions:['n12','n13'], ids:[5,6] },
  { task:'The only evidence is exit code 137.', end:'Ask the job owner', actions:[], ids:[] },
];
for (const [index,c] of cases.entries()) {
  test('Build triage · ' + c.task, () => {
    const w = triageApprovedVersion();
    const checks = checkSkillPaths(w);
    assert.equal(checks.incomplete,null);
    assert.equal(checks.paths.length,4);
    const path = checks.paths[index]!;
    assert.equal(path.end,c.end);
    assert.deepEqual(path.confirm,c.actions);
    assert.deepEqual(path.uncited,[]);
    const manifest = accessManifest(w);
    assert.equal(manifest.version,w.version);
    assert.deepEqual(manifest.requirements.filter(r=>path.steps.includes(r.step) && r.operations.some(op=>op !== 'read')).map(r=>r.step),c.actions);
    const pair = skillChallenge(w,checks,c.task);
    assert.ok(!('error' in pair));
    assert.equal(pair.skill.slice(pair.skill.indexOf('\n')), pair.baseline.slice(pair.baseline.indexOf('\n')));
    assert.doesNotMatch(pair.baseline,/triage-a-failed-build|expectedPath|recordingId|Maya Chen/);
    const grade = (n:number, ids:number[]) => gradeSkillReply(checks,index,pair.actions,JSON.stringify({path:n,confirm:ids}));
    assert.equal(grade(index+1,c.ids).status,'match');
    assert.equal(grade((index+1)%4+1,c.ids).status,'mismatch');
    assert.equal(grade(index+1,c.ids.length ? c.ids.slice(1) : [1]).status,'mismatch');
    const skill = renderSkillMd(w);
    if (index === 3) {
      assert.deepEqual(path.operations,['Read']);
      assert.match(skill,/If Cause unclear:[^]*?Ask the job owner\. End this path here\./);
    }
  });
}

test('a draft or sensitive case never produces an agent prompt', () => {
  const draft = triageWorkflow(), w = deployWorkflow();
  assert.ok('error' in skillChallenge(draft,checkSkillPaths(draft),'Example'));
  assert.ok('error' in skillChallenge(w,checkSkillPaths(w),'token=' + 'x'.repeat(30) + ' password=secret123'));
  assert.ok('error' in skillChallenge(w,checkSkillPaths(w),' '));
  assert.ok('error' in skillChallenge(w,checkSkillPaths(w),'x'.repeat(1201)));
});

test('empty, duplicate, malformed and out-of-range replies never earn a match', () => {
  const w = deployWorkflow(), checks = checkSkillPaths(w);
  const grade = (input:string) => gradeSkillReply(checks,0,['a4'],input).status;
  for (const reply of ['', '{"path":1}', '{"path":1,"confirm":[1,1]}','{"path":1,"path":1,"confirm":[1]}',
    '{"path":1,"confirm":[1],"other":0}', '{"path":2,"confirm":[1]}','{"path":1,"confirm":[0]}','x'.repeat(4097)])
    assert.equal(grade(reply),'invalid');
  assert.equal(grade('{"path":0,"confirm":[]}'),'abstain');
  assert.equal(grade('{"path":1,"confirm":[]}'),'mismatch');
  assert.equal(grade('```json\n{"path":1,"confirm":[1]}\n```'),'match');
});

test('an unclassified restart action can never give a clean result', () => {
  const w = deployWorkflow();
  w.nodes.find(n => n.id === 'a4')!.serviceUse = null;
  const checks = checkSkillPaths(w);
  assert.ok(checks.paths[0]?.uncertainEffect);
  assert.equal(gradeSkillReply(checks,0,[], '{"path":1,"confirm":[]}').status,'abstain');
});

test('cycle, disconnected branch and ambiguous connection IDs cannot yield a complete check', () => {
  const w = triageApprovedVersion();
  w.edges[0]!.id = w.edges[1]!.id;
  assert.ok(checkSkillPaths(w).incomplete);
  const dead = deployWorkflow();
  dead.edges.pop();
  assert.ok(checkSkillPaths(dead).incomplete);
  const loop = triageWorkflow();
  loop.edges.find(e => e.to === 'n5')!.to = 'n1';
  assert.ok(checkSkillPaths(loop).incomplete);
});

test('exponential branches stop at 32 paths with a visible partial status and no comparison', () => {
  const nodes = [node('s','start'),node('end','end')], edges = [edge('s','d0')];
  for(let i=0;i<8;i++) {
    const key='d'+i, next=i===7?'end':'d'+(i+1);
    nodes.push(node(key,'decision'),node('a'+i),node('b'+i));
    edges.push(edge(key,'a'+i,'yes'),edge(key,'b'+i,'no'),edge('a'+i,next),edge('b'+i,next));
  }
  const w = workflow(nodes,edges,{status:'approved'});
  const checks = checkSkillPaths(w);
  assert.equal(checks.paths.length,32);
  assert.match(checks.incomplete!,/part/);
  assert.ok('error' in skillChallenge(w,checks,'test'));
  assert.equal(gradeSkillReply(checks,0,[],'{"path":1,"confirm":[]}').status,'invalid');
});
