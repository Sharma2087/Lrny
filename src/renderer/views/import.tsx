// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Import: a video from Teams, Zoom, Webex, Loom or any screen recorder, with an optional .vtt/.srt transcript.
// Importing copies it into the library and starts processing.
import { useEffect, useState } from 'preact/hooks';
import { onDropped, takeDropped } from '../dropped.ts';
import { IconArrowRight, IconFile, IconFilm, IconImport, IconX } from '../components/icons.tsx';
import { Button, Card, Checkbox, Field, TextArea, TextInput, cx } from '../components/ui.tsx';
import { basename, stripExtension } from '../format.ts';
import { useApp } from '../state.tsx';
import { CaptureReturn, ProjectField, useRememberedProject } from './record-about.tsx';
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

  const missing = !video ? 'Choose a video to import.' : !consent ? 'Confirm that everyone in the recording agreed.' : null;

  return (
    <div class="page record-page">
      {meeting && <MeetingIntake file={meeting.file} onClose={() => setMeeting(null)} />}
      <CaptureReturn />
      <header class="page-head">
        <div>
          <h1>Import a video</h1>
          <p class="page-sub">Choose a recording. Lrny drafts a workflow for each task it finds, with steps and questions for you to review.</p>
        </div>
      </header>

      <div class="record-workspace import-workspace" aria-busy={!!busy} inert={!!busy}>
        <Card>
          <div class="form">
            <Field label="Video">
              {video ? (
                <div class="file-chosen">
                  <IconFilm size={18} />
                  <span class="file-chosen-name" title={video}>
                    {basename(video)}
                  </span>
                  <Button size="sm" variant="ghost" busy={busy === 'video'} onClick={() => void pick('video')}>
                    Change
                  </Button>
                </div>
              ) : (
                <button type="button" class={cx('drop', busy === 'video' && 'is-busy')} onClick={() => void pick('video')}>
                  <IconImport size={22} />
                  <span class="drop-title">Choose a video…</span>
                  <span class="drop-sub">MP4, MOV, WebM or MKV</span>
                </button>
              )}
            </Field>

            <Field label="Transcript (optional)" hint="VTT or SRT. Lrny uses speaker labels when available.">
              {transcript ? (
                <div class="file-chosen">
                  <IconFile size={18} />
                  <span class="file-chosen-name" title={transcript}>
                    {basename(transcript)}
                  </span>
                  <Button size="sm" variant="ghost" icon={<IconX size={14} />} label="Remove transcript" onClick={() => { setConsent(false); setTranscript(null); }} />
                </div>
              ) : (
                <div>
                  <Button busy={busy === 'transcript'} icon={<IconFile size={15} />} onClick={() => void pick('transcript')}>
                    Add a transcript…
                  </Button>
                </div>
              )}
            </Field>

            <Field label="Title" htmlFor="imp-title">
              <TextInput
                id="imp-title"
                value={title}
                onInput={(v) => {
                  setTitle(v);
                  setTitleTouched(true);
                }}
                placeholder="e.g. Release planning walkthrough"
              />
            </Field>

            <Field label="What is this about?" htmlFor="imp-notes" hint="Optional context, such as who is presenting and which task to look for.">
              <TextArea id="imp-notes" rows={2} value={notes} onInput={setNotes} placeholder="e.g. Priya shows Sam how new teammates get access to Teamspace" />
            </Field>

            <ProjectField id="imp-project" project={project} setProject={setProject} />
          </div>
        </Card>
        <div class="import-review">
          <section class="capture-start" aria-label="Before you import">
            <h2>Before you import</h2>
            <p class="muted small">{transcript ? 'If the transcript is unreadable, Lrny will transcribe the audio instead.' : 'Your selected speech model will transcribe the video.'} Lrny saves a copy of the video in your library.</p>
            <DestinationLine audio={!transcript} />
            <div class={cx('consent', video && !consent && 'is-required')}>
              <Checkbox checked={consent} disabled={!video} onChange={setConsent}>
                Everyone in this recording agreed to be recorded and to its use here.
              </Checkbox>
            </div>
            <Button class="start-btn" variant="primary" size="lg" icon={<IconImport size={16} />} busy={busy === 'import'} disabled={!!missing} onClick={() => void run()}>
              Import video
            </Button>
            {missing && <p class="muted small" role="status">{missing}</p>}
          </section>
          <div class="meeting-entry">
            <span>Only have a transcript?</span>
            <Button size="sm" variant="ghost" onClick={() => setMeeting({})}>Review a transcript <IconArrowRight size={13}/></Button>
          </div>
        </div>
      </div>
    </div>
  );
}
