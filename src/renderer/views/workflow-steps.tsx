// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Steps tab: the nested steps (decisions with their branches, like SKILL.md), each with its frames, inline edits,
// evidence, confirm and delete. All edits go through the pure functions in core/review.ts.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { LOW_CONFIDENCE, type GraphIssue, type StepItem } from '../../core/graph.ts';
import { EditStepAccess } from './workflow-access.tsx';
import { confirmNode, unconfirmNode, updateEdgeLabel, updateNode, type NodePatch } from '../../core/review.ts';
import type { Evidence, Workflow, WorkflowNode } from '../../core/schemas.ts';
import type { LightboxItem } from '../components/dialog.tsx';
import { IconAlert, IconLibrary, IconBranch, IconCheck, IconChevronDown, IconEye, IconTrash, IconUndo } from '../components/icons.tsx';
import { Button, Markup, QuietInput, cx } from '../components/ui.tsx';
import { duration, percent, plainTitle, plural } from '../format.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { frameUrl, useApp } from '../state.tsx';

export interface StepsCtx extends Pick<WorkflowDetail, 'project' | 'stepNotes'> {
  wf: Workflow;
  frames: Record<string, string>;
  evidenceSpeakers: Record<string, (string | null)[]>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  apply: (edit: (w: Workflow) => Workflow) => void;
  nodeIssues: Map<string, GraphIssue[]>;
  edgeIssues: Map<string, GraphIssue[]>;
  openLightbox: (items: LightboxItem[], start: number, title: string) => void;
  requestDelete: (nodeId: string) => void;
}

export function StepsTab({ items, orphans, ctx, details, onDelete, low }: {
  items: StepItem[];
  orphans: WorkflowNode[];
  ctx: StepsCtx;
  details: ComponentChildren;
  onDelete: () => void;
  low: WorkflowNode[];
}) {
  const { wf } = ctx;
  const firstLow = low[0];
  return (
    <div class="steps-tab">
      <div class="steps-overview">
        <About wf={wf} onDelete={onDelete}>{details}</About>
        {firstLow && <button type="button" class="link steps-check" title="Show the first step with limited evidence"
          onClick={() => {
            ctx.onSelect(firstLow.id);
            document.getElementById('step-head-' + firstLow.id)?.focus();
          }}><IconAlert size={14} />Check {plural(low.length, 'step')}</button>}
      </div>
      {items.length ? <StepList items={items} ctx={ctx} /> : <p class="muted">This workflow has no steps yet.</p>}
      {orphans.length ? (
        <section class="orphans">
          <h3 class="subhead">
            <IconAlert size={14} /> Not connected to the flow
          </h3>
          <p class="muted small">These steps can’t be reached from the start. Delete them, or undo the edit that disconnected them.</p>
          {orphans.map((n) => (
            <StepCard key={n.id} node={n} number="–" ctx={ctx} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function About({ wf, children, onDelete }: { wf: Workflow; children: ComponentChildren; onDelete: () => void }) {
  return (
    <details class="about">
      <summary>Workflow details</summary>
      <div class="about-body">
        {children}
        {wf.goal ? (
          <div class="about-row">
            <h4>Goal</h4>
            <p>{wf.goal}</p>
          </div>
        ) : null}
        {wf.whenToUse.length ? (
          <div class="about-row">
            <h4>When to use</h4>
            <ul>
              {wf.whenToUse.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {wf.rules.length ? (
          <div class="about-row">
            <h4>Rules</h4>
            <ul>
              {wf.rules.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {wf.parameters.length ? (
          <div class="about-row">
            <h4>Parameters</h4>
            <dl class="params">
              {wf.parameters.map((p) => (
                <div key={p.name}>
                  <dt>
                    <span class="param">{p.name}</span>
                  </dt>
                  <dd>
                    {p.description}
                    {p.examples.length ? <span class="muted"> — e.g. {p.examples.join(', ')}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        <div>
          <Button size="sm" variant="danger-quiet" icon={<IconTrash size={14} />} onClick={onDelete}>Delete workflow</Button>
        </div>
      </div>
    </details>
  );
}

function StepList({ items, ctx }: { items: StepItem[]; ctx: StepsCtx }) {
  return (
    <ol class="step-list">
      {items.map((it) =>
        it.kind === 'goto' ? (
          <li key={`goto-${it.nodeId}`} class="goto">
            <span>Continue at step {it.number ?? '?'}</span>
            <Button size="sm" variant="ghost" onClick={() => ctx.onSelect(it.nodeId)}>
              Show
            </Button>
          </li>
        ) : it.kind === 'step' ? (
          <li key={it.node.id}>
            <StepCard node={it.node} number={it.number} ctx={ctx} />
          </li>
        ) : (
          <li key={it.node.id} class="decision">
            <StepCard node={it.node} number={it.number} ctx={ctx} />
            <div class="branches">
              {it.branches.map((b, i) => {
                const problems = ctx.edgeIssues.get(b.edge.id) ?? [];
                return (
                  <div key={b.edge.id} class={cx('branch', problems.length > 0 && 'is-problem')}>
                    <div class="branch-head">
                      <IconBranch size={14} class="branch-icon" />
                      <span class="branch-if">If</span>
                      <QuietInput
                        class="branch-label"
                        value={b.edge.label}
                        placeholder="When should this branch be taken?"
                        label={`Condition for branch ${i + 1} of ${plainTitle(it.node.title)}`}
                        onCommit={(v) => ctx.apply((w) => updateEdgeLabel(w, b.edge.id, v))}
                      />
                    </div>
                    {problems.map((p, k) => (
                      <div key={k} class="inline-issue">
                        <IconAlert size={13} /> {p.message} Type the condition above.
                      </div>
                    ))}
                    {b.items.length ? <StepList items={b.items} ctx={ctx} /> : <div class="branch-empty">Nothing extra to do — carry on with the next step.</div>}
                  </div>
                );
              })}
            </div>
          </li>
        ),
      )}
    </ol>
  );
}

function lowReason(n: WorkflowNode): string {
  const shown = n.evidence.some((e) => e.kind === 'click' || e.kind === 'screen');
  if (!n.evidence.length) return 'This step has no citation.';
  if (!shown) return 'The recording only describes this step.';
  return 'The recording provides limited evidence.';
}

function StepCard({ node: n, number, ctx }: { node: WorkflowNode; number: string; ctx: StepsCtx }) {
  const open = ctx.selected === n.id;
  const low = !n.confirmed && n.confidence < LOW_CONFIDENCE;
  const problems = ctx.nodeIssues.get(n.id)?.filter((p) => !p.edgeId) ?? [];
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && !ref.current?.contains(document.activeElement)) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [open]);
  const kind = n.type === 'decision' ? 'Decision' : n.type === 'check' ? 'Check' : null;
  const where = [n.app, n.screen].filter(Boolean).join(' · ');
  return (
    <div ref={ref} id={`step-${n.id}`} class={cx('step', `is-${n.type}`, open && 'is-open', low && 'is-low', problems.some((p) => p.severity === 'error') && 'is-problem')}>
      <button type="button" class="step-head" id={'step-head-' + n.id} aria-expanded={open} onClick={() => ctx.onSelect(open ? null : n.id)}>
        <span class="step-num" title={number}>{number.length > 12 ? '…' + number.slice(-6) : number}</span>
        <span class="step-head-main">
          <span class="step-title" title={plainTitle(n.title)}>
            <Markup text={n.title} />
          </span>
          {(kind || where || low || n.confirmed) && <span class="step-sub">
            {kind && <span class="step-kind">{kind}</span>}
            {where && <span class="step-where" title={where}>{where}</span>}
            {low && <span class="step-caution"><IconAlert size={13} /> Limited evidence</span>}
            {n.confirmed && <span class="step-checked"><IconCheck size={13} /> Checked</span>}
          </span>}
        </span>
        <span class="step-head-side">
          <IconChevronDown size={16} class="step-chevron" />
        </span>
      </button>
      {problems.length ? (
        <div class="step-problems">
          {problems.map((p, i) => (
            <div key={i} class={cx('inline-issue', p.severity === 'warning' && 'is-warning')}>
              <IconAlert size={13} /> {p.message} {fixFor(p)}
            </div>
          ))}
        </div>
      ) : null}
      {open ? <StepBody n={n} number={number} low={low} ctx={ctx} /> : null}
    </div>
  );
}

function fixFor(p: GraphIssue): string {
  switch (p.code) {
    case 'unreachable':
      return 'Delete it, or undo the change that disconnected it.';
    case 'dead-end':
      return 'Undo the last delete, or delete this step too.';
    case 'decision-branches':
      return 'Delete the decision to keep a single path.';
    case 'decision-unlabelled':
      return 'Type a condition for the branch.';
    case 'multiple-next':
      return 'Delete one of the following steps.';
    default:
      return '';
  }
}

function stepFrames(n: WorkflowNode, frames: Record<string, string>): LightboxItem[] {
  const evs = n.evidence.filter((e): e is Evidence & { frameId: string } => !!e.frameId).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  const seen = new Set<string>();
  const out: LightboxItem[] = [];
  let hadBefore = false;
  for (const e of evs) {
    const key = `${e.recordingId ?? ''}/${e.frameId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const src = frameUrl(frames, e.frameId, e.recordingId);
    if (!src) continue;
    const zoomSrc = frameUrl(frames, e.frameId, e.recordingId, true);
    const caption = e.t !== null ? `at ${duration(e.t)}` : undefined;
    out.push({ src, label: zoomSrc ? 'Before the click' : hadBefore ? 'After' : 'Screen', caption });
    if (zoomSrc) {
      hadBefore = true;
      out.push({ src: zoomSrc, label: 'Zoom on the click', caption });
    }
  }
  return out;
}

const KIND_LABEL: Record<Evidence['kind'], string> = { click: 'Click', screen: 'Screen', speech: 'Speech', qa: 'Q&A' };

function StepBody({ n, number, low, ctx }: { n: WorkflowNode; number: string; low: boolean; ctx: StepsCtx }) {
  const edit = (patch: NodePatch) => ctx.apply((w) => updateNode(w, n.id, patch));
  const { navigate } = useApp();
  const project = ctx.project;
  const notes = ctx.stepNotes.filter(f => f.node === n.id);
  const shots = stepFrames(n, ctx.frames);
  const title = `Step ${number}: ${plainTitle(n.title)}`;
  return (
    <div class="step-body">
      {project && notes.length > 0 && <section class="learn-context" aria-label="Project knowledge">
        <h4><IconLibrary size={14}/> Project knowledge · {project.title}</h4>
        {notes.map(note => <p key={note.id}>
          <button type="button" class="link" aria-label={'See source for ' + note.id}
            onClick={() => navigate({ view: 'project', slug: project.slug, tab: 'knowledge', factId: note.id })}>{note.id}</button>
          {' · '}{note.verify && <strong>Verify with owner · </strong>}{note.text}
        </p>)}
      </section>}
      {low ? (
        <div class="confirm-bar">
          <IconEye size={16} />
          <div>
            <strong>Check this step before confirming.</strong> {lowReason(n)}
          </div>
          <Button size="sm" icon={<IconCheck size={14} />} onClick={() => ctx.apply((w) => confirmNode(w, n.id))}>
            Confirm step
          </Button>
        </div>
      ) : null}

      {shots.length ? (
        <div class="frames" aria-label="Frames">
          {shots.map((s, i) => (
            <button key={i} type="button" class={cx('frame-thumb', s.label.startsWith('Zoom') && 'is-zoom')} onClick={() => ctx.openLightbox(shots, i, title)} aria-label={`Open ${s.label.toLowerCase()} ${s.caption ?? ''}`}>
              <img src={s.src} alt="" loading="lazy" />
              <span class="frame-label">{s.label}</span>
            </button>
          ))}
        </div>
      ) : n.type === 'action' || n.type === 'check' ? (
        <p class="muted small no-frames">No screenshots are available for this step.</p>
      ) : null}

      <div class="fields">
        <Row label="Title">
          <QuietInput value={n.title} label="Title" placeholder="An instruction, e.g. Click **Save**" onCommit={(v) => edit({ title: v })} />
        </Row>
        {n.type === 'decision' ? (
          <Row label="Question">
            <QuietInput value={n.question} label="Question" placeholder="What is being decided?" multiline onCommit={(v) => edit({ question: v })} />
          </Row>
        ) : (
          <Row label="Target">
            <div class="pair">
              <QuietInput value={n.target?.label ?? null} label="Target label" placeholder="Control label, exactly as shown" onCommit={(v) => edit({ target: { label: v } })} />
              <span class="pair-sep">as</span>
              <QuietInput class="is-narrow" value={n.target?.role ?? null} label="Target role" placeholder="button, tab…" onCommit={(v) => edit({ target: { role: v } })} />
            </div>
          </Row>
        )}
        {n.type === 'action' ? (
          <>
            <Row label="Value" hint="Use {{name}} for values that change next time.">
              <QuietInput value={n.value} mono label="Value" placeholder="Text to type or option to pick" onCommit={(v) => edit({ value: v })} />
            </Row>
            <Row label="Example">
              <QuietInput value={n.example} label="Example" placeholder="The value seen in the recording" onCommit={(v) => edit({ example: v })} />
            </Row>
          </>
        ) : null}
        <Row label="Why">
          <QuietInput value={n.why} multiline label="Why" placeholder="Why this step matters" onCommit={(v) => edit({ why: v })} />
        </Row>
        {n.type !== 'decision' ? (
          <Row label="Expect">
            <QuietInput value={n.expect} multiline label="Expect" placeholder="What you should see afterwards" onCommit={(v) => edit({ expect: v })} />
          </Row>
        ) : null}
        <Row label="Details">
          <QuietInput value={n.detail} multiline label="Details" placeholder="Anything else to know" onCommit={(v) => edit({ detail: v })} />
        </Row>
        <Row label="Where">
          <div class="pair">
            <QuietInput value={n.app} label="App" placeholder="App" onCommit={(v) => edit({ app: v })} />
            <span class="pair-sep">·</span>
            <QuietInput value={n.screen} label="Screen" placeholder="Screen or page" onCommit={(v) => edit({ screen: v })} />
          </div>
        </Row>
      </div>

      <EditStepAccess key={n.id} n={n} save={serviceUse => edit({serviceUse})}/>
      {n.evidence.length ? (
        <details class="evidence">
          <summary>
            Evidence <span class="muted">({n.evidence.length})</span>
            <span class="evidence-conf">
              {n.confirmed ? 'Confirmed by you' : `${percent(n.confidence)} confidence`}
              {n.support > 1 ? ` · shown in ${n.support} recordings` : ''}
            </span>
          </summary>
          <ul>
            {n.evidence.map((e, i) => (
              <li key={i}>
                <span class="ev-kind">{KIND_LABEL[e.kind]}</span>
                <span class={cx('ev-grade', `is-${e.grade}`)}>{e.grade}</span>
                {e.t !== null ? <span class="ev-time">{duration(e.t)}</span> : null}
                <span class="ev-what">{ctx.evidenceSpeakers[n.id]?.[i] && <strong class="ev-speaker">{ctx.evidenceSpeakers[n.id]?.[i]} · </strong>}{e.quote ? <q>{e.quote}</q> : e.frameId ? `Frame ${e.frameId}` : e.qaId ? 'An answered question' : e.clickId ? `Click ${e.clickId}` : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : !n.confirmed && <p class="muted small">{percent(n.confidence)} confidence</p>}

      <div class="step-actions">
        {n.confirmed ? (
          <Button size="sm" variant="ghost" icon={<IconUndo size={14} />} onClick={() => ctx.apply((w) => unconfirmNode(w, n.id))}>
            Checked by you — undo
          </Button>
        ) : !low ? (
          <Button size="sm" variant="ghost" icon={<IconCheck size={14} />} onClick={() => ctx.apply((w) => confirmNode(w, n.id))}>
            Mark as checked
          </Button>
        ) : null}
        <span class="spacer" />
        <Button size="sm" variant="danger-quiet" icon={<IconTrash size={14} />} onClick={() => ctx.requestDelete(n.id)}>
          {n.type === 'decision' ? 'Delete decision' : 'Delete step'}
        </Button>
      </div>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <div class="field-row">
      <div class="field-row-label">{label}</div>
      <div class="field-row-value">
        {children}
        {hint ? <div class="field-row-hint">{hint}</div> : null}
      </div>
    </div>
  );
}
