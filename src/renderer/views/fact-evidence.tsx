// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Read the cited recording only when a person opens its source or enters guided review.
import { useEffect, useState } from 'preact/hooks';
import type { FactSource } from '../../core/schemas.ts';
import { sameStep, type GuideStep } from '../../core/project-learning.ts';
import type { RecordingSummary } from '../../shared/api.ts';
import { LinkButton } from '../components/ui.tsx';
import { duration, plainTitle, when } from '../format.ts';
import { useApp } from '../state.tsx';

export function RecordingLink({ id, title, project, label }: { id: string; title: string; project: string; label?: string }) {
  const { api, library, navigate, notify } = useApp();
  if (!id || !library?.recordings.some(r => r.id === id && r.project === project)) return <span>{title}</span>;
  const open = async () => {
    const detail = await api.getRecording(id).catch(() => null);
    if (detail?.session.id === id && detail.session.project === project) navigate({ view: 'recording', id });
    else notify({ kind: 'info', message: 'The original recording is unavailable in this project.' });
  };
  return <LinkButton onClick={() => void open()} title={'Open recording · ' + title}>{label ?? title}</LinkButton>;
}

export function StepCitation({ source, guide }: { source: FactSource; guide: GuideStep[] }) {
  const { navigate } = useApp();
  const ref = source.learning?.step;
  if (!ref) return null;
  const step = guide.find(s => sameStep(s.ref, ref));
  if (!step) return <p class="small muted">Earlier step · {ref.workflow} v{ref.version} · {ref.node}. Check the current workflow before reuse.</p>;
  return <p class="small">
    <LinkButton onClick={() => navigate({ view: 'workflow', slug: ref.workflow, tab: 'steps', nodeId: ref.node })}>
      {step.workflowTitle} · Step {step.number} · {plainTitle(step.title)}
    </LinkButton>
    {step.branch && <span class="muted"> · {plainTitle(step.branch)}</span>}
  </p>;
}

export function FactEvidence({ sources, project, recordings, guide, inspect = false }: { guide: GuideStep[]; sources: FactSource[]; project: string; recordings?: RecordingSummary[]; inspect?: boolean }) {
  const { library } = useApp();
  const [selected, setSelected] = useState(Math.max(0, sources.length - 1));
  const index = Math.min(selected, sources.length - 1);
  const source = sources[index];
  const recording = (library?.recordings ?? recordings ?? []).find(r => r.id === source?.recordingId && r.project === project);
  return <aside class={inspect ? 'review-evidence kb-evidence-detail' : 'review-evidence'} aria-label="Source evidence">
    {!inspect && <h3>Source evidence</h3>}
    {source ? <>
      {sources.length > 1 && <select aria-label="Evidence source" class="input select" value={index} onChange={e => setSelected(Number(e.currentTarget.value))}>
        {sources.map((s, i) => <option value={i} key={i}>{s.recordingTitle}{s.t !== null ? ' · ' + duration(s.t) : ''}</option>)}
      </select>}
      <SourceDetail guide={guide} key={JSON.stringify([project, recording?.id, source.recordingId, source.t])} source={source} project={project} recording={recording} inspect={inspect} multiple={sources.length > 1} />
    </> : <p class="muted small">No source was attached to this fact.</p>}
  </aside>;
}

function SourceDetail({ source, project, recording, guide, inspect, multiple }: { guide: GuideStep[]; source: FactSource; project: string; recording?: RecordingSummary; inspect: boolean; multiple: boolean }) {
  const { api } = useApp();
  const [media, setMedia] = useState<{ url: string | null } | null>();
  const id = recording?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    void api.getRecording(id).then(detail => {
      if (active) setMedia(detail.session.id === id && detail.session.project === project ? { url: detail.videoUrl } : null);
    }, () => { if (active) setMedia(null); });
    return () => { active = false; };
  }, [id, api, project]);
  const unavailable = !recording || media === null;
  return <>
    <div class="review-citation">
      <strong>{source.speaker || (source.learning ? source.learning.kind === 'run' ? 'Reported success' : 'Document' : source.recordingId ? 'Speaker unknown' : 'Entered in this project')}</strong>
      <span>{media ? <RecordingLink id={source.recordingId} project={project} title={source.recordingTitle} label={inspect && multiple ? 'Open recording' : undefined} /> : source.recordingTitle}</span>
      <span>{[source.t !== null && (!inspect || !multiple) ? duration(source.t) : null, when(source.recordedAt)].filter(Boolean).join(' · ')}</span>
    </div>
    <StepCitation source={source} guide={guide}/>
    {source.learning?.observation && <p>Reported check · {source.learning.observation}</p>}
    {source.quote && <blockquote>“{source.quote}”</blockquote>}
    {source.recordingId && (media && recording ? <SourceMedia recording={recording} url={media.url} time={source.t} inspect={inspect} /> :
      inspect && <p class="muted small" role="status">{unavailable ? 'The original recording is unavailable in this project.' : 'Loading the recording…'}</p>)}
  </>;
}

function SourceMedia({ recording, url, time, inspect }: { recording: RecordingSummary; url: string | null; time: number | null; inspect: boolean }) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const timed = time !== null && Number.isFinite(time) && time >= 0;
  const invalidTime = time !== null && !timed;
  const playable = !!url && !failed && !invalidTime && (inspect || timed);
  return <>
    {playable && <figure hidden={!ready}><video muted={!inspect} playsInline controls={inspect} tabIndex={inspect ? 0 : undefined} preload="auto"
      src={url} aria-label={timed ? (inspect ? 'Recording at ' : 'Frame at ') + duration(time) : 'Original recording'}
      onLoadedMetadata={e => {
        const video = e.currentTarget;
        if (timed && Number.isFinite(video.duration) && time >= video.duration) { setFailed(true); return; }
        if (timed && time > 0) video.currentTime = time;
      }}
      onLoadedData={e => { if ((!timed || time === 0) && e.currentTarget.currentTime === 0) setReady(true); }}
      onSeeked={e => {
        if (ready || !timed) return;
        if (Math.abs(e.currentTarget.currentTime - time) < .25) setReady(true);
        else setFailed(true);
      }}
      onError={() => setFailed(true)} />
      {!inspect && <figcaption>Frame at {duration(time)}</figcaption>}
      {inspect && !timed && <figcaption>No timestamp saved</figcaption>}
    </figure>}
    {inspect && (!ready || !playable) && <p class="muted small" role="status">{failed || invalidTime ? 'The cited moment could not be opened.' : !url ? 'Playback is unavailable for this recording.' : 'Loading the recording…'}</p>}
    {!inspect && (!ready || !playable) && recording.thumbnail && <figure><img src={recording.thumbnail} alt={'Recording cover for ' + recording.title} /><figcaption>Recording cover</figcaption></figure>}
  </>;
}
