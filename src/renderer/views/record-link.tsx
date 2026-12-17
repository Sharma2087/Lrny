// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Record a link: open a web page (a meeting recording, a training video, a web meeting) in Lrny's player,
// sign in there if needed, then record the page's own picture and sound, silently and in the background if wanted.
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { linkHost } from '../../core/link.ts';
import type { LinkPage, StartLinkRecordingOptions } from '../../shared/api.ts';
import { IconChevronLeft, IconEye, IconFilm, IconLink, IconRecord, IconRefresh, IconSpeaker, IconStop, IconUndo, IconX } from '../components/icons.tsx';
import { Button, Card, Checkbox, Field, Notice, TextInput, Toggle, cx } from '../components/ui.tsx';
import { duration } from '../format.ts';
import { useApp } from '../state.tsx';
import { AboutCard, CaptureReturn, IdleChoice, RecordDisclosure, useRememberedProject } from './record-about.tsx';
import { useSetupField } from '../setup-draft.ts';
import { DestinationLine } from './destination-line.tsx';

type Playback = Pick<StartLinkRecordingOptions, 'hear' | 'hidePlayer' | 'fromStart' | 'stopAtEnd'>;

const DEFAULT_PLAYBACK: Playback = { hear: false, hidePlayer: true, fromStart: true, stopAtEnd: true };

export function LinkSetup({ modeSwitch }: { modeSwitch: ComponentChildren }) {
  const { api, attempt, labels } = useApp();
  const [address, setAddress] = useSetupField('link', 'address', null);
  const [page, setPage] = useState<LinkPage | null>(null);
  const [opening, setOpening] = useState(false);
  const url = address ?? page?.url ?? '';
  const edited = !!page?.open && address !== null && address.trim() !== page.url;
  const ready = !!(page?.open && page.url && !page.loading && !page.problem && !edited && !opening);
  const [title, setTitle] = useSetupField('link', 'title', '');
  const [notes, setNotes] = useSetupField('link', 'notes', '');
  const [project, setProject] = useRememberedProject('link');
  const [stopWhenIdle, setStopWhenIdle] = useSetupField('link', 'stopWhenIdle', false);
  const [playback, setPlayback] = useSetupField('link', 'playback', DEFAULT_PLAYBACK);
  const [consentUrl, setConsentUrl] = useState<string | null>(null);
  const consent = ready && consentUrl === page?.url;
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const off = api.on('link-page', setPage);
    void api.getLinkPage().then(initial => setPage(p => p ?? initial), () => undefined);
    return off;
  }, []);

  useEffect(() => { setConsentUrl(null); }, [page?.open, page?.url, page?.loading, page?.problem]);

  const open = async () => {
    if (opening || !url.trim()) return;
    setConsentUrl(null);
    setOpening(true);
    const p = await attempt(() => api.openLink(url), 'Copy the full address from your browser’s address bar, then press Open again.');
    setOpening(false);
    if (!p) return;
    if (!p.problem && p.open) setAddress(null);
    setPage(p);
    // A page always opens silent; someone who chose to hear it gets that as soon as it is open.
    if (playback.hear) void api.linkPlayer('listen').then(setPage, () => undefined);
  };
  const player = (action: 'show' | 'back' | 'reload' | 'close') => {
    if (action !== 'show') setConsentUrl(null);
    void attempt(() => api.linkPlayer(action).then(setPage), 'Try again in a moment.');
  };

  const media = page?.open ? page.media : null;
  const finite = media?.durationSec != null;
  const set = <K extends keyof Playback>(k: K, v: Playback[K]) => setPlayback((p) => ({ ...p, [k]: v }));

  const start = async () => {
    if (!page?.open || !consent || !consentUrl || opening || starting) return;
    setStarting(true);
    await attempt(
      () => api.startLinkRecording({ stopWhenIdle: stopWhenIdle && !finite, confirmedUrl: consentUrl, title: title.trim(), notes: notes.trim(), ...playback, hear: page?.open ? !page.silent : playback.hear, fromStart: playback.fromStart && finite, stopAtEnd: playback.stopAtEnd && finite, meetingConsent: consent, project }),
      'Show the player and check that the page still shows the video, then press Start recording again.',
    );
    setStarting(false);
  };

  return (
    <div class="page record-page">
      <CaptureReturn />
      <header class="page-head"><h1>Record a link</h1></header>
      {modeSwitch}
      <div class="record-workspace">
        <Card title="Open a meeting or video" class="record-source-panel">
          <div class="form">
            <Field label="Address" htmlFor="link-url" hint="Open the link in the player and sign in there if needed.">
              <div class="link-open">
                <TextInput id="link-url" type="url" value={url} disabled={opening || starting} onInput={v => { setAddress(v); setConsentUrl(null); }} placeholder="https://…" mono onEnter={() => void open()} />
                <Button icon={<IconLink size={14} />} busy={opening} disabled={starting || !url.trim()} onClick={() => void open()}>Open</Button>
              </div>
            </Field>
            {edited && !opening && <Notice tone="warning" title="The player still shows the previous page">
              Choose Open to load the new address, or <button class="link" type="button" onClick={() => setAddress(null)}>use the open page</button>.
            </Notice>}
            {page?.open ? <PageStatus page={page} onAction={player} /> : null}
            {page?.problem ? <Notice tone="warning" title={page.problem} /> : null}
          </div>
        </Card>
        <div class="record-controls">
          <section class="capture-start" aria-label="Start recording">
            <div class="capture-selection"><IconLink size={16} /><span>{page?.open ? page.title || linkHost(page.url) || 'Open page' : 'No link open'}</span></div>
            <Toggle icon={<IconSpeaker size={16} />} label="Record silently"
              description={(page?.open ? page.silent : !playback.hear)
                ? 'Only this page is recorded. You won’t hear it. Your microphone and other apps stay out.'
                : 'You’ll hear the page while it records. Your microphone and other apps stay out.'}
              checked={page?.open ? page.silent : !playback.hear} onChange={v => {
                set('hear', !v);
                if (page?.open) void attempt(() => api.linkPlayer(v ? 'silent' : 'listen').then(setPage), 'Try again in a moment.');
              }} />
            {ready && !finite && <IdleChoice checked={stopWhenIdle} onChange={setStopWhenIdle} />}
            <div class={cx('consent', ready && !consent && 'is-required')}>
              <Checkbox checked={consent} disabled={!ready || starting} onChange={yes => setConsentUrl(yes && page?.open ? page.url : null)}>Everyone in this recording agreed to be recorded.</Checkbox>
            </div>
            <Button variant="primary" size="lg" class="start-btn" icon={<IconRecord size={16} />} busy={starting} disabled={!page?.open || !consent || opening} onClick={() => void start()}>Start recording</Button>
            <DestinationLine />
          </section>
          <RecordDisclosure label="Playback options" summary={playback.hidePlayer ? 'In background' : 'Player visible'}>
            <Toggle icon={<IconEye size={16} />} label="Hide the player while it records" description={`Show the player again from here or ${labels.menuBar}.`}
              checked={playback.hidePlayer} onChange={v => set('hidePlayer', v)} />
            <Toggle icon={<IconUndo size={16} />} label="Start from the beginning" description={finite ? 'Rewind the video before recording.' : 'Available for videos with a set length.'}
              checked={playback.fromStart && finite} disabled={!finite} onChange={v => set('fromStart', v)} />
            <Toggle icon={<IconStop size={14} />} label="Stop when the video ends" description={finite ? 'Lrny checks the recording when playback finishes.' : 'Live streams have no set end. You can use Auto-stop when idle.'}
              checked={playback.stopAtEnd && finite} disabled={!finite} onChange={v => set('stopAtEnd', v)} />
            <p class="privacy-line"><IconFilm size={14} /> Only the player’s picture and sound are recorded.</p>
          </RecordDisclosure>
          <AboutCard title={title} setTitle={setTitle} notes={notes} setNotes={setNotes} titlePlaceholder={page?.title ?? 'e.g. Release planning walkthrough'} project={project} setProject={setProject} />
        </div>
      </div>
    </div>
  );
}

function PageStatus({ page, onAction }: { page: LinkPage; onAction: (a: 'show' | 'back' | 'reload' | 'close') => void }) {
  const m = page.media;
  const video = !m
    ? page.loading
      ? 'Loading…'
      : 'No video on this page yet. Sign in or open the recording in the player, and it shows up here.'
    : m.durationSec === null
      ? 'Live video found. You can stop it at any time.'
      : `Video found: ${duration(m.durationSec)} long, ${m.positionSec > 1 ? `at ${duration(m.positionSec)}` : 'at the start'}${m.paused ? ', paused' : ', playing'}.`;
  return (
    <div class="link-page">
      <div class="link-page-main">
        <div class="link-page-title">{page.title || linkHost(page.url) || 'Untitled page'}</div>
        <div class="muted small">{linkHost(page.url)}</div>
        <div class={cx('link-page-video', m && 'is-found')}>{video}</div>
      </div>
      <div class="link-page-actions">
        {!page.visible ? (
          <Button size="sm" icon={<IconEye size={14} />} onClick={() => onAction('show')}>
            Show player
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" icon={<IconChevronLeft size={14} />} label="Back" disabled={!page.canGoBack} onClick={() => onAction('back')} />
        <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} label="Reload" onClick={() => onAction('reload')} />
        <Button size="sm" variant="ghost" icon={<IconX size={14} />} label="Close the player" onClick={() => onAction('close')} />
      </div>
    </div>
  );
}
