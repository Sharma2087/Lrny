// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { ComponentChildren } from 'preact';
import { useId, useState } from 'preact/hooks';
import type { ServiceUse, Workflow, WorkflowNode } from '../../core/schemas.ts';
import { accessGroups, operationNames, pathAccess, serviceLabel, scopeLabel, stepAccess, workflowAccess } from '../../core/service-access.ts';
import { Badge, Button, Checkbox, Field, TextInput } from '../components/ui.tsx';

function tag(op: ServiceUse['operations'][number]) {
  return <Badge key={op} tone={op === 'read' ? 'accent' : op === 'unknown' ? 'neutral' : 'warning'}>{operationNames[op]}</Badge>;
}

export function AccessPanel({ wf, step }: { wf: Workflow; step: (id: string) => ComponentChildren }) {
  const groups = accessGroups(workflowAccess(wf));
  return <section class="au-section access-panel" aria-label="Required access"><h3 class="subhead">Required access</h3>
    <p class="muted small">The skill asks your agent to check its current tools and permissions.</p>
    {groups.length ? <AccessList groups={groups} step={step}/> : <p class="muted small">Add a workflow step to identify the access it needs.</p>}
  </section>;
}

export function PathAccess({ wf, edges, step }: { wf: Workflow; edges: string[]; step: (id: string) => ComponentChildren }) {
  const path = pathAccess(wf, edges);
  if (!path?.requirements.length) return null;
  const groups = accessGroups(path.requirements, true);
  const count = path.confirmSteps.length;
  const unknowns = new Set(path.requirements.flatMap(r => r.unknowns));
  return <section class="path-access" aria-label="Access on this path">
    <h3 class="subhead">Access on this path</h3>
    <p class="small">{count ? `${count === 1 ? 'One step needs' : count + ' steps need'} confirmation before acting.`
      : path.requirements.every(r => !r.alternatives.length && r.operations.every(o => o === 'read')) ? 'This path only calls for reads.' : 'Clarify the required operations before continuing.'}
      {unknowns.size === 1 && unknowns.has('target account or environment') ? ' Confirm the account or environment for each service.'
        : unknowns.size ? ' Check the missing or conflicting details below.' : ' Verify access in the receiving agent.'}</p>
    <AccessList groups={groups} step={step} showScope/>
  </section>;
}

function AccessList({ groups, step, showScope }: { groups: ReturnType<typeof accessGroups>; step: (id: string) => ComponentChildren; showScope?: boolean }) {
  return <div class="access-services">{groups.map(g => <details key={JSON.stringify([g.title,g.identities,g.steps[0]?.scope])}>
      <summary><span><strong>{g.title}</strong>
        {showScope && <small>{g.steps[0]?.scope || 'Account or environment to confirm'}</small>}
        <small>{g.surfaces.length ? g.surfaces.map(s => (s.kind === 'origin' ? 'Site · ' : 'App · ') + s.value).join(' · ') : 'From step wording · verify identity'}</small></span>
        <span class="access-tags">{[...new Set(g.steps.flatMap(r => r.operations))].map(tag)}</span></summary>
      {!showScope && g.steps.every(r => !r.scope) && <p class="access-scope muted small">Confirm the account or environment in your agent.</p>}
      <ul>{g.steps.map(r => <li key={r.step}><div>{step(r.step)}<small>{[r.component || 'Component unspecified', r.demonstratedTool && 'Via ' + r.demonstratedTool, r.scope || (g.steps.some(x => x.scope) ? 'Scope unspecified' : null)].filter(Boolean).join(' · ')}</small></div>
        <span class="access-tags">{r.operations.map(tag)}{r.identities.length !== 1 && <Badge tone="warning">Verify service</Badge>}{r.alternatives.length > 0 && <Badge tone="warning">Conflicting recordings</Badge>}</span></li>)}</ul>
    </details>)}</div>;
}

export function AccessSummary({ n }: {n: WorkflowNode}) {
  const r = stepAccess(n);
  return <div class="access-summary"><strong>Service access</strong><p>{[r.service || 'Service to identify', r.component, r.demonstratedTool && 'Via ' + r.demonstratedTool, r.scope].filter(Boolean).join(' · ')} <span class="access-tags">{r.operations.map(tag)}</span></p>
    {!!r.surfaces.length && <small>Recorded in {r.surfaces.map(s => s.value).join(' · ')}</small>}
    {!!r.alternatives.length && <small>Other recordings suggest {r.alternatives.map(a => [a.service,a.component,a.scope,...a.operations].filter(Boolean).join(' · ')).join(' / ')}. Review the required access.</small>}
  </div>;
}

export function AccessFields({ value, onChange }: { value: ServiceUse; onChange: (v: ServiceUse) => void }) {
  const prefix = useId();
  const labels = { service: 'Service', tool: 'Demonstrated tool', component: 'Component', scope: 'Account or environment' };
  return <div class="review-editor">{(['service','tool','component','scope'] as const).map(k => <Field key={k} label={labels[k]} htmlFor={prefix + '-' + k}>
    <TextInput id={prefix + '-' + k} value={value[k] || ''} onInput={v => onChange({...value, [k]: v || null})}/></Field>)}
    <fieldset class="access-operations"><legend>Operations needed</legend>{(Object.keys(operationNames) as ServiceUse['operations']).filter(op => op !== 'unknown').map(op =>
      <Checkbox key={op} checked={value.operations.includes(op)} onChange={added => onChange({...value, operations: added ? [...value.operations.filter(x => x !== 'unknown'),op] : value.operations.filter(x => x !== op)})}>{operationNames[op]}</Checkbox>)}</fieldset>
    <small class="muted">{validUse(value) ? 'Leave unknowns empty. Use short names without addresses or credentials.' : 'Use short names. Remove URLs, email addresses, or unsupported characters before saving.'}</small>
  </div>;
}

export const useForEdit = (n: WorkflowNode): ServiceUse => { const r = stepAccess(n); return {service:r.service,tool:r.demonstratedTool,component:r.component,scope:r.scope,operations:r.operations}; };
export const validUse = (v: ServiceUse) => [v.service,v.tool,v.component].every(s => !s?.trim() || !!serviceLabel(s)) && (!v.scope?.trim() || !!scopeLabel(v.scope));

export function EditStepAccess({ n, save }: { n: WorkflowNode; save: (value: ServiceUse) => void }) {
  const [draft, setDraft] = useState<ServiceUse | null>(null);
  return <div><AccessSummary n={n}/>{draft ? <><AccessFields value={draft} onChange={setDraft}/><div class="flow-primary">
    <Button size="sm" onClick={() => setDraft(null)}>Cancel</Button>
    <Button size="sm" disabled={!validUse(draft)} onClick={() => {save(draft);setDraft(null);}}>Save access</Button></div></>
    : <Button size="sm" onClick={() => setDraft(useForEdit(n))}>Edit access</Button>}</div>;
}
