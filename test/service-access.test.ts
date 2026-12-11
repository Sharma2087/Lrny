// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleWorkflow } from '../src/core/pipeline/assemble.ts';
import { mergeWorkflows } from '../src/core/pipeline/merge.ts';
import { updateNode } from '../src/core/review.ts';
import { reviewAfterEdit } from '../src/core/workflow-review.ts';
import { accessGroups, compareAccess, stepAccess, surfaceReader, workflowAccess, type AgentCapability } from '../src/core/service-access.ts';
import { accessLines, accessManifest, projectServiceLines } from '../src/core/export/service-access.ts';
import { Workflow, type ClickEvent, type DraftWorkflow, type Evidence, type ServiceUse } from '../src/core/schemas.ts';
import { draftNode, edge, node } from './helpers.ts';

const mail: ServiceUse = { service: 'Gmail', tool: null, component: 'Messages', scope: 'Operations', operations: ['read'] };
const cluster: ServiceUse = { service: 'Kubernetes', tool: 'kubectl', component: 'Deployments', scope: 'prod/payments', operations: ['read','write'] };
const click: ClickEvent = { type: 'click', t: 2, id: 'c1', app: 'Chrome', window: 'Inbox', url: 'https://user:pass@mail.example:8443/private?id=secret#anchor',
  button: 'left', x: 0,y: 0,nx: 0,ny: 0,count: 1,control: null };
const proof: Evidence = { kind: 'click', grade: 'high', t: 2, frameId: null,clickId: 'c1',qaId: null,quote: null,recordingId: 'rec' };
const inputs = [draftNode('start','start'),draftNode('mail','action','Read the alert',{app:'Chrome',serviceUse:mail,evidence:[proof]}),
  draftNode('k8s','action','Review deployment settings',{app:'Terminal',serviceUse:cluster,evidence:[{...proof,clickId:'c2'}]}),draftNode('end','end')];
const draft: DraftWorkflow = { title:'Review an alert',summary:'',goal:'',whenToUse:[],apps:[],parameters:[],rules:[],nodes:inputs,
  edges:[edge('start','mail'),edge('mail','k8s'),edge('k8s','end')],knowledge:[] };
function recording() {
  return assembleWorkflow({ recordingId:'rec',recordingTitle:'Demonstration',task:{id:'t',title:'Review an alert',goal:'',start:0,end:7,trigger:null,mode:'shown'},draft,
    clicks:[click,{...click,id:'c2',app:'Terminal',url:null}],frames:[],qa:[],slug:'review-an-alert' }).workflow;
}

test('assemble binds only cited native surfaces and never publishes the URL path, credentials or fragment in access metadata', () => {
  const wf = recording(), [g,k] = workflowAccess(wf);
  assert.deepEqual(g!.identities,['origin:https://mail.example:8443']);
  assert.deepEqual(k!.identities,['service:kubernetes']);
  assert.deepEqual(k!.surfaces,[{kind:'app',value:'Terminal'}]);
  assert.equal(k!.demonstratedTool,'kubectl');
  assert.equal(k!.scope,'prod/payments');
  assert.doesNotMatch(JSON.stringify(accessManifest(wf)) + accessLines(wf).join(' '), /user:pass|private\?|id=secret|#anchor/);
  const read = surfaceReader([click],[],[]);
  assert.equal(read([{...proof,kind:'speech'}]),null);
  assert.equal(read([{...proof,clickId:'missing'}]),null);
  assert.deepEqual(read([{...proof}]),[{kind:'app',value:'Chrome'},{kind:'origin',value:'https://mail.example:8443'}]);
});

test('existing workflows remain usable and unknown apps, scopes, and operations remain explicit', () => {
  const old = JSON.parse(JSON.stringify(recording()));
  for(const n of old.nodes){delete n.serviceUse;delete n.surfaces;delete n.serviceAlternatives;}
  const r = workflowAccess(Workflow.parse(old))[0]!;
  assert.deepEqual(r.identities,[]);assert.deepEqual(r.operations,['unknown']);
  assert.equal(compareAccess([r],[],true)[0]!.status,'unverified');
  const x = stepAccess(node('x','action','',{app:'Chrome',serviceUse:{...mail,service:'https://private.invalid/a',scope:'alice@example.test'}}));
  assert.equal(x.scope,null);assert.deepEqual(x.identities,[]);
});

test('match a session inventory by service, operation, component and scoped target; branch checks grant no authority', () => {
  const [g,k] = workflowAccess(recording());
  const gmail: AgentCapability = { identity:g!.identities[0]!,service:'Gmail',scope:'Operations',component:'Messages',operations:['read'],tool:'gmail_search',targetConfirmed:true };
  const kube: AgentCapability = { identity:'service:kubernetes',service:'Kubernetes',scope:'prod/payments',component:'Deployments',operations:['read'],tool:'kube_get',targetConfirmed:true };
  const check = (caps: AgentCapability[], complete = true) => compareAccess([g!,k!],caps,complete);
  assert.deepEqual(check([gmail,kube]).map(r => r.status),['available','available','missing']);
  assert.equal(check([gmail,kube])[2]!.confirmation,'confirm exact action and target');
  assert.equal(check([gmail,{...kube,operations:['write']}])[2]!.status,'available');
  for(const cap of [{...kube,scope:'dev/payments'},{...kube,scope:'Prod/payments'},{...kube,component:'deployments'},{...kube,targetConfirmed:false},{...kube,component:'Pods'},{...kube,service:'Other'}]) {
    assert.equal(check([cap])[1]!.status,'unverified');
  }
  assert.deepEqual(check([{...kube,component:'Pods'}]).slice(1).map(r=>r.status), ['unverified','unverified']);
  assert.equal(check([],false)[0]!.status,'unverified');
  const oldScope = {...g!,scope:null};
  assert.equal(compareAccess([oldScope],[gmail],true)[0]!.status,'unverified');
  assert.equal(compareAccess([oldScope],[{...gmail,confirmedSteps:[oldScope.step]}],true)[0]!.status,'available');
  const web = stepAccess(node('g','action','Read mail',{ serviceUse:mail,surfaces:[{kind:'origin',value:'https://mail.google.com'}] }));
  assert.deepEqual(web.identities,['provider:google/gmail']);
  const api = {...gmail,identity:'origin:https://gmail.googleapis.com'};
  assert.equal(compareAccess([web],[api],true)[0]!.status,'available');
  for(const other of ['origin:https://gmail.googleapis.com.example','origin:https://mail.google.com:8443']) assert.equal(compareAccess([web],[{...api,identity:other}],true)[0]!.status,'missing');
  assert.equal(compareAccess([{...g!,identities:['origin:https://one','origin:https://two']}],[],true)[0]!.status,'unverified');
});

test('a desktop requirement is labelled with its identified app when a browser also appeared', () => {
  const req = stepAccess(node('s','action','Read the thread',{ app:'Chrome', surfaces:[{kind:'app',value:'Chrome'},{kind:'app',value:'Slack'}] }));
  assert.deepEqual(req.identities,['app:slack']);
  assert.equal(accessGroups([req])[0]?.title,'Slack');
});

test('new access evidence or conflicting recordings reopens review and an explicit correction resolves the conflict', () => {
  const original = recording();const n = original.nodes.find(x=>x.id==='k8s')!;n.confirmed=true;original.status='approved';
  const incoming=structuredClone(original);incoming.sources[0]!.recordingId='other';
  incoming.nodes.find(x=>x.id==='k8s')!.serviceUse={...cluster,scope:'stage/payments'};
  const merged=mergeWorkflows(original,incoming,{sameTask:true,pairs:original.nodes.map(x=>({newId:x.id,existingId:x.id}))}).workflow;
  assert.equal(merged.status,'draft');
  const edited=merged.nodes.find(x=>x.id==='k8s')!;
  assert.equal(edited.confirmed,false);assert.equal(stepAccess(edited).alternatives[0]?.scope,'stage/payments');
  assert.equal(compareAccess([stepAccess(edited)],[],true)[0]!.status,'unverified');
  const resolved=updateNode(merged,edited.id,{serviceUse:cluster});
  assert.equal(resolved.nodes.find(x=>x.id==='k8s')!.serviceAlternatives,null);
  const changed=reviewAfterEdit(original,updateNode(original,'k8s',{serviceUse:{...cluster,scope:'stage/payments'}}));
  assert.equal(changed.nodes.find(x=>x.id==='k8s')!.confirmed,false);
  assert.equal(changed.status,'draft'); assert.equal(changed.approvedAt,null);
  assert.deepEqual(projectServiceLines([merged]),[]);
  assert.match(projectServiceLines([original]).join(' '),/service:kubernetes/);
});
