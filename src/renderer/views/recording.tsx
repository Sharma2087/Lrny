// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Recording: live progress per pipeline stage, cancel/resume, the run summary, warnings and errors with fixes, and
// links to the workflows the run produced.
import { ReturnLink } from '../components/return-link.tsx';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { sameRecordingDetails, type RecordingDetails } from '../../core/recording-details.ts';
import { IDLE_MINUTES } from '../../shared/capture-idle.ts';
import { STAGES } from '../../core/constants.ts';
import type { ProcessingState, RecordingDetail, StageProgress } from '../../shared/api.ts';
import { Dialog } from '../components/dialog.tsx';
import { IconArrowRight, IconCheck, IconFolder, IconRefresh, IconStop, IconTrash, IconX } from '../components/icons.tsx';
import { Badge, Button, Field, TextInput, TextArea, LinkButton, Loading, Notice, ProgressBar, Spinner, StatusBadge, cx } from '../components/ui.tsx';
import { duration, elapsed, plural, sourceLabel, tokens, when } from '../format.ts';
import { explainError, useApp, type Problem } from '../state.tsx';
import { RecordingStatus } from './library.tsx';
import { ProjectPicker, useProjectCreation } from './project-pick.tsx';
import { MeetingIntake } from './meetings.tsx';
import { TranscriptSpeakers } from './transcript-speakers.tsx';
import { MeetingNotesCard } from './recording-notes.tsx';
import { DestinationLine } from './destination-line.tsx';
import { SentPanel } from './recording-sent.tsx';
import { STAGE_HINT, STAGE_LABEL, stageWork, overallProgress, jobProgress, runFigures, resumeHint } from './stages.ts';

export function RecordingView({ id, noteId }: { id: string; noteId?: string }) {
  const { api, navigate, library, processing, attempt, labels, notify } = useApp();
  const [detail, setDetail] = useState<RecordingDetail | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<'cancel' | 'process' | 'delete' | null>(null);
  const [editing, setEditing] = useState<RecordingDetails | null>(null);
  const [speechReady, setSpeechReady] = useState<boolean | null>(null);
  const [meetingReview, setMeetingReview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const heading = useRef<HTMLElement>(null);

  const readPage = useCallback((group: string | null, offset: number) => api.getRecordingPassages(id, group, offset), [api, id]);
  const request = useRef(0);
  const load = async () => {
    const current = ++request.current;
    try {
      const recording = await api.getRecording(id);
      if (request.current !== current) return;
      setDetail(recording);
      setProblem(null);
    } catch (err) {
      if (request.current !== current) return;
      setProblem(explainError(err, 'Go back to the Library and open the recording again.'));
    }
  };

  useEffect(() => {
    void load();
    const off = api.on('library-changed', () => void load());
    return off;
  }, [id]);

  // Live progress wins over the snapshot taken when the view opened.
  const live = processing[id];
  const proc: ProcessingState | null = live ?? detail?.processing ?? null;
  useEffect(() => {
    if (live && !live.running) void load();
  }, [live?.running]);

  if (!detail) {
    return (
      <div class="page">
        <ReturnLink />
        {problem ? <Notice tone="danger" title={problem.message} fix={problem.fix} actions={<Button onClick={() => void load()}>Try again</Button>} /> : <Loading />}
      </div>
    );
  }

  const s = detail.session;
  const running = !!proc?.running;
  const offlineRun = !running && s.status === 'processing';
  const status = running ? 'processing' : s.status;
  const canProcess = !running && s.status !== 'recording';
  const summary = proc?.summary ?? s.lastRun;
  const blocked = summary?.resume?.blocked;
  const { usage, calls, attempts, added } = runFigures(proc, summary);
  const requested = s.audioLayout !== 'none' && (!s.capture || s.capture.systemAudio || s.capture.microphone);
  const audioCheck = detail.legacyAudio ?? s.audioCheck;
  const recheck = requested && !s.transcript && !s.media.hasAudio && !s.audioCheck && audioCheck !== 'missing';
  const interrupted = s.warnings.some(w => w.includes('interrupted'));
  const speechNeeded = requested && !s.transcript && audioCheck !== 'missing';
  const audioNote = audioCheck === 'missing' ? 'No readable audio track. Use the video for visual steps or import the original with captions.' :
    audioCheck === 'quiet' ? 'The opening audio was quiet. Later speech may still be transcribed.' :
    audioCheck === 'unverified' && !s.media.hasAudio ? 'Audio could not be verified. Try processing the original again.' :
    recheck && audioCheck === 'signal' ? 'Sound found in the saved video. Process again to replace the old empty transcript.' :
    recheck ? 'Process again to check the saved audio and refresh the transcript.' : null;
  const processLabel = recheck ? 'Retry transcription' :
    s.status === 'failed' || s.status === 'cancelled' || s.status === 'interrupted' || offlineRun ? 'Resume' :
    s.status === 'processed' ? 'Process again' : 'Process';
  const produced = (proc?.workflows.length ? proc.workflows : s.workflows).filter((slug, i, arr) => arr.indexOf(slug) === i);
  const wfSummaries = library?.workflows ?? [];
  const error = proc?.error ?? (s.lastRun?.error ? { message: s.lastRun.error, fix: s.lastRun.fix } : null);
  const hardTimeout = error?.message === 'Codex did not answer within 1200 s.';
  const warnings = [...(proc?.warnings ?? []), ...s.warnings.filter(w => !(s.status === 'recorded' && w.includes('interrupted')) && !proc?.warnings.some(row => row.message === w)).map(message => ({message,fix:null}))];
  const process = async (mode?: 'rebuild') => {
    setBusy('process');
    const started = await attempt(() => api.processRecording(id, mode).then(() => true), 'Check Settings → Engines, then press Resume.');
    if (started) heading.current?.scrollIntoView({ block: 'start' });
    setBusy(null);
  };
  const cancel = async () => {
    setBusy('cancel');
    const ok = await attempt(() => api.cancelProcessing(id).then(() => true), 'Wait a moment and choose Cancel processing again. Quitting Lrny also stops processing.');
    setBusy(null);
    if (ok) notify({ kind: 'info', message: 'Processing cancelled. Resume reuses matching work.' });
  };
  const facts = detail.projectFacts;
  const pending = facts?.filter(f => f.status !== 'approved').length ?? 0;
  const projectTitle = (slug: string | null) => (slug ? (library?.projects.find((p) => p.slug === slug)?.title ?? slug) : null);
  const saveDetails = async (fields: RecordingDetails) => {
    if (!editing) return;
    const original = editing;
    const saved = await attempt(() => api.updateRecordingDetails(id, fields, original), 'Close the editor, reopen it and try again.');
    if (!saved) return;
    ++request.current;
    setEditing(null);
    setDetail(saved);
    const reassigned = fields.project !== original.project;
    const targetProject = fields.project;
    const undo = async () => {
      const restored = await attempt(() => api.updateRecordingDetails(id, original, fields), 'Reopen the recording to check its current details.');
      if (restored) {
        ++request.current;
        setDetail(restored);
        notify({ kind: 'info', message: 'Recording details restored.' });
      }
    };
    const projectAction = targetProject ? { label: 'Open project', run: () => navigate({ view: 'project', slug: targetProject, tab: 'knowledge' }) } : undefined;
    notify({
      kind: 'success',
      message: reassigned && targetProject && s.status === 'processed' ? 'Details saved. Processing this recording for the selected project.' : 'Recording details saved.',
      action: reassigned && s.status === 'processed' ? projectAction : { label: 'Undo', run: undo },
    });
  };
  const remove = async () => {
    setBusy('delete');
    const ok = await attempt(() => api.deleteRecording(id).then(() => true), `Close any app using the recording folder, then try again — or delete it in ${labels.fileManager}.`);
    setBusy(null);
    setConfirmDelete(false);
    if (ok) {
      notify({ kind: 'success', message: `Deleted “${s.title}”. Its workflows stay in the library.` });
      navigate({ view: 'library' }, { replace: true });
    }
  };

  const job = proc && running ? jobProgress(proc) : null;
  const processed = s.status === 'processed' && !running;
  const showProcessFirst = !processed || recheck || !!error;
  const processAction = canProcess && (
    <div class="recording-process">
      <DestinationLine class="recording-destination" audio={speechNeeded} onReady={setSpeechReady} />
      <Button variant={showProcessFirst && !blocked ? 'primary' : 'secondary'} icon={<IconRefresh size={15} />}
        disabled={speechNeeded && speechReady === null} busy={busy === 'process'} onClick={() => void process()}>
        {processLabel}
      </Button>
    </div>
  );
  const processingStages = proc && (
    <details class="about">
      <summary>Processing stages</summary>
      <ol class="stages">
        {STAGES.map((name) => {
          const st = proc.stages.find((x) => x.stage === name) ?? { stage: name, status: 'pending', done: 0, total: 0, message: null, seconds: null };
          return <StageRow key={name} st={st as StageProgress} />;
        })}
      </ol>
    </details>
  );

  return (
    <div class="page recording-page">
      <header class="recording-head" ref={heading}>
        <div class="recording-nav">
          <ReturnLink />
          <span class="spacer" />
          <Button variant="ghost" size="sm" class="recording-edit" disabled={running || offlineRun || s.status === 'recording'}
            title={offlineRun ? 'Edit details once this recording finishes processing' : running ? 'Available after processing finishes' : 'Edit the title, context and project'}
            onClick={() => setEditing({ title: s.title, notes: s.notes, project: s.project })}>Edit details</Button>
          <Button variant="ghost" size="sm" icon={<IconFolder size={15} />} title={labels.reveal} onClick={() => void attempt(() => api.revealPath(detail.dir), `Open ${labels.fileManager} and go to ${detail.dir}.`)}>
            {labels.reveal}
          </Button>
        </div>
        <div class="title-row">
          <h1>{s.title}</h1>
          {!running && <RecordingStatus status={status} p={proc} />}
          {processed && detail.speakers.total > 0 && <Button variant={showProcessFirst ? 'secondary' : 'primary'}
            onClick={() => setMeetingReview(true)}>Review meeting</Button>}
        </div>
        <p class="recording-meta">
          <span>{when(s.createdAt)}</span><span>{sourceLabel(s, true)}</span>
          {!!s.media.durationSec && <span>{duration(s.media.durationSec)}</span>}
          {s.project ? <LinkButton title="Open project knowledge" onClick={() => s.project && navigate({ view: 'project', slug: s.project, tab: 'knowledge' })}>
            {projectTitle(s.project)}
          </LinkButton> : canProcess && !offlineRun && <LinkButton onClick={() => setEditing({title:s.title, notes:s.notes, project:null})}>Choose project</LinkButton>}
        </p>
        {s.notes && <p class="notes">{s.notes}</p>}
        {offlineRun && <p class="muted small">You can edit details after processing finishes. If the run was interrupted, choose Resume.</p>}
      </header>

      {job && proc && <section class="recording-live">
        <div class="section-head">
          <h2 aria-live="polite"><Spinner /> {job.label}</h2>
          <Button icon={<IconStop size={13} />} busy={busy === 'cancel'} onClick={() => void cancel()}>Cancel processing</Button>
        </div>
        {proc.queued ? <p>Your recording is saved. Processing starts after active capture and earlier jobs finish.</p> :
          <>
            <ProgressBar value={overallProgress(proc)} label="Overall progress" />
            <div class="recording-progress">
              {job.work && <span>{job.work}</span>}
              {job.active?.startedAt && <RunClock startedAt={job.active.startedAt} />}
              <span class="spacer" />
              <span title="Estimated from completed and skipped stages plus current progress.">{job.summary}</span>
            </div>
            {job.active?.message && <p>{job.active.message}</p>}
            <p class="muted small">Processing continues in the background.</p>
          </>}
        {processingStages}
      </section>}

      {canProcess && s.status === 'recorded' && <p>Process this recording to create draft workflows. You review each one before agents can use it.</p>}
      {showProcessFirst && processAction}
      {error && !running ? (
        <Notice
          tone={blocked ? 'warning' : 'danger'}
          title={hardTimeout ? 'Codex timed out after 20 minutes.' : error.message}
          fix={hardTimeout ? 'Choose Resume to continue. If it times out again, check the connection and model in Settings → Engines.' : error.fix}
          actions={
            <>
              {blocked && <Button variant="primary" size="sm" disabled={busy !== null || (speechNeeded && speechReady === null)}
                onClick={() => void process('rebuild')}>Reprocess changes</Button>}
              {blocked === 'keyframes' ? <Button size="sm" onClick={() => navigate({view:'settings',section:'advanced'})}>Check frame limit</Button> :
                (!blocked || ['segment','perceive','notes','verify'].includes(blocked)) && /sign in|engine|settings/i.test(`${error.message} ${error.fix ?? ''}`) ? (
                <Button size="sm" onClick={() => navigate({ view: 'settings', section: 'engines' })}>
                  Open Engines
                </Button>
              ) : null}
            </>
          }
        >
          {resumeHint(summary)}
        </Notice>
      ) : null}

      {s.status !== 'recording' && (!running || s.idleEnding) && <EndingCheck key={id} detail={detail} />}
      {!running && audioNote && <Notice tone="warning" title={audioNote} />}
      {!running && interrupted && s.status === 'recorded' && <Notice tone="warning" title="Recording recovered">
        The video is available. Check its ending before processing. The final seconds may be missing.
      </Notice>}
      {!running && (error || s.status === 'failed' || offlineRun || recheck || audioCheck === 'missing' || s.status === 'interrupted' || interrupted) &&
        <p class="small muted"><LinkButton onClick={() => navigate({view:'settings',section:'diagnostics'})}>Review diagnostics</LinkButton></p>}
      {warnings.length ? (
        <section class="section">
          <div class="section-head">
            <h2>{plural(warnings.length, 'warning')}</h2>
          </div>
          <div class="stack">
            {warnings.map((w, i) => (
              <Notice key={i} tone="warning" title={w.message} fix={w.fix ?? 'Review the saved video before relying on its steps.'} />
            ))}
          </div>
        </section>
      ) : null}

      {produced.length > 0 && <section class="recording-workflows">
        <h2>Workflows</h2>
        <ul class="produced">
          {produced.map((slug) => {
            const w = wfSummaries.find((x) => x.slug === slug);
            return (
              <li key={slug}>
                <button type="button" class="produced-item" onClick={() => navigate({ view: 'workflow', slug, tab: 'steps' })}>
                  <span class="produced-main">
                    <span class="produced-title">{w?.title ?? slug}</span>
                    {w?.lowConfidence ? <span class="produced-meta">{plural(w.lowConfidence, 'step')} to check</span> : null}
                  </span>
                  {w && <StatusBadge status={w.status} />}
                  <IconArrowRight size={16} class="muted" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>}

      {s.project && facts?.length ? <details class="about recording-facts">
        <summary>
          <span>Project facts</span>
          <span class="muted small">{pending ? pending + ' to review' : 'All approved'}</span>
        </summary>
        <div>{facts.map(f => <button type="button" key={f.id} onClick={() => s.project && navigate({ view: 'project', slug: s.project, tab: 'knowledge', factId: f.id })}>
          <span>{f.title}</span>
          <span class={f.status === 'approved' ? 'muted' : 'is-warn'}>{f.status === 'flagged' ? 'Flagged' : f.status === 'draft' ? 'Draft' : 'Approved'}</span>
          <IconArrowRight size={15} class="muted" />
        </button>)}</div>
      </details> : s.project && facts === null ? <p class="muted small">Project details unavailable. Check the project in your library.</p> : null}

      <TranscriptSpeakers summary={detail.speakers} readPage={readPage} />
      {detail.notes ? (
        <MeetingNotesCard notes={detail.notes} noteId={noteId} />
      ) : processed ? (
        <p class="muted small">No meeting notes yet. Process this recording again to look for decisions, action items and facts.</p>
      ) : null}

      <section class="recording-report">
        <h2>Recording details</h2>
        {!showProcessFirst && processAction}
        <SentPanel sent={detail.sent} dir={detail.dir} />
        {!running && processingStages}
        {(usage || summary) && <details class="about">
          <summary><span>Run summary</span>{attempts > 1 && <span class="muted small">Attempt {attempts}</span>}</summary>
          <dl class="stats">
            <div>
              <dt>Model responses</dt>
              <dd>{calls}</dd>
            </div>
            <div>
              <dt>Tokens in</dt>
              <dd>{tokens(usage?.inputTokens ?? 0)}</dd>
            </div>
            <div>
              <dt>Tokens out</dt>
              <dd>{tokens(usage?.outputTokens ?? 0)}</dd>
            </div>
            <div>
              <dt>Processing time</dt>
              <dd>{running && !proc?.queued ? <RunClock startedAt={proc?.startedAt} previous={proc?.previous?.seconds} /> :
                elapsed(proc?.queued ? proc.previous?.seconds ?? 0 : summary?.seconds)}</dd>
            </div>
          </dl>
          {attempts > 1 && <p class="hint">Totals across attempts · {added} new {added === 1 ? 'response' : 'responses'} this attempt</p>}
        </details>}
        <details class="about">
          <summary><span>Capture details</span>{audioCheck === 'signal' && <span class="audio-verified small">Sound detected</span>}</summary>
          <dl class="facts">
            {s.participants.length > 0 && <div><dt>Listed participants</dt><dd>{s.participants.map(p => p.name).join(', ')}</dd></div>}
            <div>
              <dt>Clicks</dt>
              <dd>{s.source !== 'live' || s.capture?.clicks === false ? 'Not tracked' : detail.clicks}</dd>
            </div>
            <div>
              <dt>Markers</dt>
              <dd>{detail.markers}</dd>
            </div>
            <div>
              <dt>Audio</dt>
              <dd>{!requested ? 'Audio off' : s.source === 'link' ? 'Page audio' :
                s.audioLayout === 'mixed' ? 'One mixed track' : s.capture?.microphone === false ? 'Source audio' :
                s.capture?.systemAudio === false ? 'Microphone' : 'Microphone and source, separately'}</dd>
            </div>
            <div>
              <dt>Transcript</dt>
              <dd>{s.transcript ? 'Imported' : detail.speakers.total ? 'Transcribed' : !requested ? 'Audio off' : recheck && audioCheck === 'signal' ? 'Retry transcription' : recheck ? 'Audio not checked' :
                audioCheck === 'missing' ? 'No track found' : audioCheck === 'quiet' ? 'Quiet opening' :
                running ? 'Processing' : s.audioCheck === 'signal' ? 'Sound detected · no transcript yet' : 'None yet'}</dd>
            </div>
            {detail.speakers.lastEnd !== undefined && <div>
              <dt>Last transcript line ends</dt>
              <dd>{duration(detail.speakers.lastEnd)}</dd>
            </div>}
          </dl>
        </details>
        <Button variant="danger-quiet" size="sm" icon={<IconTrash size={15} />} disabled={running} title={running ? 'Cancel processing first' : 'Delete this recording'} onClick={() => setConfirmDelete(true)}>
          Delete recording
        </Button>
      </section>

      {meetingReview && <MeetingIntake recording={id} onClose={() => setMeetingReview(false)} />}
      {editing && <EditRecording original={editing} mergesNotes={s.status === 'processed'} onClose={() => setEditing(null)} onSave={saveDetails} />}
      {confirmDelete ? (
        <Dialog
          title={`Delete “${s.title}”?`}
          tone="danger"
          onClose={() => setConfirmDelete(false)}
          actions={
            <>
              <Button onClick={() => setConfirmDelete(false)} autoFocus>
                Keep it
              </Button>
              <Button variant="danger" busy={busy === 'delete'} onClick={() => void remove()}>
                Delete recording
              </Button>
            </>
          }
        >
          <p>The video, timeline and frames in this recording’s folder are deleted. Workflows made from it stay in the library.</p>
        </Dialog>
      ) : null}
    </div>
  );
}

function EditRecording({ original, mergesNotes, onClose, onSave }: {
  original: RecordingDetails;
  mergesNotes: boolean;
  onClose: () => void;
  onSave: (fields: RecordingDetails) => Promise<void>;
}) {
  const [title, setTitle] = useState(original.title);
  const [notes, setNotes] = useState(original.notes);
  const [project, setProject] = useState(original.project);
  const [saving, setSaving] = useState(false);
  const { library } = useApp();
  const projectName = library?.projects.find(p => p.slug === project)?.title ?? project;
  const fields = { title: title.trim(), notes: notes.trim(), project };
  const changed = !sameRecordingDetails(fields, original);
  const save = async () => {
    if (saving || !fields.title || !changed) return;
    setSaving(true);
    try { await onSave(fields); } finally { setSaving(false); }
  };
  const creation = useProjectCreation(setProject);
  return <Dialog next={creation.dialog} title="Edit recording details" onClose={() => { if (!saving) onClose(); }} actions={<>
    <Button onClick={onClose} disabled={saving}>Cancel</Button>
    <Button variant="primary" busy={saving} disabled={!fields.title || !changed} onClick={() => void save()}>Save changes</Button>
  </>}>
    <div class="form">
      <Field label="Title" htmlFor="edit-recording-title">
        <TextInput id="edit-recording-title" value={title} onInput={setTitle} autoFocus />
      </Field>
      <Field label="What is this about?" htmlFor="edit-recording-notes">
        <TextArea id="edit-recording-notes" value={notes} onInput={setNotes} />
      </Field>
      <Field label="Project" htmlFor="edit-recording-project">
        <ProjectPicker onNew={creation.start} id="edit-recording-project" value={project} onChange={setProject} disabled={saving} />
      </Field>
      {project && project !== original.project && mergesNotes && <div>
        <p class="hint">Saving will process this recording for {projectName}. New facts will appear there for review.</p>
        <DestinationLine />
      </div>}
    </div>
  </Dialog>;
}


/** An earlier transcript ending is a reason to check playback, never proof of silence. */
function EndingCheck({ detail }: { detail: RecordingDetail }) {
  const { api, labels, attempt } = useApp();
  const [open, setOpen] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [error, setError] = useState(false);
  const { session: s, speakers, videoUrl, seekableVideoUrl } = detail;
  const seconds = s.media.durationSec;
  const gap = seconds && speakers.lastEnd ? seconds - speakers.lastEnd : 0;
  const idle = s.idleEnding;
  if (!idle && gap < IDLE_MINUTES * 60) return null;
  const anchor = gap >= IDLE_MINUTES * 60 ? speakers.lastEnd! : (seconds ?? 0) - (idle?.seconds ?? 0);
  const start = Math.max(0, anchor - 5);
  const url = (!fallback && seekableVideoUrl) || videoUrl;
  const reveal = () => void attempt(() => api.revealPath(detail.dir), labels.reveal);
  return <>
    <Notice tone="info" title={idle?.autoStopped ? 'Recording stopped automatically' : idle ? 'Quiet ending detected' : 'Check the end of this recording'}
      actions={url ? <Button size="sm" onClick={() => { setFallback(false); setError(false); setOpen(true); }}>Check ending</Button> :
        <Button size="sm" onClick={reveal}>{labels.reveal}</Button>}>
      {idle && <>No sound or picture changes detected for the last {Math.floor(idle.seconds / 60)} minutes. </>}
      {gap >= IDLE_MINUTES * 60 && <>The last transcript line ends at {duration(speakers.lastEnd)}, with {duration(gap)} left in the recording. </>}
      {idle ? 'No footage was trimmed.' : 'Check playback for speech the transcript may have missed.'}
      {!url && ' Open the recording folder to check the original file.'}
    </Notice>
    {open && url && <Dialog title="Check ending" wide onClose={() => setOpen(false)} actions={<>
      <Button variant="ghost" onClick={reveal}>{labels.reveal}</Button>
      <Button onClick={() => setOpen(false)}>Done</Button>
    </>}>
      <p>Review from {duration(start)}. The full recording is unchanged.</p>
      {error ? <p role="status">This point couldn’t be opened. Use {labels.reveal} to check the original file.</p> :
        <video key={url} class="ending-video" controls playsInline preload="metadata" aria-label="Recording ending" src={url}
          onLoadedMetadata={e => { if (start > 0) e.currentTarget.currentTime = start; }}
          onError={() => { if (url !== videoUrl && videoUrl) setFallback(true); else setError(true); }} />}
    </Dialog>}
  </>;
}

function StageRow({ st }: { st: StageProgress }) {
  const icon =
    st.status === 'running' ? (
      <Spinner size={14} />
    ) : st.status === 'done' || st.status === 'cached' ? (
      <IconCheck size={14} />
    ) : st.status === 'failed' ? (
      <IconX size={14} />
    ) : st.status === 'skipped' ? (
      <span class="stage-dash" />
    ) : (
      <span class="stage-dot" />
    );
  return (
    <li class={cx('stage', `is-${st.status}`)}>
      <span class="stage-icon" aria-hidden="true">
        {icon}
      </span>
      <div class="stage-main">
        <div class="stage-line">
          <span class="stage-name" title={STAGE_HINT[st.stage]}>
            {STAGE_LABEL[st.stage]}
          </span>
          <span class="stage-meta">
            {st.status === 'cached' ? <Badge>cached</Badge> : null}
            {st.status === 'skipped' ? <span class="muted small">skipped</span> : null}
            {st.status === 'running' && st.stage === 'extract' && <span class="muted small"><RunClock startedAt={st.startedAt} /></span>}
            {st.status === 'running' && st.total > 0 ? (
              <span class="small">
                {stageWork(st)}
              </span>
            ) : null}
            {(st.status === 'done' || st.status === 'failed') && st.seconds !== null ? <span class="muted small">{elapsed(st.seconds)}</span> : null}
          </span>
        </div>
        {st.status === 'running' ? (
          <>
            {st.total > 1 ? <ProgressBar value={st.total ? st.done / st.total : 0} label={STAGE_LABEL[st.stage]} /> : <ProgressBar value={0} indeterminate label={STAGE_LABEL[st.stage]} />}
            {st.message ? <div class="stage-msg">{st.message}</div> : null}
          </>
        ) : st.status === 'failed' && st.message ? (
          <div class="stage-msg is-danger">{st.message}</div>
        ) : st.status === 'pending' && st.message ? (
          <div class="stage-msg">{st.message}</div>
        ) : null}
      </div>
    </li>
  );
}

/** Elapsed time of a running job, ticking locally. */
function RunClock({ startedAt, previous = 0 }: { startedAt?: number; previous?: number }) {
  const [start] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{elapsed(previous + Math.max(0, now - (startedAt ?? start)) / 1000)}</>;
}

