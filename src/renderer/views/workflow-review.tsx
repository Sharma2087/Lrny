// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Lightbox } from '../components/dialog.tsx';
import { groupedReads, reviewFrame, type ReviewQuestion } from '../../core/question-review.ts';
import { LOW_CONFIDENCE } from '../../core/graph.ts';
import { orderReview } from '../../core/guided-review.ts';
import { AccessFields, AccessSummary, useForEdit, validUse } from './workflow-access.tsx';
import { issues, issuesByNode, type NodePatch } from '../../core/review.ts';
import type { InstallTarget, Workflow, WorkflowNode } from '../../core/schemas.ts';
import { reviewableSteps, type FieldChange, type ReviewPosition } from '../../core/workflow-review.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { CardFlow } from '../components/card-flow.tsx';
import { IconAlert, IconCheck, IconCheckCircle, IconChevronLeft, IconChevronRight } from '../components/icons.tsx';
import { Button, Checkbox, Field, Kbd, Markup, TextArea, TextInput } from '../components/ui.tsx';
import { duration, plainTitle, plural } from '../format.ts';
import { TARGET_LABEL } from './library.tsx';

export function EvidencePanel({ node, detail }: { node: WorkflowNode; detail: WorkflowDetail }) {
  const [at, setAt] = useState(0);
  const sources = new Map(detail.workflow.sources.map((s) => [s.recordingId, s.title]));
  const only = sources.size === 1 ? [...sources.keys()][0] : null;
  const citations = node.evidence.map((e, i) => {
    const id = e.recordingId ?? only;
    // Frame IDs restart in every recording. An unqualified ID is safe only in a single-take workflow.
    const src = e.frameId && id ? detail.frames[id + '/' + e.frameId] ?? (sources.size === 1 ? detail.frames[e.frameId] : null) : null;
    return { e, src, speaker: detail.evidenceSpeakers[node.id]?.[i], source: id ? sources.get(id) ?? id : 'Recording unspecified' };
  });
  const frames = citations.filter((c) => c.src);
  const frame = frames[at];
  const quotes = citations.filter((c) => c.e.quote);
  const extra = citations.filter((c) => !c.src && !c.e.quote);
  const answers = detail.workflow.knowledge.filter((k) => k.nodeIds.includes(node.id) && k.question);
  const context = (c: typeof citations[number]) => [c.speaker, c.source, c.e.t === null ? null : duration(c.e.t)].filter(Boolean).join(' · ');
  return <aside class="review-evidence" aria-label="Recording evidence">
    <h3>Recording evidence</h3>
    {frame?.src && <figure class="review-screen"><img src={frame.src} alt={'Screen from ' + frame.source + (frame.e.t !== null ? ' at ' + duration(frame.e.t) : '')} />
      <figcaption>{context(frame)}</figcaption>
      {frames.length > 1 && <div class="review-frame-nav"><Button size="sm" variant="ghost" disabled={at === 0} onClick={() => setAt(at - 1)} label="Previous screenshot" icon={<IconChevronLeft size={15} />} />
        <span>Screenshot {at + 1} of {frames.length}</span><Button size="sm" variant="ghost" disabled={at === frames.length - 1} onClick={() => setAt(at + 1)} label="Next screenshot" icon={<IconChevronRight size={15} />} /></div>}
    </figure>}
    {quotes.map((c, i) => <blockquote key={i}><p>“{c.e.quote}”</p><cite>{context(c)}</cite></blockquote>)}
    {extra.map((c, i) => <p key={i} class="review-citation">{c.e.frameId ? 'Screenshot unavailable' : ({ qa: 'Recorded Q&A', speech: 'Speech', click: 'Click', screen: 'Screen' }[c.e.kind])}<small>{context(c)}</small></p>)}
    {answers.map(k => <details key={k.id} class="review-answer"><summary>{!k.answer && <strong>Open question · </strong>}{k.question}</summary><p>{k.answer || 'No verified answer. Ask the owner before relying on this step.'}</p>
      <small>{[k.asker ? 'Asked by ' + k.asker : null, k.answer && k.answerer ? 'Answered by ' + k.answerer : null, k.recordingId ? sources.get(k.recordingId) ?? k.recordingId : null, k.t === null ? null : 'Question at ' + duration(k.t)].filter(Boolean).join(' · ')}</small></details>)}
    {!citations.length && !answers.length && <p class="muted small">This step has no cited moment in the recording.</p>}
  </aside>;
}

function FieldChanges({ fields }: { fields: FieldChange[] }) {
  return <dl class="review-changes">{fields.map((f) => <div key={f.label}><dt>{f.label}</dt><dd><span>Previously</span> {f.before || 'Empty'}</dd><dd><span>Now</span> {f.after || 'Empty'}</dd></div>)}</dl>;
}

function StepEditor({ n, busy, onSave, onCancel }: { n: WorkflowNode; busy: boolean; onSave: (patch: NodePatch) => void; onCancel: () => void }) {
  const form = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { form.current?.querySelector('input')?.focus(); }, []);
  const [edit, setEdit] = useState<NodePatch>({ title: n.title, detail: n.detail, question: n.question, why: n.why, expect: n.expect, value: n.value, example: n.example, target: n.target, app: n.app, screen: n.screen });
  const text = (key: 'why' | 'expect' | 'value' | 'example' | 'app' | 'screen' | 'question', label: string) =>
    <Field label={label} htmlFor={'review-' + key}><TextInput id={'review-' + key} value={edit[key] ?? ''} onInput={v => setEdit({ ...edit, [key]: v })} /></Field>;
  return <div ref={form} class="review-editor">
    <Field label="Step title" htmlFor="review-step-title"><TextInput id="review-step-title" value={edit.title ?? ''} onInput={v => setEdit({ ...edit, title: v })} /></Field>
    {n.type === 'decision' && text('question', 'Decision question')}
    <Field label="Details" htmlFor="review-step-details"><TextArea id="review-step-details" rows={2} value={edit.detail ?? ''} onInput={v => setEdit({ ...edit, detail: v })} /></Field>
    <details><summary>Service access</summary><AccessFields value={edit.serviceUse ?? useForEdit(n)} onChange={serviceUse => setEdit({...edit, serviceUse})}/></details>
    <details><summary>Other step fields</summary><div class="review-editor">
      {text('why', 'Reason')}{text('expect', 'Expected result')}{text('app', 'App')}{text('screen', 'Screen')}
      {n.type !== 'decision' && <><Field label="Target label" htmlFor="review-target"><TextInput id="review-target" value={edit.target?.label ?? ''} onInput={v => setEdit({ ...edit, target: { ...edit.target, label: v } })} /></Field>
        <Field label="Target role" htmlFor="review-role"><TextInput id="review-role" value={edit.target?.role ?? ''} onInput={v => setEdit({ ...edit, target: { ...edit.target, role: v } })} /></Field></>}
      {n.type === 'action' && <>{text('value', 'Value')}{text('example', 'Example')}</>}
    </div></details>
    <div class="flow-primary"><Button disabled={busy} onClick={onCancel}>Cancel</Button><Button variant="primary" busy={busy} disabled={!edit.title?.trim() || (!!edit.serviceUse && !validUse(edit.serviceUse))} onClick={() => onSave(edit)}>Save edit</Button></div>
  </div>;
}

export function WorkflowReview({ resume, questions, onQuestions, detail, numbers, onSave, onApprove, onInstall, onTest, onClose, onInspect, onProjectFolders, autoInstall }: {
  detail: WorkflowDetail; numbers: Map<string, string>; autoInstall: InstallTarget[];
  resume?: ReviewPosition; questions: ReviewQuestion[]; onQuestions: (position: ReviewPosition) => void;
  onSave: (id: string | string[], version: number, patch?: NodePatch) => Promise<WorkflowDetail | undefined>;
  onApprove: (version: number) => Promise<WorkflowDetail | undefined>;
  onTest: () => void;
  onInstall: (target: InstallTarget) => Promise<void>; onClose: () => void; onInspect: (id?: string) => void; onProjectFolders?: () => void;
}) {
  const wf = detail.workflow;
  const found = issues(wf);
  const flags = issuesByNode(wf, found);
  const blocking = found.find(issue => issue.severity === 'error');
  const initial = resume?.version === wf.version ? resume : undefined;
  const [queue, setQueue] = useState(() => initial?.queue ?? orderReview(reviewableSteps(wf).filter((n) => !n.confirmed), (n) => ({
    flagged: flags.has(n.id), contradiction: conflictingAnswers(wf, n.id).length > 0, confidence: n.confidence,
  })).map((n) => n.id));
  const [zoom, setZoom] = useState<number | null>(null);
  const [group, showGroup] = useState(false);
  const readList = useRef<HTMLDivElement>(null);
  const lastZoom = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (zoom === null && lastZoom.current !== null) {
      readList.current?.querySelectorAll('button')[lastZoom.current]?.focus();
    }
    lastZoom.current = zoom;
  }, [zoom]);
  const [chosen, choose] = useState<string[]>([]);
  const reads = groupedReads(wf, questions, detail.frames);
  const [index, setIndex] = useState(initial?.index ?? 0);
  const [outcomes, setOutcomes] = useState<Record<string, string>>(initial?.outcomes ?? {});
  const [expected, setExpected] = useState(wf.version);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const id = queue[index];
  const n = wf.nodes.find((s) => s.id === id);
  const all = reviewableSteps(wf);
  const pending = all.filter((s) => !s.confirmed);
  const approved = wf.status === 'approved';
  const stale = !approved && !busy && expected !== wf.version;
  const changes = detail.reviewChanges;
  const edited = changes?.edited.find((s) => s.id === id)?.fields ?? [];
  const move = (next: number) => { if (!running.current) { setEditing(false); setIndex(next); } };
  const skip = () => { if (!n || running.current || editing) return; setOutcomes({ ...outcomes, [n.id]: n.confirmed ? 'confirmed' : 'skipped' }); move(index + 1); };
  const check = async (patch?: NodePatch) => {
    if (!n || running.current || stale || (editing && !patch)) return;
    running.current = true; setBusy(true);
    try {
      const d = await onSave(n.id, expected, patch);
      if (d) {
        setExpected(d.workflow.version); setEditing(false);
        if (!patch) { setOutcomes({ ...outcomes, [n.id]: 'confirmed' }); setIndex(index + 1); }
      }
    } finally { running.current = false; setBusy(false); }
  };
  const approve = async () => {
    if (running.current || stale || pending.length || id || approved || blocking) return;
    running.current = true; setBusy(true);
    try { await onApprove(expected); } finally { running.current = false; setBusy(false); }
  };
  const install = async (target: InstallTarget) => {
    if (running.current) return;
    running.current = true; setBusy(true);
    try { await onInstall(target); } finally { running.current = false; setBusy(false); }
  };
  const saveGroup = async () => {
    if (running.current || stale || !chosen.length || chosen.some(key => !reads.some(r => r.id === key))) return;
    running.current = true; setBusy(true);
    try {
      const d = await onSave(chosen, expected);
      if (d) {
        setQueue(queue.filter(key => !chosen.includes(key)));
        setIndex(queue.slice(0, index).filter(key => !chosen.includes(key)).length);
        setExpected(d.workflow.version); showGroup(false); choose([]);
      }
    } finally { running.current = false; setBusy(false); }
  };
  const restart = () => {
    setZoom(null); showGroup(false); choose([]);
    setQueue(orderReview(pending, (s) => ({ flagged: flags.has(s.id), contradiction: conflictingAnswers(wf, s.id).length > 0, confidence: s.confidence })).map((s) => s.id));
    setIndex(0); setEditing(false); setExpected(wf.version); setOutcomes({});
  };
  const back = () => { if (index > 0 && !editing) move(index - 1); };
  const close = () => { if (!running.current) onClose(); };
  const current = n && !approved && !stale;
  const conflicts = n ? conflictingAnswers(wf, n.id) : [];
  const sharing = [...new Set([...autoInstall, ...detail.installedTo])];
  const ask = questions.length > 0 && <Button size="sm" disabled={busy || editing} onClick={() => onQuestions({ queue, index, outcomes, version: wf.version })}>
    {plural(questions.length, 'open question')}</Button>;
  if (zoom !== null && group && !stale && !approved && reads.length) {
    return <Lightbox title="Read step evidence" start={zoom} onClose={() => setZoom(null)}
      items={reads.map(r => ({ src: reviewFrame(wf, r, detail.frames)!, label: plainTitle(r.title) }))}/>;
  }
  return <CardFlow label="Step review" wide keys={queue} index={index} outcomes={outcomes} onClose={close}
    shortcuts={stale || group || editing || approved ? {} : { a: current ? () => void check() : () => void approve(), e: current ? () => setEditing(true) : undefined, s: skip, arrowleft: back }}
    hint={current && !group && !editing && <><Kbd>A</Kbd> Approve step <Kbd>E</Kbd> Edit <Kbd>S</Kbd> Skip <Kbd>←</Kbd> Back</>}>
    {stale ? <div class="flow-card"><h2 class="flow-question">This draft changed</h2><p>Your saved checks are kept. Continue with the latest version.</p><div><Button variant="primary" onClick={restart}>Review latest version</Button></div></div>
    : group && !approved ? <section class="flow-card read-review">
      <h2 class="flow-question">Check read-only steps together</h2>
      <p class="muted">Select the steps you verified against their screenshots. Everything else stays in review.</p>
      <div class="read-review-list" ref={readList}>{reads.map((r, i) => <div class="read-row" key={r.id}>
          <Checkbox disabled={busy} checked={chosen.includes(r.id)}
            onChange={value => choose(previous => value ? [...previous, r.id] : previous.filter(key => key !== r.id))}>
            <strong>{plainTitle(r.title)}</strong><br/>{[r.app, r.screen, r.serviceUse?.component, r.serviceUse?.scope].filter(Boolean).join(' · ')}
            {r.detail && <p>{r.detail}</p>}{r.expect && <p>{r.expect}</p>}
          </Checkbox>
          <button type="button" onClick={() => setZoom(i)} title="Enlarge screenshot">
            <img loading="lazy" alt={'Evidence for ' + r.title} src={reviewFrame(wf, r, detail.frames)!}/>
          </button>
        </div>)}</div>
      <div class="flow-primary"><Button disabled={busy} onClick={() => showGroup(false)}>Back</Button>
        <Button class="flow-commit" variant="primary" disabled={!chosen.length} busy={busy} onClick={() => void saveGroup()}>Approve {plural(chosen.length,'step')}</Button></div>
    </section> : current && n ? <div key={n.id} class="flow-card workflow-review-card">
      <div class="flow-meta review-meta"><span title={wf.title}>{wf.title}</span>
        {reads.length > 1 && !editing && <Button size="sm" disabled={busy} onClick={() => showGroup(true)}>Review {reads.length} read-only steps</Button>}
        {ask}</div>
      <div class="review-columns"><section class="review-content"><div class="flow-meta"><span title={'Workflow path ' + (numbers.get(n.id) ?? n.id)}>Map step {(numbers.get(n.id)?.length ?? 0) > 12 ? all.findIndex(s => s.id === n.id) + 1 : numbers.get(n.id) ?? '–'}</span>{n.app && <span class="review-app" title={n.app}>{n.app}</span>}{n.confirmed ? <span>Checked</span> : n.confidence < LOW_CONFIDENCE ? <span class="review-limited">Limited evidence</span> : null}</div>
        {editing ? <StepEditor n={n} busy={busy} onCancel={() => setEditing(false)} onSave={p => void check(p)} /> : <>
        <h2 class="flow-question"><Markup text={n.title} /></h2>
        {n.question && n.question !== n.title && <p>{n.question}</p>}
        {n.detail && <p><Markup text={n.detail} /></p>}
        {n.value && <p><strong>Value</strong> <code>{n.value}</code></p>}
        {n.expect && <p><strong>Expected result</strong><br/><Markup text={n.expect} /></p>}
        {n.why && <p class="muted">{n.why}</p>}
        {n.type === 'decision' && <ul>{wf.edges.filter((e) => e.from === n.id).map((e) => <li key={e.id}>{e.label || 'Missing condition'} → {plainTitle(wf.nodes.find((s) => s.id === e.to)?.title ?? e.to)}</li>)}</ul>}
        <AccessSummary n={n}/>
        {conflicts.length > 0 && <div><strong>Different answers were recorded</strong>{conflicts.map(k => <p key={k.id}>{k.answerer ? k.answerer + ' · ' : ''}{k.answer}</p>)}</div>}
        {flags.get(n.id)?.map((issue, i) => <p key={i} class="inline-issue">{issue.message} <button type="button" class="link" onClick={() => onInspect(n.id)}>Open step</button></p>)}
        {changes?.added.includes(n.id) && <p class="review-change-note">Added since approved version {changes.version}.</p>}
        {edited.length > 0 && <details class="review-change-note"><summary>Changed since approved version {changes?.version}</summary><FieldChanges fields={edited}/></details>}
        </>}
      </section><EvidencePanel node={n} detail={detail}/></div>
      {!editing && <div class="flow-actions"><div class="flow-secondary"><Button variant="ghost" size="sm" disabled={index === 0 || busy} onClick={back} icon={<IconChevronLeft size={15}/>}>Back</Button><Button variant="ghost" disabled={busy} onClick={skip}>Skip</Button></div>
        <div class="flow-primary"><Button disabled={busy} onClick={() => setEditing(true)}>Edit step</Button><Button class="flow-commit" variant="primary" busy={busy} icon={<IconCheck size={15}/>} onClick={() => void check()}>{n.confirmed ? 'Continue' : 'Approve step'}</Button></div></div>}
    </div> : <div class="flow-done review-done">
      {!approved && (pending.length || blocking) ? <IconAlert size={26} class="review-limited" /> : <IconCheckCircle size={28} class="flow-done-mark"/>}
      <h2 class="flow-question">{approved ? 'Workflow approved' : pending.length ? 'Review paused' : blocking ? 'One more change is needed' : 'Ready to approve'}</h2>
      <strong>{wf.title}</strong><p>{all.length - pending.length} of {plural(all.length, 'review item')} checked.{pending.length ? ' Skipped steps stay in your draft.' : ''}</p>
      {ask}
      {!approved && changes && <details class="review-change-note"><summary>Changes since approved version {changes.version}</summary>
        <p>{plural(changes.added.length, 'added step')} · {plural(changes.edited.length, 'edited step')} · {plural(changes.removed.length, 'removed step')}</p>
        {changes.removed.map((title, i) => <p key={i}>Removed · {plainTitle(title)}</p>)}<FieldChanges fields={changes.workflow}/></details>}
      {approved ? <><p class="muted">{detail.installedTo.length ? 'Installed in ' + detail.installedTo.map((t) => TARGET_LABEL[t]).join(', ') + '.' : 'Install for your own use, or link a project folder to share the workflow with its approved rules.'}</p>
        <div class="flow-primary">{(['claude','agents'] as const).filter(t => !detail.installedTo.includes(t)).map(t => <Button key={t} disabled={busy} onClick={() => void install(t)}>Add to {TARGET_LABEL[t]}</Button>)}</div>
        <div class="flow-primary">{onProjectFolders && <Button onClick={onProjectFolders}>Project folders</Button>}<Button disabled={busy} onClick={onTest}>Test skill</Button><Button variant="ghost" onClick={close}>Done</Button></div></>
        : <>{blocking && <p class="review-error">{blocking.message}</p>}
      {!pending.length && !blocking && <p class="muted small">{sharing.length ? 'Approval updates ' + sharing.map(t => TARGET_LABEL[t]).join(', ') + '.' : 'After approval, you can install this skill.'}{detail.project && ' Lrny will try to sync linked folders. Check Project folders for skipped items.'}</p>}
        <div class="flow-primary">{index > 0 && <Button variant="ghost" disabled={busy} onClick={back}>Back</Button>}
        {pending.length ? <Button variant="primary" onClick={restart}>Review remaining steps</Button>
          : blocking ? <Button variant="primary" onClick={() => onInspect(blocking.nodeId ?? undefined)}>Open workflow to fix</Button>
          : <Button variant="primary" class="flow-commit" busy={busy} onClick={() => void approve()}>Approve workflow <Kbd>A</Kbd></Button>}</div></>}
    </div>}
  </CardFlow>;
}

/** A repeated question with differing answers deserves attention before routine steps. */
function conflictingAnswers(wf: Workflow, nodeId: string) {
  const atStep = wf.knowledge.filter((k) => k.nodeIds.includes(nodeId) && k.question && k.answer);
  const normalize = (text: string | null) => text?.trim().toLowerCase();
  return atStep.filter(k => atStep.some(other => normalize(k.question) === normalize(other.question) && normalize(k.answer) !== normalize(other.answer)));
}
