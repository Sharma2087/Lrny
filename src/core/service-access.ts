// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { ClickEvent, Evidence, FocusEvent, FrameInfo, RecordedSurface, ServiceUse, Workflow, WorkflowNode } from './schemas.ts';
import { tracePath } from '../shared/workflow-trace.ts';
import { redactSecrets } from './secrets.ts';

type Operation = ServiceUse['operations'][number];
export const operationNames: Record<Operation, string> = { read: 'Read', write: 'Change', send: 'Send', execute: 'Run', unknown: 'Clarify access' };
const order = Object.keys(operationNames) as Operation[];

export function serviceLabel(value: string | null | undefined): string | null {
  const label = value?.trim().replace(/ +/g, ' ');
  if (!label || label.length > 96 || redactSecrets(label) !== label || !/^[\p{L}\p{N}][\p{L}\p{N} ._():+–—-]*$/u.test(label)) return null;
  return label;
}

/** Retain only the HTTP(S) origin, including a non-default port. */
export function webOrigin(value: string | null | undefined): string | null {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.origin.length <= 260 && redactSecrets(url.hostname) === url.hostname ? url.origin : null;
  } catch { return null; }
}

export function scopeLabel(value: string | null | undefined): string | null {
  if (!value || value.length > 96) return null;
  const parts = value.split('/').map(serviceLabel);
  return parts.every(Boolean) ? parts.join('/') : null;
}

export function cleanUse(value: ServiceUse | null | undefined): ServiceUse | null {
  if (!value) return null;
  return { service: serviceLabel(value.service), tool: serviceLabel(value.tool), component: serviceLabel(value.component), scope: scopeLabel(value.scope),
    operations: order.filter(op => value.operations.includes(op)) };
}

export function unionSurfaces(...groups: (readonly RecordedSurface[] | null | undefined)[]): RecordedSurface[] {
  const distinct = new Map<string, RecordedSurface>();
  for (const group of groups) for (const item of group ?? []) {
    const value = item.kind === 'origin' ? webOrigin(item.value) : serviceLabel(item.value);
    if (value) distinct.set(item.kind + ':' + value, { kind: item.kind, value });
  }
  return [...distinct.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value));
}

/** Only cited clicks or frames establish an observed surface. An after-frame may belong to a different app. */
export function surfaceReader(clicks: readonly ClickEvent[], frames: readonly FrameInfo[], focus: readonly FocusEvent[]) {
  const clicksById = new Map(clicks.map(c => [c.id, c]));
  const framesById = new Map(frames.map(f => [f.id, f]));
  const events = [...focus].sort((a, b) => a.t - b.t);
  return (evidence: Evidence[]): RecordedSurface[] | null => {
    const items: RecordedSurface[] = [];
    const add = (app: string | null, url: string | null) => {
      const origin = webOrigin(url);
      if (origin) items.push({ kind: 'origin', value: origin });
      if (app) items.push({ kind: 'app', value: app });
    };
    for (const e of evidence) {
      if (e.kind !== 'screen' && e.kind !== 'click') continue;
      const frame = e.frameId ? framesById.get(e.frameId) : undefined;
      const click = e.kind === 'click' && e.clickId ? clicksById.get(e.clickId) : frame?.kind === 'before' && frame.clickId ? clicksById.get(frame.clickId) : undefined;
      if (click) add(click.app, click.url);
      if (frame) {
        // Without a captured URL on a click, an old focus event in the same browser can be from a different tab.
        const exact = events.findLast(f => f.t <= frame.t);
        const aligned = exact?.app && exact.app === frame.app && exact.title && exact.title === frame.window && frame.t - exact.t <= 1;
        add(frame.app, aligned ? exact.url : null);
      }
    }
    const result = unionSurfaces(items);
    return result.length ? result : null;
  };
}

const genericTool = /^(?:(?:google )?chrome|chromium|firefox|safari|(?:microsoft )?edge|browser|terminal|iterm2?|shell|powershell|kubectl|lens|electron|arc|brave)(?: browser)?$/i;

export interface AccessRequirement {
  step: string;
  demonstratedTool: string | null;
  service: string | null;
  identities: string[];
  component: string | null;
  scope: string | null;
  operations: Operation[];
  surfaces: RecordedSurface[];
  alternatives: ServiceUse[];
  unknowns: string[];
}

// Only documented, exact product endpoints share an identity. Other ports, subdomains and custom deployments stay separate.
function serviceIdentity(identity: string): string {
  if (identity === 'origin:https://mail.google.com' || identity === 'origin:https://gmail.googleapis.com') return 'provider:google/gmail';
  return identity;
}

export function stepAccess(n: WorkflowNode): AccessRequirement {
  const use = cleanUse(n.serviceUse);
  const surfaces = unionSurfaces(n.surfaces);
  const origins = surfaces.filter(s => s.kind === 'origin').map(s => s.value);
  const desktop = surfaces.filter(s => s.kind === 'app' && !genericTool.test(s.value));
  const appName = serviceLabel(n.app);
  const names = appName?.split(/\s[—–]\s/);
  const hint = names?.length === 2 && genericTool.test(names[0]!) ? serviceLabel(names[1]) : appName;
  const named = use?.service ?? hint;
  const service = named && !genericTool.test(named) ? named : null;
  // Never attach a backend grant to a browser or desktop client just because it appeared in the demo.
  const ids = [...new Set(origins.map(s => serviceIdentity('origin:' + s)))];
  if (!ids.length && desktop.length === 1 && (!service || desktop[0]!.value.toLowerCase() === service.toLowerCase())) ids.push('app:' + desktop[0]!.value.toLowerCase());
  if (!ids.length && service) ids.push('service:' + service.toLowerCase());
  const operations = use?.operations.length ? use.operations : n.action === 'read' ? ['read' as const] : ['unknown' as const];
  return { step: n.id, demonstratedTool: use?.tool ?? null, service, identities: ids, component: use?.component ?? null, scope: use?.scope ?? null, operations, surfaces,
    unknowns: [...(ids.length === 1 ? [] : ['service identity']), ...(use?.component ? [] : ['component']), ...(use?.scope ? [] : ['target account or environment']), ...(operations.includes('unknown') ? ['operation'] : []), ...(n.serviceAlternatives?.length ? ['conflicting requirements'] : [])],
    alternatives: (n.serviceAlternatives ?? []).map(cleanUse).filter(v => v !== null) };
}

export const workflowAccess = (wf: Workflow) => wf.nodes.filter(n => n.type !== 'start' && n.type !== 'end').map(stepAccess);

/** A path is a complete walk, not an arbitrary subset of the workflow's grants. */
export function pathAccess(wf: Workflow, edgeIds: readonly string[]) {
  const trace = tracePath(wf, edgeIds);
  if (!trace?.complete) return null;
  const byId = new Map(wf.nodes.map(n => [n.id, n]));
  const requirements = trace.route.map(edge => byId.get(edge.from)!)
    .filter(n => n.type !== 'start').map(stepAccess);
  const confirm = requirements.filter(r => r.operations.some(op => op === 'write' || op === 'execute' || op === 'send'));
  const clarify = requirements.filter(r => r.unknowns.length);
  return { requirements, confirmSteps: confirm.map(r => r.step), clarifySteps: clarify.map(r => r.step) };
}

export function accessGroups(requirements: AccessRequirement[], separateScopes = false) {
  const groups = new Map<string, { title: string; identities: string[]; surfaces: RecordedSurface[]; steps: AccessRequirement[] }>();
  for (const r of requirements) {
    const title = r.service ?? r.surfaces.find(s => s.kind === 'origin')?.value ?? r.surfaces.find(s => s.kind === 'app' && r.identities.includes('app:' + s.value.toLowerCase()))?.value ?? 'Service to identify';
    const key = JSON.stringify([title.toLowerCase(), r.identities, separateScopes ? r.scope : null]);
    const group = groups.get(key) ?? { title, identities: r.identities, surfaces: [], steps: [] };
    group.steps.push(r);
    group.surfaces = unionSurfaces(group.surfaces, r.surfaces);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function accessQuestions(results: ReturnType<typeof compareAccess>): string[] {
  const asks = new Set<string>();
  for (const r of results) {
    if (r.status === 'available') continue;
    const target = [r.service, r.component, r.scope].filter(Boolean).join(' · ');
    if (!target || r.operation === 'unknown') {
      asks.add('Which system and operation does step ' + r.step + ' require?');
    } else if (r.status === 'unverified') {
      asks.add('Which connection and account cover ' + target + ' for ' + operationNames[r.operation].toLowerCase() + ' access?');
    } else if (r.operation === 'read') {
      asks.add('Can you supply the required information from ' + target + ' or connect read-only access?');
    } else {
      const action = { write: 'make the change', send: 'send the message', execute: 'run the operation' }[r.operation];
      asks.add('Can an authorized person ' + action + ' for ' + target + ', or provide a connection limited to that operation?');
    }
  }
  return [...asks];
}

export interface AgentCapability {
  identity: string;
  service: string | null;
  component: string | null;
  scope: string;
  operations: Operation[];
  tool: string;
  targetConfirmed: boolean;
  confirmedSteps?: string[];
}
const norm = (v: string | null) => v?.trim().toLowerCase() || '';

/** Inventory is supplied by the receiving client for this run. This function never invokes a tool. */
export function compareAccess(requirements: AccessRequirement[], inventory: AgentCapability[], complete: boolean) {
  return requirements.flatMap(r => r.operations.map(operation => {
    const matches = inventory.filter(c => r.identities.includes(serviceIdentity(c.identity)));
    const target = matches.filter(c => (!r.service || norm(c.service) === norm(r.service)) && (!r.scope || c.scope?.trim() === r.scope.trim()));
    const equivalent = target.filter(c => !r.component || c.component?.trim() === r.component.trim());
    // When the recording lacks a resource or environment, the host must bind this specific step for this run.
    const bound = (c: AgentCapability) => c.targetConfirmed && !!scopeLabel(c.scope) && !!serviceLabel(c.tool) &&
      ((!!r.component && !!r.scope) || (!!serviceLabel(c.component) && c.confirmedSteps?.includes(r.step) === true));
    const exact = equivalent.find(c => bound(c) && c.operations.includes(operation));
    let status: 'available' | 'missing' | 'unverified' = 'unverified';
    if (!r.operations.includes('unknown') && r.identities.length === 1 && !r.alternatives.length) {
      if (exact) status = 'available';
      else if (complete) {
        const noOperation = equivalent.length > 0 && equivalent.every(c => bound(c) && c.operations.length > 0 && !c.operations.includes('unknown') && !c.operations.includes(operation));
        if (!matches.length || (noOperation && equivalent.length === matches.length)) status = 'missing';
      }
    }
    return { step: r.step, service: r.service ?? r.surfaces.find(s => s.kind === 'origin')?.value ?? null, component: r.component, operation, status,
      tool: status === 'available' ? serviceLabel(exact?.tool) : null, scope: status === 'available' ? scopeLabel(exact?.scope) : r.scope,
      confirmation: operation === 'read' ? 'check current authorization for this scope' : 'confirm exact action and target' };
  }));
}
