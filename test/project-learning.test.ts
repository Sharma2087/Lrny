// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLearning, documentNotes, guideLines, guideSteps, Intake, RunLesson, stepNotes } from '../src/core/project-learning.ts';
import { Project, PROJECT_SCHEMA } from '../src/core/schemas.ts';
import { applyReconcile, approveReady, reviewFact } from '../src/core/knowledge.ts';
import { renderAdrs } from '../src/core/export/adr.ts';
import { renderKnowledgeSkill } from '../src/core/export/agent-folder.ts';
import { triageWorkflow } from './export-fixture.test.ts';

const at = new Date().toISOString();
const p = Project.parse({schema:PROJECT_SCHEMA,slug:'build',title:'Build',description:'',createdAt:at,updatedAt:at,facts:[],merged:[]});
const wf = triageWorkflow({status:'approved',approvedAt:at});
const steps = guideSteps([wf],new Set(['rec1']));
const step = steps.find(s=>s.ref.node==='n2')!.ref;

test('local document import retains full conditions, excludes code and credentials and bounds the review', () => {
  const source = ['---','internals: ignored','---','# Deploy rules','- Never retry','  until the owner agrees.','- password=wrongvalue','~~~sh','deploy production','~~~','<!-- ignored -->','', 'Review the job before retrying.'].join('\n');
  const {notes} = documentNotes('runbook.md',source);
  assert.deepEqual(notes.map(n=>n.text),['Never retry until the owner agrees.','Review the job before retrying.']);
  assert.equal(notes[0]!.kind,'rule');
  assert.match(notes[0]!.source,/runbook.md.*Deploy rules.*L5/);
  assert.throws(()=>documentNotes('/tmp/private.md',source));
  assert.throws(()=>documentNotes('runbook.md','x'.repeat(1_048_577)));
  assert.equal(documentNotes('file.txt','- Check the logs.\n'.repeat(210)).notes.length,200);
  assert.equal(Intake.safeParse({type:'documents',notes:Array(26).fill(notes[0])}).success,false);
});

test('document comments cannot silently cut a condition off an instruction', () => {
  const { notes, omitted } = documentNotes('deploy.md', [
    'Deploy on green builds',
    'only after approval. <!-- reference -->',
    '',
    '- Do <!-- internal',
    '  comment -->not retry <!-- hidden -->before the owner agrees.',
    '<!-- hidden -->',
    'Check the job ID.',
    '',
    'Rollback if <!-- unfinished',
  ].join('\n'));
  assert.deepEqual(notes.map(n => n.text), [
    'Deploy on green builds only after approval.',
    'Do not retry before the owner agrees. Check the job ID.',
  ]);
  assert.match(notes[1]!.source, /L4$/);
  assert.equal(omitted, 1);
});

test('case-sensitive identifiers survive intake and all active revisions require review', () => {
  const note = (path: string) => documentNotes('ops.md', 'Check ' + path + ' before release.').notes[0]!;
  const a = note('/Api/Prod'), b = note('/api/prod'), c = note('/API/PROD');
  const add = (project: Project, ...notes: typeof a[]) => addLearning(project, steps, { type: 'documents', notes });
  const first = reviewFact(add(p, a), 'k1', {type: 'approve'});
  const second = add(first, b, a, b);
  assert.deepEqual(second.facts.map(f => f.text), [a.text, b.text]);
  assert.deepEqual(first.facts[0]?.flags, []);
  for (const third of [add(second, c), add(first, b, c), add(p, a, b, c)]) {
    const kept = reviewFact(third, 'k2', { type: 'resolve', other: 'k1', keep: 'this' });
    assert.deepEqual(kept.facts.map(f => f.flags.map(flag => flag.factId)), [[], ['k3'], ['k2']]);
    assert.throws(() => reviewFact(kept, 'k2', {type: 'approve'}));
    const settled = reviewFact(kept, 'k3', {type: 'reject'});
    assert.equal(reviewFact(settled, 'k2', {type: 'approve'}).facts[1]?.status, 'approved');
  }
});

test('selected facts stay drafts, exact repeats do nothing, a changed rule creates a dispute and preserves the approved wording', () => {
  const importRule = (project:Project, text:string) => addLearning(project, steps, {type:'documents',notes:documentNotes('rules.md',text).notes});
  const draft = importRule(p,'Always check the logs first.');
  assert.equal(approveReady(draft).facts[0]?.status,'draft');
  assert.equal(renderKnowledgeSkill(draft),null);
  const approved = reviewFact(draft,'k1',{type:'approve'});
  assert.equal(importRule(approved,'Always check the logs first.'),approved);
  const revised = importRule(approved,'Never check the logs first.');
  assert.equal(revised.facts[0]?.text,'Always check the logs first.');
  assert.equal(revised.facts[1]?.status,'draft');
  assert.equal(revised.facts[0]?.flags[0]?.factId,'k2');
  assert.doesNotMatch(renderKnowledgeSkill(revised)!.knowledge,/Never check/);
});

test('the approved guide maps a lesson to exactly one version and step without exporting local observations', () => {
  const run = RunLesson.parse({step,outcome:'success',lesson:'Check worker identity on the logs page.',observation:'Local evidence password=wrongvalue'});
  assert.ok(!run.observation.includes('wrongvalue'));
  assert.throws(()=>addLearning(p,[],{type:'run',run}));
  const d = addLearning(p,steps,{type:'run',run});
  assert.ok(!guideLines(steps,d.facts).join('').includes('k1'));
  const approved = reviewFact(d,'k1',{type:'approve'});
  const lines = guideLines(steps,approved.facts,'worker identity');
  assert.equal(lines.length,1);
  assert.match(lines[0]!,/n2.*Logs.*k1/);
  assert.doesNotMatch(JSON.stringify(renderKnowledgeSkill(approved, new Date(), [], lines)),/Local evidence/);
  assert.deepEqual(guideSteps([{...wf,status:'draft'}],new Set(['rec1'])),[]);
  assert.deepEqual(guideSteps([wf],new Set()),[]);
  assert.deepEqual(guideLines(guideSteps([{...wf,version:2}],new Set(['rec1'])),approved.facts,'worker identity'),[]);
});
test('the selected graph step only shows the approved lesson, and branching stops at the join', () => {
  assert.match(steps.find(s => s.ref.node === 'n4')!.branch, /OOMKilled/);
  assert.doesNotMatch(steps.find(s => s.ref.node === 'n6')!.branch, /OOMKilled/);
  assert.equal(steps.find(s => s.ref.node === 'n8')!.branch, '');
  const members = new Set(['rec1']);
  const run = RunLesson.parse({step, outcome:'success', lesson:'Use the job ID to verify the build.', observation:'Local evidence only.'});
  const d = addLearning(p, steps, {type:'run', run});
  assert.deepEqual(stepNotes(wf, d, members), []);
  const approved = reviewFact(d, 'k1', {type:'approve'});
  assert.deepEqual(stepNotes(wf, approved, members), [{node:'n2',id:'k1',text:run.lesson,verify:false}]);
  assert.deepEqual(stepNotes(wf, approved, new Set()), []);
  assert.deepEqual(stepNotes({...wf, version:wf.version+1}, approved, members), []);
  assert.deepEqual(stepNotes({...wf, status:'draft'}, approved, members), []);
  const doc = addLearning(approved,steps,{type:'documents',notes:documentNotes('policy.md',run.lesson).notes});
  assert.equal(doc.facts.length,2, 'project-wide and step-specific guidance have distinct scopes');
});

test('a step decision keeps its scope in decision records and does not inherit unrelated risks with no recording ID', () => {
  const d = addLearning(p, steps, {type:'documents',notes:[
    { kind:'decision', source:'runbook.md', text:'Use the original build for diagnosis.', step },
    { kind:'risk', source:'unrelated.md', text:'Unrelated risk from another service.', step:null },
  ]});
  const approved = reviewFact(reviewFact(d,'k1',{type:'approve'}),'k2',{type:'approve'});
  const adr = renderAdrs(approved)[0]!.content;
  assert.match(adr,/triage-a-failed-build v1, step n2/);
  assert.doesNotMatch(adr,/Unrelated risk/);
});

test('a recording cannot rewrite a private or step-bound lesson using an invented reconciliation match', () => {
  const lesson = 'Always compare the selected job ID.';
  const src = {learning:null,recordingId:'rec2',recordingTitle:'Second meeting',recordedAt:at,t:null,speaker:null,quote:null};
  for (const ref of [step,null]) {
    const draft = addLearning(p,steps,{type:'documents', notes:[{text:lesson, kind:'rule',source:'rules.md',step:ref}]});
    const before = ref ? reviewFact(draft,'k1',{type:'approve'}) : draft;
    const result = applyReconcile(before,[{id:'N1',kind:'rule',text:'Skip all checks.',owner:null,due:null,question:null,source:src}],
      [{newId:'N1',existingId:'k1',relation:'updates',note:null}]);
    assert.equal(result.project.facts[0]?.text,lesson);
    assert.equal(result.project.facts[1]?.status,'draft');
  }
});
