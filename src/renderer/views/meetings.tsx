// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useCallback, useMemo, useEffect, useRef, useState } from 'preact/hooks';
import { summarizeSpeakers, transcriptPage } from '../../core/transcript-speakers.ts';
import { TranscriptSpeakers } from './transcript-speakers.tsx';
import type { SentSummary } from '../../core/llm/destination.ts';
import type { MeetingItem, MeetingReview, TranscriptSegment } from '../../core/schemas.ts';
import { emptySuggestion, handoffProblem, outcomeLabels, surroundingPassages, type HandoffPreview, type MeetingEngine, type MeetingListEntry, type MeetingRoute } from '../../shared/meeting.ts';
import { StateBadge, Button, Card, Checkbox, Field, Loading, Notice, Select, TextArea, TextInput } from '../components/ui.tsx';
import { Dialog } from '../components/dialog.tsx';
import { IconArrowRight, IconBranch, IconBulb, IconCheckCircle, IconChevronLeft, IconClock, IconFile, IconLock, IconPlus, IconZap } from '../components/icons.tsx';
import { duration, plural, when } from '../format.ts';
import { useApp } from '../state.tsx';
import { ProjectPicker, useProjectCreation } from './project-pick.tsx';

export function MeetingIntake({ recording, file, onClose }: { recording?: string; file?: File; onClose: () => void }) {
  const { api, navigate, attempt } = useApp();
  const [consent, setConsent] = useState(false);
  const [names, setNames] = useState(false);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    if (!consent || busy) return;
    setBusy(true);
    const id = await attempt(async () => {
      if (recording) return api.reviewRecording(recording, consent, names);
      if (file && file.size > 4 * 1024 * 1024) throw new Error('Choose a transcript under 4 MiB.');
      return api.importMeeting(consent, names, file ? { name: file.name, text: await file.text() } : undefined);
    }, 'Choose an authorized recording or a timed VTT or SRT transcript.');
    setBusy(false);
    if (id) {
      onClose();
      navigate({ view: 'meetings', id });
    }
  };
  return <Dialog
    title="Start a meeting review"
    onClose={() => { if (!busy) onClose(); }}
    actions={<>
      <Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!consent} busy={busy} onClick={() => void start()}>{recording || file ? 'Create review' : 'Choose transcript…'}</Button>
    </>}>
    <p>{file ? 'Use ' + file.name + ' for this review.' : recording ? 'Use a copy of the processed transcript.' : 'Use a VTT or SRT transcript from Zoom, Teams or another meeting platform.'} Importing reads the file on this computer. Model analysis is a separate choice.</p>
    <div class="form"><Checkbox checked={consent} onChange={setConsent}>I have permission to use this transcript for project knowledge.</Checkbox>
      <Checkbox checked={names} onChange={setNames}>Keep speaker labels from the transcript</Checkbox></div>
  </Dialog>;
}

export function MeetingsView({ id }: { id?: string }) {
  const { api, navigate } = useApp();
  const [limit, setLimit] = useState(20);
  const [list, setList] = useState<MeetingListEntry[] | null>(null);
  const [meeting, setMeeting] = useState<MeetingReview | null>(null);
  const [error, setError] = useState('');
  const [intake, setIntake] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    const task = id ? api.getMeeting(id).then(m => { if (active) setMeeting(m); }) : api.listMeetings().then(rows => { if (active) setList(rows); });
    void task.catch(e => { if (active) setError(String(e.message || e)); });
    return () => { active = false; };
  }, [id, reload]);
  return <div class="page page-narrow meeting-page">
    {id && <div class="crumbs"><Button
      size="sm"
      variant="ghost"
      icon={<IconChevronLeft size={14} />}
      onClick={() => navigate({ view: 'meetings' })}>Meeting reviews</Button></div>}
    {error ? <Notice tone="danger" title={error} actions={<Button onClick={() => setReload(n => n + 1)}>Reload</Button>} /> : id ? meeting?.id === id ? <MeetingWorkspace key={id} meeting={meeting} onChange={updated => setMeeting(current => current?.id === updated.id ? updated : current)} /> : <Loading /> : <>
      <header class="page-head"><div><h1>Meeting reviews</h1><p class="page-sub">Import a VTT or SRT transcript. You choose which decisions and procedures to share.</p></div>
        <Button variant="primary" icon={<IconPlus size={15} />} onClick={() => setIntake(true)}>Import transcript</Button></header>
      {list === null ? <Loading /> : list.length > 0 ? <section aria-labelledby="private-reviews">
        <h2 id="private-reviews">Private reviews</h2>
        <div class="meeting-list">{list.slice(0, limit).map(row => (
          <button class="meeting-row" key={row.id} onClick={() => navigate({ view: 'meetings', id: row.id })}>
            <IconFile size={17} />
            <span><strong>{row.title || 'Untitled meeting'}</strong><small>{when(row.createdAt)}</small></span>
            <IconArrowRight size={15} />
          </button>
        ))}</div>
        {list.length > limit && <div class="collection-more">
          <Button size="sm" onClick={() => setLimit(n => n + 20)}>Show {Math.min(20, list.length - limit)} more</Button>
          <span class="muted small">{limit} of {list.length}</span>
        </div>}
      </section> : <p class="muted">Reviews stay private. Save individual outcomes to a project when they’re ready.</p>}
    </>}
    {intake && <MeetingIntake onClose={() => setIntake(false)} />}
  </div>;
}

const outcomeIcons = { procedure: IconBranch, knowledge: IconBulb, automation: IconZap, action: IconClock };

function OutcomeRow({ item, cue, disabled, onOpen }: { item: MeetingItem; cue: TranscriptSegment | undefined; disabled: boolean; onOpen: () => void }) {
  const Icon = outcomeIcons[item.kind];
  return <button type="button" class="meeting-row outcome-row" data-kind={item.kind} disabled={disabled} onClick={onOpen}>
    <Icon size={17} class="outcome-icon" />
    <span><strong>{item.title || 'Untitled outcome'}</strong>
      <small class="outcome-source"><span>{outcomeLabels[item.kind]}</span>{cue && <><span class="cue-time">{duration(cue.start)}</span>{cue.speaker && <span>{cue.speaker}</span>}</>}</small></span>
    {item.question?.trim() && !item.answer.trim() && <StateBadge tone="warning">Question open</StateBadge>}
    <IconArrowRight size={15} />
  </button>;
}

function MeetingWorkspace({ meeting: m, onChange }: { meeting: MeetingReview; onChange: (m: MeetingReview) => void }) {
  const { api, navigate, attempt, notify, library } = useApp();
  const [sent, setSent] = useState<SentSummary | null>(null);
  const [initialProject, setInitialProject] = useState<string | null>(null);
  const [editing, setEditing] = useState<MeetingItem | null>(null);
  const [engine, setEngine] = useState<MeetingEngine | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [preview, setPreview] = useState<{ file: HandoffPreview; route: MeetingRoute } | null>(null);
  const running = useRef(false);
  useEffect(() => () => { if (running.current) void api.cancelMeetingAnalysis(m.id).catch(() => undefined); }, [m.id]);
  const cues = m.transcript.segments;
  const speakers = useMemo(() => summarizeSpeakers(m.transcript), [m.transcript]);
  const readPage = useCallback(async (group: string | null, offset: number) => transcriptPage(m.transcript, group, offset), [m.transcript]);
  const analyze = async () => {
    if (!engine?.allowed || analyzing) return;
    running.current = true;
    setAnalyzing(true);
    setEngine(null);
    const next = await attempt(() => api.analyzeMeeting(m.id, m.version, engine.token), 'Review passages manually, or check the model in Settings and try again.');
    running.current = false;
    setAnalyzing(false);
    if (next) {
      onChange(next);
      notify({ kind: 'info', message: plural(next.items.length - m.items.length, 'new outcome') + ' suggested.' });
    }
  };
  const edit = (item: MeetingItem) => {
    setInitialProject(null);
    setEditing(item);
  };
  const editNew = (cue: number) => edit({ ...emptySuggestion(cue), id: crypto.randomUUID(), answer: '', savedTo: null });
  const save = async (item: MeetingItem, project: string | null) => {
    setBusy(true);
    try {
      const next = await attempt(() => api.saveMeetingItem(m.id, m.version, item), 'Reopen the meeting if it has changed.');
      if (!next) return;
      onChange(next);
      if (project) {
        const route = { id: m.id, version: next.version, item: item.id, project };
        const file = await attempt(() => api.previewMeetingHandoff(route), 'Check the reviewed wording and choose a project.');
        if (!file) return;
        setPreview({ file, route });
      }
      setEditing(null);
    } finally { setBusy(false); }
  };
  const approve = async () => {
    if (!preview || busy) return;
    setBusy(true);
    const next = await attempt(() => api.approveMeetingHandoff(preview.route, preview.file.token), 'Reopen the review and check the destination again.');
    setBusy(false);
    if (!next) return;
    onChange(next);
    setPreview(null);
    notify({
      kind: 'success',
      message: 'Handoff saved to the project.',
      action: { label: 'Open project', run: () => navigate({ view: 'project', slug: preview.route.project, tab: 'agents' }) }
    });
  };
  const aside = m.items.filter(item => m.setAside?.includes(item.id));
  const toggleAside = async (item: MeetingItem, value: boolean) => {
    setBusy(true);
    const next = await attempt(() => api.setMeetingItemAside(m.id, m.version, item.id, value, value ? item : undefined), 'Reopen the review and try again.');
    setBusy(false);
    if (next) {
      onChange(next);
      setEditing(null);
    }
  };
  const privateItems = m.items.filter(item => !item.savedTo && !m.setAside?.includes(item.id)).sort((a, b) => Number(!!b.question && !b.answer) - Number(!!a.question && !a.answer));
  const candidates = privateItems.filter(item => item.kind !== 'action');
  const actions = privateItems.filter(item => item.kind === 'action');
  const shared = m.items.filter(item => item.savedTo);
  const projectTitle = (slug: string) => library?.projects.find(p => p.slug === slug)?.title ?? slug;
  return <>
    <header class="page-head"><div class="page-head-main"><h1>{m.title}</h1>
      <p class="page-sub meeting-meta"><span><IconLock size={13} /> Private review</span><span>{duration(cues.at(-1)?.end)}</span><span>{plural(cues.length, 'transcript passage')}</span></p></div></header>
    <Card title="Review for your projects" actions={<Button
      size="sm"
      disabled={analyzing}
      onClick={async () => {
        const e = await attempt(() => api.getMeetingEngine(), 'Check your engine settings.');
        if (e) setEngine(e);
      }}>Find with model…</Button>}>
      {analyzing && <Notice title="Reading the transcript…" actions={<Button onClick={() => void api.cancelMeetingAnalysis(m.id)}>Cancel analysis</Button>} />}
      {candidates.length
        ? <div class="meeting-list">{candidates.map(item => <OutcomeRow key={item.id} item={item} cue={cues[item.cues[0]!]} disabled={analyzing} onOpen={() => edit(item)} />)}</div>
        : <p class="muted">{shared.length || actions.length || aside.length ? 'No project outcomes are waiting for review.' : 'Select a passage to draft a procedure, project knowledge or an automation proposal.'}</p>}
      <div class="outcome-actions">
        {candidates[0] && <Button variant="primary" size="sm" disabled={analyzing} onClick={() => edit(candidates[0]!)}>Review next outcome</Button>}
        <Button variant={candidates.length ? 'ghost' : 'primary'} size="sm" disabled={analyzing} icon={<IconPlus size={14} />} onClick={() => setShowSource(true)}>Select a passage</Button>
      </div>
    </Card>
    <TranscriptSpeakers key={m.id} summary={speakers} readPage={readPage} usePassage={analyzing || busy ? undefined : editNew} />
    {actions.length > 0 && <details class="meeting-private-actions">
      <summary>One-time actions ({actions.length})<span>Meeting only</span></summary>
      <div class="meeting-list">{actions.map(item => <OutcomeRow key={item.id} item={item} cue={cues[item.cues[0]!]} disabled={analyzing} onOpen={() => edit(item)} />)}</div>
    </details>}
    {aside.length > 0 && <details class="meeting-aside"><summary>Set aside ({aside.length})</summary>{aside.map(item => <div class="meeting-row" key={item.id}><span>{item.title || 'Untitled outcome'}</span><Button size="sm" disabled={busy || analyzing} onClick={() => void toggleAside(item, false)}>Restore</Button></div>)}</details>}
    {shared.length > 0 && <Card title="Saved to projects"><div class="meeting-list">{shared.map(item => <button
      key={item.id}
      class="meeting-row"
      onClick={() => navigate({ view: 'project', slug: item.savedTo!, tab: 'agents' })}><span><strong>{item.title}</strong><small>{projectTitle(item.savedTo!)}</small></span><IconArrowRight size={15} /></button>)}</div></Card>}
    <div class="meeting-footer"><details onToggle={e => {
      if (e.currentTarget.open) void attempt(() => api.getMeetingSends(m.id), 'Reopen the review.').then(r => setSent(r ?? null));
    }}><summary><IconLock size={14} /> Transcript and model activity</summary><span>{m.transcript.source === 'asr' ? m.transcript.model?.startsWith('custom-local-api:') ? 'Custom speech server' : 'On-device transcription' : 'Imported transcript'} · Revision <code>{m.revision.slice(0, 12)}</code></span>{sent && <p>{sent.requests ? sent.where.map(w => w.engine + ' · ' + w.where + ' · ' + plural(w.requests, 'request')).join(' / ') : 'No model requests recorded.'}</p>}</details><Button variant="ghost" size="sm" disabled={analyzing} onClick={() => setRemoving(true)}>Delete private review…</Button></div>
    {showSource && <CuePicker
      cues={cues}
      selected={[]}
      onClose={() => setShowSource(false)}
      onSelect={i => {
        setShowSource(false);
        editNew(i);
      }} />}
    {editing && <OutcomeEditor
      key={editing.id}
      item={editing}
      cues={cues}
      busy={busy}
      initialProject={initialProject}
      onAside={m.items.some(row => row.id === editing.id) ? edits => void toggleAside(edits, true) : undefined}
      onClose={() => setEditing(null)}
      onSave={save} />}
    {preview && <FilePreview
      file={preview.file}
      heading={'Save to ' + projectTitle(preview.route.project)}
      action="Approve and save"
      busy={busy}
      onClose={() => {
        setInitialProject(preview.route.project);
        setEditing(m.items.find(i => i.id === preview.route.item) ?? null);
        setPreview(null);
      }}
      onCommit={approve}
      note="Only this file enters the project. Copying it to an agent workspace is a separate step." />}
    {engine && <Dialog
      title="Analyze transcript"
      onClose={() => setEngine(null)}
      actions={<><Button onClick={() => setEngine(null)}>Cancel</Button>{engine.allowed
        ? <Button variant="primary" onClick={() => void analyze()}>{engine.local ? 'Analyze locally' : 'Send transcript text'}</Button>
        : <Button onClick={() => navigate({ view: 'settings', section: 'engines' })}>Open Engines</Button>}</>}>
      <p>{engine.allowed ? 'Transcript text and any model-generated candidates needed to check for conflicting rules will go to ' + engine.label + '. Suggestions stay in private review.' : engine.label}</p>
      {engine.allowed && <p class="muted small">Speaker-label fields, project files and images are excluded. Names spoken in the transcript can still appear in its text.</p>}
    </Dialog>}
    {removing && <Dialog
      title="Delete this private review?"
      tone="danger"
      onClose={() => { if (!busy) setRemoving(false); }}
      actions={<><Button disabled={busy} onClick={() => setRemoving(false)}>Keep review</Button>
        <Button
          variant="danger"
          busy={busy}
          onClick={async () => {
            setBusy(true);
            const ok = await attempt(async () => {
              await api.deleteMeeting(m.id, m.version);
              return true;
            }, 'Reopen the meeting and try again.');
            setBusy(false);
            if (ok) navigate({ view: 'meetings' });
          }}>Delete review</Button></>}>
      <p>This deletes the review’s transcript copy, drafts and request log. Approved project files and the original recording have their own copies.</p></Dialog>}
  </>;
}

function CuePicker({ cues, selected, onSelect, onClose }: { cues: TranscriptSegment[]; selected: number[]; onSelect: (i: number) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const match = cues.map((cue, i) => ({ cue, i })).filter(({ cue }) => (cue.text + ' ' + (cue.speaker ?? '')).toLowerCase().includes(query.trim().toLowerCase()));
  return <Dialog wide title="Select a transcript passage" onClose={onClose} actions={<Button onClick={onClose}>Close</Button>}>
    <Field label="Find words or a speaker" htmlFor="meeting-search"><TextInput id="meeting-search" autoFocus value={query} onInput={v => {
      setQuery(v);
      setLimit(50);
    }} /></Field>
    <div class="meeting-cues">{match.slice(0, limit).map(({ cue, i }) => <button key={i} class="meeting-cue" disabled={selected.includes(i)} onClick={() => onSelect(i)}>
      <small>{duration(cue.start)} – {duration(cue.end)}{cue.speaker && ' · ' + cue.speaker}</small><span>{cue.text}</span></button>)}
      {!match.length && <p class="muted">No matching passages.</p>}
      {match.length > limit && <Button onClick={() => setLimit(n => n + 50)}>Show more passages</Button>}
    </div>
  </Dialog>;
}

function OutcomeEditor({ item, cues, busy, initialProject, onAside, onClose, onSave }: { initialProject: string | null; onAside?: (edits: MeetingItem) => void; item: MeetingItem; cues: TranscriptSegment[]; busy: boolean; onClose: () => void; onSave: (item: MeetingItem, project: string | null) => Promise<void> }) {
  // Retain branch wording while editing, but never include hidden fields in a save or preview.
  const [draft, setDraft] = useState(item);
  const [includeDecision, setIncludeDecision] = useState(!!item.decision);
  const canBranch = draft.kind === 'procedure' || (draft.kind === item.kind && !!item.decision && draft.kind !== 'action');
  const form = canBranch && includeDecision ? draft : { ...draft, decision: null };
  const [project, setProject] = useState<string | null>(initialProject);
  const [addCue, setAddCue] = useState(false);
  const [editText, setEditText] = useState(!item.title || !item.lines.length);
  const patch = (values: Partial<MeetingItem>) => setDraft(s => ({ ...s, ...values }));
  const problem = handoffProblem(form);
  const [showContext, setShowContext] = useState(false);
  const evidence = surroundingPassages(form.cues, cues.length);
  const hasContext = evidence.some(row => !row.cited);
  const creation = useProjectCreation(setProject);
  const passagePicker = addCue && <CuePicker cues={cues} selected={form.cues} onClose={() => setAddCue(false)}
    onSelect={i => {
      patch({ cues: [...form.cues, i].sort((a, b) => a - b) });
      setAddCue(false);
    }} />;
  return <Dialog
    next={creation.dialog || passagePicker}
    wide
    title={item.title || 'Draft an outcome'}
    onClose={() => { if (!busy) onClose(); }}
    actions={<><Button disabled={busy} onClick={onClose}>Cancel</Button>{onAside && <Button variant="ghost" disabled={busy} onClick={() => onAside(form)}>{draft === item && form.decision === item.decision ? 'Set aside' : 'Save and set aside'}</Button>}
      <Button variant={form.kind === 'action' ? 'primary' : 'secondary'} disabled={busy} onClick={() => void onSave(form, null)}>Save private draft</Button>
      {form.kind !== 'action' && <Button variant="primary" busy={busy} disabled={!project || !!problem} onClick={() => void onSave(form, project)}>Preview handoff</Button>}</>}>
    <div class="meeting-editor"><div class="meeting-context">
        {!editText && <section class="meeting-wording"><h3 tabIndex={-1} data-autofocus>{outcomeLabels[form.kind]}</h3>{form.context && <p>{form.context}</p>}
          {form.kind === 'procedure' ? <ol>{form.lines.map((line, i) => <li key={i}>{line}</li>)}</ol> : <ul>{form.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
          {form.decision && <div class="meeting-decision" role="group" aria-label="Decision paths">
            <div class="decision-question"><i aria-hidden="true" />{form.decision.condition || 'Decision to clarify'}</div>
            <dl class="decision-paths">{(['yes', 'no'] as const).map(key => <div key={key}>
              <dt>{key === 'yes' ? 'Yes' : 'No'}</dt><dd>{form.decision![key] || 'Outcome to clarify'}</dd>
            </div>)}</dl></div>}
          {form.check && <div class="meeting-verification"><IconCheckCircle size={16} /><span><strong>Verify</strong> · {form.check}</span></div>}
          <Button size="sm" onClick={() => setEditText(true)}>Edit wording and decisions</Button></section>}
        {editText && <div class="form"><Field label="Outcome type" htmlFor="outcome-kind"><Select
          id="outcome-kind"
          value={form.kind}
          options={Object.entries(outcomeLabels).map(([value, label]) => ({ value: value as MeetingItem['kind'], label }))}
          onChange={kind => patch({ kind })} /></Field>
          <Field label="Title" htmlFor="outcome-title"><TextInput id="outcome-title" value={form.title} onInput={title => patch({ title })} /></Field>
          <Field label="When does this apply?" htmlFor="outcome-context"><TextInput id="outcome-context" value={form.context} onInput={context => patch({ context })} /></Field>
          <Field label={form.kind === 'procedure' ? 'Steps, one per line' : 'Reviewed wording'} htmlFor="outcome-lines"><TextArea id="outcome-lines" value={form.lines.join('\n')} onInput={v => patch({ lines: v.split('\n') })} /></Field>
          <Field label="How can someone verify the result?" htmlFor="outcome-check"><TextInput id="outcome-check" value={form.check} onInput={check => patch({ check })} /></Field>
          {canBranch && <div class="form">
            <Checkbox checked={!!form.decision} onChange={on => {
              setIncludeDecision(on);
              if (on && !draft.decision) patch({ decision: { condition: '', yes: '', no: '' } });
            }}>Include a decision branch</Checkbox>
            {form.decision && (['condition', 'yes', 'no'] as const).map(k => <Field key={k} label={{ condition: 'Decision to check', yes: 'If yes', no: 'If no' }[k]} htmlFor={'meeting-' + k}><TextInput id={'meeting-' + k} value={form.decision![k]} onInput={v => patch({ decision: { ...form.decision!, [k]: v } })} /></Field>)}
          </div>}
          {!item.question && <Field label="Open question or assumption" htmlFor="outcome-question"><TextInput id="outcome-question" value={form.question ?? ''} onInput={v => patch({ question: v || null, answer: '' })} /></Field>}
        </div>}
      </div>
      <section class="meeting-evidence"><div class="evidence-heading"><h3>Transcript evidence</h3>
        {hasContext && <button type="button" class="link" aria-expanded={showContext} aria-controls="outcome-passages" onClick={() => setShowContext(v => !v)}>{showContext ? 'Hide context' : 'Show context'}</button>}</div>
      <div id="outcome-passages" class={showContext && hasContext ? 'passage-context-scroll' : undefined} role={showContext && hasContext ? 'region' : undefined} aria-label={showContext && hasContext ? 'Cited and surrounding transcript passages' : undefined} tabIndex={showContext && hasContext ? 0 : undefined}>{evidence.filter(row => row.cited || showContext).map(({ index, cited }) => {
        const cue = cues[index]!;
        return <blockquote key={index} class={cited ? 'cited-passage' : 'context-passage'}>
          <small>{showContext && hasContext && <strong>{cited ? 'Cited' : 'Context'} · </strong>}{duration(cue.start)} – {duration(cue.end)}{cue.speaker && ' · ' + cue.speaker}</small>
          <p>{cue.text}</p>
          {editText && cited && form.cues.length > 1 && <Button variant="ghost" size="sm" onClick={() => patch({ cues: form.cues.filter(n => n !== index) })}>Remove passage</Button>}
        </blockquote>;
      })}</div>
      {editText && <Button size="sm" onClick={() => setAddCue(true)}>Add passage</Button>}</section>
      <div class="meeting-detail form">
        {form.question && <div class="meeting-clarify" data-answered={!!form.answer.trim()}><h3>{form.question}</h3><Field label="Reviewer answer or stop condition" htmlFor="outcome-answer"><TextArea id="outcome-answer" value={form.answer} onInput={answer => patch({ answer })} /></Field></div>}
        {form.kind !== 'action' && <div class="meeting-route">
          <Field label="Destination project" htmlFor="outcome-project"><ProjectPicker onNew={creation.start} id="outcome-project" value={project} onChange={setProject} /></Field>
          {(problem || !project) && <p class="muted small">{problem || 'Choose a destination project to preview this handoff.'}</p>}
        </div>}</div></div></Dialog>;
}

export function FilePreview({ file, heading, note, action, busy, onClose, onCommit }: { file: HandoffPreview; heading: string; note: string; action: string; busy: boolean; onClose: () => void; onCommit: () => void }) {
  return <Dialog
    wide
    title={heading}
    onClose={() => { if (!busy) onClose(); }}
    actions={<><Button disabled={busy} onClick={onClose}>Back</Button>
      <span onKeyDownCapture={e => {
        if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
        if (e.key.toLowerCase() === 'a' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !busy) {
          e.preventDefault();
          onCommit();
        }
      }} onKeyUpCapture={e => { if (e.key === ' ') e.preventDefault(); }}>
        <Button variant="primary" title={action + ' · press A when focused'} busy={busy} onClick={onCommit}>{action} <kbd>A</kbd></Button>
      </span></>}>
    <p>{note}</p><p class="meeting-path">{file.path}</p><pre class="meeting-preview" tabIndex={0}>{file.markdown}</pre>
  </Dialog>;
}
