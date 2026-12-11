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
import { ProjectField, useRememberedProject } from './record-about.tsx';
import { MeetingIntake } from './meetings.tsx';
import { DestinationLine } from './destination-line.tsx';

export function ImportView() {
  const { api, navigate, attempt, notify } = useApp();
  const [droppedMeeting, setDroppedMeeting] = useState<File | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [notes, setNotes] = useState('');
  const [project, setProject] = useRememberedProject();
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
      if (d.file && !video && !d.video) { setDroppedMeeting(d.file); return; }
      if (d.video) chooseVideo(d.video);
      if (d.transcript) setTranscript(d.transcript);
    };
    take();
    return onDropped(take);
  }, [titleTouched, video]);

  const pick = async (kind: 'video' | 'transcript') => {
    setBusy(kind);
    const path = await attempt(() => api.pickFile(kind), 'Try again, or move the file into your Documents or Downloads folder first.');
    setBusy(null);
    if (!path) return;
    if (kind === 'video') chooseVideo(path);
    else setTranscript(path);
  };

  const run = async () => {
    if (!video || !consent) return;
    setBusy('import');
    const res = await attempt(
      () => api.importVideo({ video, transcript, title: title.trim() || stripExtension(basename(video)), notes: notes.trim(), meetingConsent: consent, project }),
      'Check that the file still exists and that there is free disk space, then press Import again.',
    );
    setBusy(null);
    if (res) {
      notify({ kind: 'success', message: 'Imported. Processing has started.' });
      navigate({ view: 'recording', id: res.id });
    }
  };

  const missing = !video ? 'Choose a video to import.' : !consent ? 'Confirm that everyone in the recording agreed.' : null;

  return (
    <div class="page page-narrow">
      {droppedMeeting && <MeetingIntake file={droppedMeeting} onClose={() => setDroppedMeeting(null)}/>}
      <header class="page-head">
        <div>
          <h1>Import a video</h1>
          <p class="page-sub">A Teams, Zoom, Webex or Loom recording, or any screen capture. Lrny finds the tasks shown in it — and the questions asked about them — and drafts a workflow for each.</p>
        </div>
      </header>

      <div class="meeting-entry"><IconFile size={17}/><span>Have a meeting transcript?</span><Button size="sm" onClick={() => navigate({ view: 'meetings' })}>Meeting reviews <IconArrowRight size={13}/></Button></div>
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

          <Field label="Transcript (optional)" hint="A .vtt or .srt file. Speaker labels are used when the file includes them. Without one, Lrny uses your selected speech model.">
            {transcript ? (
              <div class="file-chosen">
                <IconFile size={18} />
                <span class="file-chosen-name" title={transcript}>
                  {basename(transcript)}
                </span>
                <Button size="sm" variant="ghost" icon={<IconX size={14} />} label="Remove transcript" onClick={() => setTranscript(null)} />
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
            <TextArea id="imp-notes" value={notes} onInput={setNotes} placeholder="e.g. Priya shows Sam how new teammates get access to Teamspace" />
          </Field>

          <ProjectField id="imp-project" project={project} setProject={setProject} />

          <div class={cx('consent', video && !consent && 'is-required')}>
            <Checkbox checked={consent} disabled={!video} onChange={setConsent}>
              Everyone in this recording agreed to be recorded and to its use here.
            </Checkbox>
          </div>

          <div class="form-actions">
            {missing ? <span class="muted small">{missing}</span> : <span />}
            <Button variant="primary" size="lg" icon={<IconImport size={16} />} busy={busy === 'import'} disabled={!!missing} onClick={() => void run()}>
              Import and process
            </Button>
          </div>
          <DestinationLine class="is-end" />
        </div>
      </Card>
    </div>
  );
}
