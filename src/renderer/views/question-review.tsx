// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ProjectDetail, WorkflowDetail } from '../../shared/api.ts';
import type { Fact } from '../../core/schemas.ts';
import { answerRecorded, citedFrames, questionLimits, indexNotes, projectEvidence, readSuggestions, type AgentSuggestion, type CheckPreview, type CheckReply, type ReviewQuestion } from '../../core/question-review.ts';
import { Dialog } from '../components/dialog.tsx';
import { Button, Checkbox, Field, TextArea } from '../components/ui.tsx';
import { IconFolder } from '../components/icons.tsx';
import { plainTitle, plural } from '../format.ts';
import { useApp } from '../state.tsx';
import { ProjectPicker, useProjectCreation } from './project-pick.tsx';

type Run = (job: () => Promise<void>) => void;
type Item = { q: ReviewQuestion; match: Fact | null };
type View = 'questions' | 'export' | 'reply';
// A changed question with a reused id must never inherit a previous draft.
const draftKey = (q: ReviewQuestion) => JSON.stringify([q.key, q.text, q.nodes, q.recommendation]);
function member(d: ProjectDetail, detail: WorkflowDetail) {
  return detail.project?.slug === d.project.slug && detail.workflow.sources.length > 0 &&
    detail.workflow.sources.every(s => d.recordings.some(r => r.id === s.recordingId));
}

export function QuestionReview({ detail, questions, step, question, onUpdate, onClose }: {
  detail: WorkflowDetail; questions: ReviewQuestion[]; step?: string; question?: string;
  onUpdate: (detail: WorkflowDetail) => void; onClose: () => void;
}) {
  const { api, navigate } = useApp();
  const wf = detail.workflow;
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, retry] = useState(0);
  const [filter, setFilter] = useState('');
  const [leaving, setLeaving] = useState<'close' | 'folders' | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const running = useRef(false);
  const [chosen, choose] = useState<string | null>(null);
  const [busy, working] = useState(false);
  const [error, fail] = useState('');
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const [view, show] = useState<View>('questions');
  const [focus, select] = useState(question ?? questions.find(q => step && q.nodes.includes(step))?.key);
  const [answers, setAnswers] = useState(new Map<string, string>());
  const [reply, setReply] = useState('');
  const [proposals, setProposals] = useState<{ version: number; items: AgentSuggestion[] } | null>(null);
  const notesInput = useRef<HTMLInputElement>(null);
  const [notes, setNotes] = useState<{ name: string; search: ReturnType<typeof indexNotes> } | null>(null);
  const loadNotes = (file: File) => run(async () => {
    if (file.size > 1_000_000 || !/\.(md|txt|markdown)$/i.test(file.name)) throw new Error('Choose a Markdown or text file up to 1 MB.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    setNotes({ name: file.name, search: indexNotes(text) });
    note('Local matches appear with each question. Only excerpts you select go into the model preview.');
  });
  const [saved, setSaved] = useState(0);
  const [message, note] = useState('');
  const run: Run = async job => {
    if (running.current) return;
    running.current = true;
    fail(''); note(''); working(true);
    try { await job(); } catch (err) { fail(err instanceof Error ? err.message : 'Reopen this review and try again.'); }
    finally { running.current = false; working(false); }
  };
  const change = (v: View) => { fail(''); note(''); show(v); };
  const slug = detail.project?.slug;
  useEffect(() => {
    let alive = true;
    setProject(null); setUnavailable(false);
    if (slug) void api.getProject(slug).then(p => { if (alive) setProject(p); }).catch(() => {
      if (alive) setUnavailable(true);
    });
    return () => { alive = false; };
  }, [slug, attempt]);

  const mapped = project && member(project, detail) ? project : null;
  const kb = useMemo(() => projectEvidence(mapped?.project ?? null), [mapped]);
  const rows = useMemo(() => questions.map(q => ({ q, match: kb.match(q, wf) })), [questions, kb, wf]);
  const query = filter.trim().toLowerCase();
  const visible = query ? rows.filter(({ q }) => q.text.toLowerCase().includes(query)) : rows;
  const matches = visible.filter(r => r.match);
  const needs = visible.filter(r => !r.match);
  const active = visible.find(r => r.q.key === focus) ?? needs[0] ?? matches[0];
  const edited = new Set(rows.filter(({ q, match }) => {
    const draft = answers.get(draftKey(q));
    return draft !== undefined && draft.trim() !== (match?.text ?? '').trim();
  }).map(r => r.q.key));
  const questionList = useRef<HTMLElement>(null);
  useEffect(() => {
    if (view === 'questions') questionList.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.q.key, view, mapped]);
  const passages = useMemo(() => notes && active ? notes.search(active.q.text) : [], [notes, active?.q.text]);
  const suggestions = proposals?.version === wf.version ? proposals.items : [];
  const recording = wf.sources.length === 1 ? wf.sources[0]?.recordingId : null;
  const approved = wf.status === 'approved';

  const leave = (to: 'close' | 'folders', discard = false) => {
    if (running.current) return;
    if (edited.size && !discard) { setLeaving(to); return; }
    if (to === 'folders' && mapped) navigate({ view: 'project', slug: mapped.project.slug, tab: 'agents', skill: wf.slug });
    else onClose();
  };
  const link = () => run(async () => {
    if (!recording || !chosen) return;
    await api.setRecordingProject(recording, chosen, 'link-only');
    onUpdate(await api.getWorkflow(wf.slug));
    note('Project linked. No processing was restarted.');
  });
  const save = (items: Item[], manual?: string, propose = false) => run(async () => {
    if (!items.length || (manual === undefined && items.some(({ q }) => edited.has(q.key)))) {
      throw new Error('Save edited answers individually.');
    }
    const fresh = mapped && items.some(r => r.match) ? await api.getProject(mapped.project.slug) : null;
    if (fresh) {
      const evidence = projectEvidence(fresh.project);
      setProject(fresh);
      if (!member(fresh, detail) || items.some(({ q, match }) => {
        if (!match) return false;
        const current = evidence.match(q, wf);
        return current?.id !== match.id || current.text !== match.text;
      }))
        throw new Error('Project knowledge changed. Review the current answers.');
    }
    let d: WorkflowDetail;
    const first = items[0]!;
    if (first.q.key.startsWith('owner:')) {
      d = await api.answerQuestion(wf.slug, first.q.key.slice(6), manual || first.match!.text, wf.version);
    } else {
      const owner = (await api.getSettings()).ownerName;
      const updated = items.reduce((current, { q, match }) => answerRecorded(current, q.key, manual || match!.text, owner), wf);
      d = await api.saveWorkflow(updated, wf.version);
    }
    if (proposals?.version === wf.version) setProposals({ ...proposals, version: d.workflow.version });
    setAnswers(previous => {
      const next = new Map(previous);
      for (const { q } of items) next.delete(draftKey(q));
      return next;
    });
    if (query && visible.every(r => items.some(s => s.q.key === r.q.key))) setFilter('');
    setSaved(count => count + items.length);
    onUpdate(d);
    select(undefined);
    if (propose && approved && mapped) {
      const knowledge = first.q.key.startsWith('owner:') ? d.workflow.knowledge.at(-1) :
        d.workflow.knowledge.find(k => 'recorded:' + k.id === first.q.key);
      try {
        if (!knowledge || knowledge.question !== first.q.text || knowledge.answer !== manual) throw new Error('Check the saved answer in Knowledge.');
        await api.proposeProjectAnswer(mapped.project.slug, wf.slug, d.workflow.version, knowledge.id);
        note('Project draft added. Review it in ' + mapped.project.title + ' → Knowledge before other skills use it.');
      } catch (error) {
        fail('Workflow answer saved. Project draft could not be added. ' + (error instanceof Error ? error.message : 'Check your project.'));
      }
    }
  });
  const importReply = () => run(async () => {
    const items = readSuggestions(reply, wf, questions);
    setFilter('');
    setProposals({ version: wf.version, items }); select(items[0]?.key); change('questions');
    note(plural(items.length, 'agent suggestion') + ' ready to review. Nothing saved yet.');
  });
  const list = (title: string, items: Item[]) => items.length > 0 && <section>
    <h3>{title}{items.length < rows.length && <span class="tab-count">{items.length}</span>}</h3>
    {items.map(({ q }) => <button type="button" key={q.key} aria-current={active?.q.key === q.key} disabled={busy}
      tabIndex={active?.q.key === q.key ? 0 : -1}
      onKeyDown={e => {
        if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        const buttons = [...questionList.current!.querySelectorAll<HTMLButtonElement>('section button')];
        const index = buttons.indexOf(e.currentTarget);
        const next = e.key === 'ArrowDown' ? index + 1 : e.key === 'ArrowUp' ? index - 1 :
          e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : null;
        if (next === null) return;
        e.preventDefault();
        buttons[next]?.focus();
        buttons[next]?.click();
      }}
      onClick={() => { select(q.key); fail(''); note(''); }}>
      <span class="qr-label" title={q.text}>{q.text}</span>{edited.has(q.key) && <small>Unsaved edit</small>}{suggestions.some(s => s.key === q.key) && <small>Agent reply</small>}
    </button>)}
  </section>;
  const creation = useProjectCreation(choose);
  const confirmLeave = leaving && <Dialog title="Discard unsaved answers?" tone="warning" onClose={() => setLeaving(null)} actions={<>
    <Button onClick={() => setLeaving(null)}>Keep reviewing</Button>
    <Button variant="danger" onClick={() => leave(leaving, true)}>Discard changes</Button>
  </>}>
    {plural(edited.size, 'edited answer')} will be lost. Saved answers will stay in the workflow.
  </Dialog>;
  return <Dialog wide next={creation.dialog || confirmLeave} title={`Review ${plural(questions.length, 'open question')}`} onClose={() => {
    if (filter && document.activeElement?.classList.contains('qr-filter')) setFilter('');
    else leave('close');
  }}
    actions={<>
      {saved > 0 && <span role="status" class="qr-saved">{plural(saved, 'answer')} saved</span>}
      {checking && <Button onClick={() => void api.cancelQuestionCheck(checking).catch(() => fail('Could not stop the check. Please try again.'))}>Stop check</Button>}
      {view === 'questions' && approved && questions.length > 0 && <>
        <Button disabled={busy} onClick={() => change('reply')}>Paste agent reply</Button>
        <Button disabled={busy} onClick={() => change('export')}>Ask project agent…</Button>
      </>}
      {view !== 'questions' && <Button disabled={busy} onClick={() => change('questions')}>Back to questions</Button>}
      <Button disabled={busy} onClick={() => leave('close')}>Done</Button>
    </>}>
    <div class="qr-body">
      {error && <p ref={alert} role="alert" class="review-error">{error}</p>}
      {message && <p role="status" class="qr-info">{message}</p>}
      {!rows.length ? <p>All questions answered. Review your workflow steps separately.</p>
      : view === 'export' && approved ? <QuestionShare key={wf.version} detail={detail} rows={rows} busy={busy} run={run}/>
      : view === 'reply' && approved ? <>
        <p>Paste the JSON reply for version {wf.version}. Check each citation before saving. Suggestions stay in this dialog until you save an answer.</p>
        <Field htmlFor="qr-reply" label="Agent reply"><TextArea disabled={busy} id="qr-reply" rows={7} value={reply} onInput={setReply}/></Field>
        <div><Button variant="primary" busy={busy} disabled={!reply.trim()} onClick={importReply}>Review suggestions</Button></div>
      </> : <>
        {mapped ? <div class="qr-project"><IconFolder size={16}/><strong title={mapped.project.title}>{mapped.project.title}</strong>
          <span>{plural(kb.facts.length, 'current approved fact')}</span>
          {!!mapped.agentFolders.length && <span>{plural(mapped.agentFolders.length, 'linked folder')}</span>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => leave('folders')}>Project folders</Button></div>
        : slug && unavailable ? <div class="qr-actions"><span role="status">Project unavailable. You can still review these questions.</span>
          <Button size="sm" disabled={busy} onClick={() => retry(n => n + 1)}>Retry project</Button></div>
        : slug && !project ? <p>Checking project knowledge…</p>
        : recording && !slug ? <div class="qr-link">
          <div class="qr-project"><label for="qr-project"><strong>Project</strong></label><ProjectPicker onNew={creation.start} id="qr-project" value={chosen} onChange={choose} disabled={busy}/>
            <Button size="sm" disabled={!chosen} busy={busy} onClick={link}>Link recording</Button></div>
          <p class="small">Link this recording to check answers against approved project knowledge. Approved skills can sync to the project’s folders.</p>
        </div> : <p class="small">For project matching, file all source recordings under the same project.</p>}
        <div class="qr-grid">
          <nav ref={questionList} aria-label="Open questions">
            <div class="qr-notes">
              <input ref={notesInput} type="file" hidden accept=".md,.txt,.markdown" onChange={e => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) loadNotes(file);
              }}/>
              {notes ? <><small title={notes.name}>{notes.name} · local</small><Button size="sm" variant="ghost" disabled={busy} onClick={() => { setNotes(null); note(''); }}>Remove file</Button></>
                : <Button size="sm" disabled={busy} onClick={() => notesInput.current?.click()} title="Search one Markdown or text file locally across these questions">Use project notes…</Button>}
            </div>
            {(rows.length > 8 || filter) && <input class="input qr-filter" type="search" placeholder="Find a question" aria-label="Find a question"
              disabled={busy} value={filter} onInput={e => setFilter(e.currentTarget.value)}/>}
            <div class="qr-scroll">{list('Needs review', needs)}{list('Project matches', matches)}</div>
          </nav>
          {!active ? <div class="qr-detail"><p role="status">No matching questions.</p>
            <div><Button size="sm" onClick={() => setFilter('')}>Clear search</Button></div></div> :
          <div class="qr-detail" onFocusIn={() => select(active.q.key)} key={active.q.key + ':' + wf.version}>
            <QuestionItem detail={detail} item={active} key={notes?.name ?? ""} passages={passages} busy={busy} run={run}
              setChecking={setChecking}
              draft={answers.get(draftKey(active.q))} write={v => {
                select(active.q.key);
                setAnswers(previous => new Map(previous).set(draftKey(active.q), v));
              }}
              suggestion={suggestions.find(s => s.key === active.q.key)}
              projectName={approved && mapped && !mapped.project.facts.some(f => f.status !== 'rejected' && f.question === active.q.text) ? mapped.project.title : null}
              save={(text, propose) => save([active], text, propose)}/>
            {active.match && matches.filter(r => r.q.key.startsWith('recorded:')).length > 1 &&
              <MatchedAnswers edited={edited} items={matches.filter(r => r.q.key.startsWith('recorded:'))} busy={busy} save={save}/>}
          </div>}
        </div>
        <p class="small muted">{approved ? 'Saved answers update the approved skill and may sync to linked folders.' :
          'Draft answers stay here. Approve the workflow to take remaining questions to Claude Code, Codex or another agent.'}</p>
      </>}
    </div>
  </Dialog>;
}

function QuestionItem({ setChecking, detail, item, passages, projectName, suggestion, busy, run, draft, write, save }: {
  detail: WorkflowDetail; item: Item; passages: string[]; suggestion?: AgentSuggestion; busy: boolean; run: Run;
  setChecking: (token: string | null) => void; draft?: string; write: (v: string) => void; projectName: string | null; save: (text: string, propose: boolean) => void;
}) {
  const { api } = useApp();
  const { q, match } = item;
  const wf = detail.workflow;
  const [inFlight, setInFlight] = useState(false);
  const [preview, setPreview] = useState<CheckPreview | null>(null);
  const [result, setResult] = useState<CheckReply | null>(null);
  const [propose, proposeToProject] = useState(false);
  const evidence = useRef<HTMLElement>(null);
  const proposal = useRef<HTMLDivElement>(null);
  const showAnswer = (v: string) => {
    write(v);
    document.getElementById('qr-answer')?.focus();
  };
  useEffect(() => {
    if (result) proposal.current?.scrollIntoView({ block: 'nearest' });
    else if (preview) evidence.current?.scrollIntoView({ block: 'start' });
  }, [preview, result]);
  const [excerpt, setExcerpt] = useState('');
  const request = { slug: wf.slug, version: wf.version, key: q.key, excerpt };
  const frames = citedFrames(wf, q).filter(key => detail.frames[key]);
  const answer = draft ?? match?.text ?? '';
  return <>
    <h3>{q.text}</h3>
    {wf.nodes.filter(n => q.nodes.includes(n.id)).map(n => {
      const title = [n.app, plainTitle(n.title)].filter(Boolean).join(' · ');
      return <p class="muted small qr-label" title={title} key={n.id}>{title}</p>;
    })}
    {q.why && <p>{q.why}</p>}
    {q.recommendation && <div class="qr-assumption"><strong>Assumption to check</strong><p>{q.recommendation}</p></div>}
    {match && <div class="qr-info"><strong>Exact Q&amp;A match <code>{match.id}</code></strong><p>{match.text}</p><small>Check that the same conditions apply here.</small></div>}
    {suggestion && <div class="qr-info"><strong>Check the source of this suggestion</strong>
      <p>{suggestion.answer ?? 'Still open'}</p><small>{suggestion.source}</small>
      {suggestion.next && <p><strong>Next check</strong> {suggestion.next}</p>}
      {suggestion.answer && <Button size="sm" disabled={busy} onClick={() => showAnswer(suggestion.answer!)}>Use suggestion</Button>}</div>}
    {passages.length > 0 && <details class="qr-notes-results"><summary>{plural(passages.length, 'matching passage')} in project notes</summary>
      {passages.map((passage, i) => <div key={i}><p>{passage}</p>
        <Button size="sm" disabled={busy} onClick={() => { setExcerpt(passage); setPreview(null); setResult(null); }}>
          {excerpt === passage ? 'Excerpt selected' : 'Use in evidence preview'}</Button></div>)}
    </details>}
    {frames.length > 0 && <details><summary>{plural(frames.length, 'cited screenshot')}</summary>
      {frames.map((ref, i) => <img key={ref} loading="lazy" src={detail.frames[ref]} alt={'Step reference ' + (i + 1)}/>)}</details>}
    <Field htmlFor="qr-answer" label="Your answer">
      <TextArea disabled={busy} id="qr-answer" rows={2} value={answer} onInput={write} placeholder="Leave unanswered if you’re unsure."/>
    </Field>
    {projectName && <Checkbox disabled={busy} checked={propose} onChange={proposeToProject}>
      <span class="qr-destination" title={projectName}>Also propose as draft knowledge in {projectName}</span>
    </Checkbox>}
    <div class="qr-actions"><Button variant="primary" disabled={busy || !answer.trim()} onClick={() => save(answer.trim(), !!projectName && propose)}>Save answer</Button>
      <Button disabled={busy || excerpt.length > 2000} onClick={() => run(async () => { setResult(null); setPreview(await api.previewQuestion(request)); })}>Review evidence</Button></div>
    <details><summary>{excerpt ? 'Edit or clear selected excerpt' : 'Add a project excerpt'}</summary>
      <p class="small">Paste up to 2,000 characters from a runbook or project notes. The excerpt stays in this view unless you send it for a check.</p>
      <TextArea label="Project excerpt" disabled={busy} value={excerpt} onInput={v => {
        if (busy) return;
        setExcerpt(v); setPreview(null); setResult(null);
      }}/>
      {excerpt.length > 2000 && <p role="alert" class="review-error">Shorten your excerpt by {plural(excerpt.length - 2000, 'character')} to review it.</p>}</details>
    {preview && <section ref={evidence} class="qr-preview">
      <h4>One-question check</h4>
      <p class="small">Review the text and destination before sending. This check excludes screenshots.</p>
      <p>{preview.input.question}</p>
      {preview.input.steps.map((s,i) => <p class="small" key={i}>{s}</p>)}
      {preview.input.sources.map((s,i) => <div key={i}><strong>{s.label}</strong><p>{s.text}</p></div>)}
      {!preview.input.sources.length && <p>No cited text. Add a project excerpt or check manually.</p>}
      <p><strong>{preview.route.allowed ? preview.route.local ? 'On this computer' : 'Leaves this computer' : 'Unavailable'}</strong> · {preview.route.label}</p>
      {preview.route.allowed && !!preview.input.sources.length && !result && <div class="qr-actions">
        <Button busy={inFlight} disabled={busy} onClick={() => run(async () => {
          setInFlight(true); setChecking(preview.route.token);
          try { setResult(await api.recheckQuestion(request, preview.route.token)); }
          finally { setInFlight(false); setChecking(null); }
        })}>{inFlight ? 'Checking evidence…' : 'Check this question'}</Button>
      </div>}
      {result && <div ref={proposal} class="qr-info" role="status"><strong>{result.source ? 'Suggested quote · ' + result.source : 'Still open'}</strong>
        <p>{result.answer || result.missing}</p>{result.answer && <Button size="sm" onClick={() => showAnswer(result.answer!)}>Use quote</Button>}</div>}
    </section>}
  </>;
}

function MatchedAnswers({ items, busy, save, edited }: { edited: Set<string>; items: Item[]; busy: boolean; save: (items: Item[]) => void }) {
  const [selected, set] = useState<string[]>([]);
  const checked = items.filter(r => selected.includes(r.q.key) && !edited.has(r.q.key));
  return <details><summary>Review {items.length} recorded matches together</summary>
    {items.map(({ q, match }) => <Checkbox key={q.key} checked={checked.some(r => r.q.key === q.key)} disabled={busy || edited.has(q.key)}
      onChange={v => set(previous => v ? [...previous, q.key] : previous.filter(key => key !== q.key))}>
      <strong>{q.text}</strong><br/>{edited.has(q.key) ? 'Edited here. Save this answer individually.' : match?.text + ' · ' + match?.id}</Checkbox>)}
    <Button disabled={!checked.length || busy} onClick={() => save(checked)}>Save {plural(checked.length, 'answer')}</Button>
  </details>;
}

function QuestionShare({ detail, rows, busy, run }: { detail: WorkflowDetail; rows: Item[]; busy: boolean; run: Run }) {
  const { api } = useApp();
  const { workflow: wf } = detail;
  const [selected, set] = useState<string[]>([]);
  const [images, pick] = useState<string[]>([]);
  const [folder, setFolder] = useState('');
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (folder) confirmation.current?.scrollIntoView({ block: 'nearest' });
  }, [folder]);
  const candidates = useMemo(() => rows.map(({ q, match }) => ({
    q, match, refs: citedFrames(wf, q).filter(ref => detail.frames[ref]),
  })), [rows, wf, detail.frames]);
  const keys = rows.filter(r => selected.includes(r.q.key)).map(r => r.q.key);
  const references = (list: string[]) => new Set(candidates.flatMap(({ q, refs }) => list.includes(q.key) ? refs : []));
  const cited = [...references(keys)];
  const frames = cited.filter(f => images.includes(f));
  const select = (list: string[]) => {
    const allowed = references(list);
    set(list);
    pick(previous => previous.filter(f => allowed.has(f)));
    setFolder('');
  };
  return <div class="qr-share">
    <strong>Ask in your project’s agent thread</strong>
    <p>Choose up to {questionLimits.questions} questions. Lrny saves a new folder with QUESTIONS.md, the related step titles and any assumptions. Your agent can check authorized sources and ask you about gaps.</p>
    <div class="qr-actions"><Button size="sm" disabled={busy} onClick={() => select(rows.filter(r => !r.match).slice(0, questionLimits.questions).map(r => r.q.key))}>Select unmatched</Button>
      <Button size="sm" disabled={busy} onClick={() => select([])}>Clear</Button>
      <span role="status">{keys.length} of {rows.length} selected{keys.length === questionLimits.questions && ' · Limit reached'}</span></div>
    <div class="qr-selection">{rows.map(({ q }) => <Checkbox key={q.key} checked={keys.includes(q.key)}
      disabled={busy || (keys.length >= questionLimits.questions && !keys.includes(q.key))}
      onChange={v => select(v ? [...keys, q.key] : keys.filter(key => key !== q.key))}>{q.text}
      {q.recommendation && <small>Assumption · {q.recommendation}</small>}</Checkbox>)}</div>
    {cited.length > 0 && <details><summary>Include screenshots · {frames.length} selected</summary>
      <p>Inspect each image. Full screenshots can contain sensitive data. They leave your library unmasked. Select up to {questionLimits.frames}.</p>
      {cited.map((ref, i) => <div key={ref}><img loading="lazy" alt={'Reference ' + (i + 1)} src={detail.frames[ref]}/>
        <Checkbox checked={frames.includes(ref)} disabled={busy || (frames.length >= questionLimits.frames && !frames.includes(ref))} onChange={v => { setFolder(''); pick(previous => v ? [...previous, ref] : previous.filter(f => f !== ref)); }}>Include reference {i + 1}</Checkbox></div>)}
    </details>}
    <p class="small muted">Choose a private folder. Files may sync or be indexed by your tools. No transcript file is included.</p>
    <div><Button variant="primary" busy={busy} disabled={!keys.length}
      onClick={() => run(async () => {
        setFolder('');
        setFolder(await api.exportQuestions({ slug: wf.slug, version: wf.version, keys, frames }) ?? '');
      })}>
      Save {plural(keys.length, 'question')} · {plural(frames.length, 'image')}…</Button></div>
    {folder && <div ref={confirmation} class="qr-info" role="status"><strong>{folder}</strong>
      <p>Ask your agent to read QUESTIONS.md in this folder. Return here and choose “Paste agent reply” before editing the workflow.</p></div>}
  </div>;
}
