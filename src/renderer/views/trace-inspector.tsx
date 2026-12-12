// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Read-only companion to the map. Even the destinations are graph edges, never tool calls.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { LOW_CONFIDENCE } from '../../core/graph.ts';
import type { Workflow } from '../../core/schemas.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import type { tracePath } from '../../shared/workflow-trace.ts';
import { IconArrowRight, IconBranch, IconEye } from '../components/icons.tsx';
import { Badge, Button, Confidence, Markup } from '../components/ui.tsx';
import { plainTitle } from '../format.ts';
import { AccessSummary, PathAccess } from './workflow-access.tsx';
import { EvidencePanel } from './workflow-review.tsx';

export function TraceInspector({ wf, detail, trace, numbers, onMove, onInspect }: {
  wf: Workflow;
  detail: WorkflowDetail;
  trace: NonNullable<ReturnType<typeof tracePath>>;
  numbers: Map<string, string>;
  onMove: (trail: string[]) => void;
  onInspect: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const nodes = new Map(wf.nodes.map(n => [n.id, n]));
  const n = nodes.get(trace.current.id)!;
  const terminal = n.type === 'start' || n.type === 'end';
  const branch = n.type === 'decision' || trace.choices.length > 1;
  const path = trace.route.map(e => e.id);
  const outgoing = new Map<string, typeof wf.edges>();
  for (const e of wf.edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from)!.push(e);
  }
  const lastDecision = trace.route.findLastIndex(e => (outgoing.get(e.from)?.length ?? 0) > 1);
  const finalStep = nodes.get(trace.route.at(-1)?.from ?? '');
  const expected = n.expect || (trace.complete && finalStep?.expect);
  const genericEnd = /^(end|done|finish|complete)[.!]?$/i.test(n.title.trim());
  const where = [n.app, n.screen, n.target?.label].filter(Boolean).join('  ›  ');
  const title = (id: string) => {
    const node = nodes.get(id);
    return plainTitle(node?.question || node?.title || 'Continue');
  };
  useLayoutEffect(() => { panel.current?.scrollTo({ top: 0 }); }, [n.id]);
  const go = (next: string[]) => {
    panel.current?.focus({ preventScroll: true });
    onMove(next);
  };
  return <section class="wf-tabs-pane path-pane" aria-label="Path preview">
    <header><strong><IconEye size={16}/> Skill walkthrough</strong>
      <Button size="sm" variant="ghost" onClick={onInspect}>{terminal ? 'Show steps' : 'Inspect step'}</Button>
    </header>
    <div class="wf-tab-content path-detail" tabIndex={-1} ref={panel} onKeyDown={e => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
      if (e.key === 'Escape') onInspect();
      else if (e.key === 'ArrowLeft' && path.length) go(path.slice(0, -1));
      else if (e.key === 'ArrowRight' && !branch && trace.choices.length === 1) go([...path, trace.choices[0]!.id]);
      else return;
      e.preventDefault();
    }}>
      {!terminal && <div class="path-meta">
        <span>Step {numbers.get(n.id) ?? '–'}</span>
        {n.type === 'decision' && <Badge tone="warning" icon={<IconBranch size={13}/>}>Decision</Badge>}
        {!n.confirmed && n.confidence < LOW_CONFIDENCE && <Badge tone="warning">Needs a look</Badge>}
        <span class="spacer"/><Confidence value={n.confidence} confirmed={n.confirmed}/>
      </div>}
      <h2 aria-live="polite">{trace.complete && genericEnd ? 'Path summary' : title(n.id)}</h2>
      {trace.complete && lastDecision >= 0 && trace.route[lastDecision]?.label && <p class="path-choice">
        <IconBranch size={14}/>{trace.route[lastDecision]!.label}
      </p>}
      {where && <p class="muted small">{where}</p>}
      {n.detail && <p><Markup text={n.detail}/></p>}
      {n.value && <p><strong>Value</strong> <Markup text={n.value}/></p>}
      {n.why && <p><strong>Why</strong> <Markup text={n.why}/></p>}
      {expected && <p><strong>Expected result</strong> <Markup text={expected}/></p>}
      {trace.choices.length > 0 ? <div class="path-options" role="group" aria-label={branch ? 'Choose a branch' : 'Next step'}>
        {branch && <p>Choose the outcome you want to explore.</p>}
        {trace.choices.map((edge, i) =>
          <button type="button" key={edge.id} onClick={() => go([...path, edge.id])}>
            <span><strong>{edge.label?.trim() || (branch ? 'Path ' + (i + 1) : 'Next step')}</strong>{title(edge.to)}</span>
            <IconArrowRight size={17}/>
          </button>)}
      </div> : trace.complete ? <>
        <p class="muted small">This preview didn’t run or approve any steps.</p>
        {lastDecision >= 0 && <Button size="sm" icon={<IconBranch size={14}/>} onClick={() => go(path.slice(0,lastDecision))}>Try another branch</Button>}
        <PathAccess wf={wf} edges={path} step={id => <button type="button" class="link" onClick={() => go(path.slice(0, trace.route.findIndex(e => e.from === id)))}>
          {numbers.get(id)} · {title(id)}
        </button>}/>
        <ol class="path-summary" aria-label="Steps and choices on this path">{trace.route.map((edge, index) => {
          const step = nodes.get(edge.from)!;
          const siblings = outgoing.get(step.id)!;
          if (step.type === 'start' && !edge.label && siblings.length === 1) return null;
          const number = numbers.get(step.id);
          const label = edge.label?.trim() || (siblings.length > 1 ? 'Path ' + (siblings.findIndex(e => e.id === edge.id) + 1) : '');
          return <li key={edge.id}>
            <button type="button" onClick={() => go(path.slice(0,index))} title="Return to this step">
              <span class="path-index">{number ?? 'Start'}</span>
              <span>{title(step.id)}
                {label && <strong><IconBranch size={13}/>{label}</strong>}
                {number && !step.confirmed && step.confidence < LOW_CONFIDENCE && <small>Limited evidence</small>}
              </span>
            </button>
          </li>;
        })}</ol>
      </> : <p>No connected step leads forward. Go back or inspect the workflow to check its connections.</p>}
      {!terminal && <>
        <AccessSummary n={n}/>
        <EvidencePanel key={n.id} node={n} detail={detail}/>
      </>}
    </div>
  </section>;
}
