// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Import: a video from Teams, Zoom, Webex, Loom or any screen recorder, with an optional .vtt/.srt transcript.
// Importing copies it into the library and starts processing.
import { useEffect, useState } from 'preact/hooks';
import { videoFormats } from '../../shared/import-formats.ts';
import { onDropped, takeDropped } from '../dropped.ts';
import { IconArrowRight, IconFile, IconFilm, IconImport, IconX } from '../components/icons.tsx';
import { Button, Checkbox, cx } from '../components/ui.tsx';
import { basename, stripExtension } from '../format.ts';
import { useApp } from '../state.tsx';
import { AboutCard, CaptureReturn, useRememberedProject } from './record-about.tsx';
import { MeetingIntake } from './meetings.tsx';
import { useSetupField } from '../setup-draft.ts';
import { DestinationLine } from './destination-line.tsx';

export function ImportView() {
  const { api, navigate, attempt, notify } = useApp();
  const [meeting, setMeeting] = useState<{ file?: File } | null>(null);
  const [video, setVideo] = useSetupField('import', 'video', null);
  const [transcript, setTranscript] = useSetupField('import', 'transcript', null);
  const [title, setTitle] = useSetupField('import', 'title', '');
  const [titleTouched, setTitleTouched] = useSetupField('import', 'titleTouched', false);
  const [notes, setNotes] = useSetupField('import', 'notes', '');
  const [project, setProject] = useRememberedProject('import');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<'video' | 'transcript' | 'import' | null>(null);

  const chooseVideo = (path: string) => {
    if (path !== video) {
      setConsent(false);
      if (video) setTranscript(null);
    }
    setVideo(path);
    if (!titleTouched) setTitle(stripExtension(basename(path)));
  };

  // Files dropped on the window land here, as if they had been chosen.
  useEffect(() => {
    const take = () => {
      const d = takeDropped();
      if (!d) return;
      if (busy || meeting) {
        notify({ kind: 'info', message: 'Finish the current import or file selection, then drop the files again.' });
        return;
      }
      setConsent(false);
      if (d.file && !video && !d.video) { setMeeting({ file: d.file }); return; }
      if (d.video) chooseVideo(d.video);
      if (d.transcript) setTranscript(d.transcript);
    };
    take();
    return onDropped(take);
  }, [titleTouched, video, busy, meeting]);

  const pick = async (kind: 'video' | 'transcript') => {
    setBusy(kind);
    const path = await attempt(() => api.pickFile(kind), 'Try again, or move the file into your Documents or Downloads folder first.');
    setBusy(null);
    if (!path) return;
    if (kind === 'video') chooseVideo(path);
    else { setConsent(false); setTranscript(path); }
  };

  const run = async () => {
    if (!video || !consent || busy) return;
    setBusy('import');
    const res = await attempt(
      () => api.importVideo({ video, transcript, title: title.trim() || stripExtension(basename(video)), notes: notes.trim(), meetingConsent: consent, project }),
      'Check that the file still exists and that there is free disk space, then press Import again.',
    );
    setBusy(null);
    if (res) {
      notify({ kind: 'success', message: 'Video saved in the library.' });
      navigate({ view: 'recording', id: res.id });
    }
  };

  return (
    <div class="page page-narrow record-page">
      {meeting && <MeetingIntake file={meeting.file} onClose={() => setMeeting(null)} />}
      <CaptureReturn />
      <header class="page-head">
        <h1>Import a video</h1>
        <Button variant="ghost" disabled={!!busy} onClick={() => setMeeting({})}>Review a transcript <IconArrowRight size={14} /></Button>
      </header>

      <div class="import-workspace" aria-busy={!!busy} inert={!!busy}>
        {video ? (
          <div class="file-chosen">
            <IconFilm size={18} />
            <span class="file-chosen-name" title={video}>{basename(video)}</span>
            <Button size="sm" variant="ghost" busy={busy === 'video'} onClick={() => void pick('video')}>Change video</Button>
          </div>
        ) : (
          <button type="button" class={cx('drop', busy === 'video' && 'is-busy')} onClick={() => void pick('video')}>
            <IconImport size={22} />
            <span class="drop-title">Choose a video…</span>
            <span class="drop-sub">Or drop a video here. Supports {videoFormats}.</span>
          </button>
        )}

        {transcript ? (
          <div class="file-chosen">
            <IconFile size={18} />
            <span class="file-chosen-name" title={transcript}>{basename(transcript)}</span>
            <Button size="sm" variant="ghost" icon={<IconX size={14} />} title="Remove transcript" label="Remove transcript" onClick={() => { setConsent(false); setTranscript(null); }} />
          </div>
        ) : (
          <div class="import-transcript">
            <Button busy={busy === 'transcript'} icon={<IconFile size={15} />} onClick={() => void pick('transcript')}>Add a transcript…</Button>
            <span>Optional. Lrny uses speaker names from VTT or SRT files.</span>
          </div>
        )}

        <AboutCard prefix="imp" title={title} setTitle={v => { setTitle(v); setTitleTouched(true); }}
          notes={notes} setNotes={setNotes} titlePlaceholder={video ? stripExtension(basename(video)) : 'Use the video filename'}
          project={project} setProject={setProject} />

        <section class="import-review capture-start" aria-labelledby="import-review-title">
          <div>
            <h2 id="import-review-title">Before you import</h2>
            <p>Lrny saves a copy in your library and drafts workflows for you to review.</p>
          </div>
          <DestinationLine audio={transcript ? 'fallback' : true} />
          <div class={cx('consent', video && !consent && 'is-required')}>
            <Checkbox checked={consent} disabled={!video} onChange={setConsent}>
              Everyone in this recording agreed to be recorded and to its use here.
            </Checkbox>
          </div>
          <Button class="start-btn" variant="primary" size="lg" icon={<IconImport size={16} />} busy={busy === 'import'} disabled={!video || !consent} onClick={() => void run()}>
            Import video
          </Button>
        </section>
      </div>
    </div>
  );
}
