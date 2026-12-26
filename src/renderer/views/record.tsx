// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Record: either a screen or window (pick a source, choose what to capture, confirm meeting consent, check
// permissions) or a link (record-link.tsx). While it records: a live timer, click and marker counts, or for a link the
// video's position. Processing starts by itself when the recording stops.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CaptureOptions } from '../../core/schemas.ts';
import { canListSources, requiredCaptureAccess, type CapturePermission } from '../../shared/capture-access.ts';
import type { RecordMode } from '../../shared/routes.ts';
import type { CaptureSource, PermissionState } from '../../shared/api.ts';
import { IconCheck, IconEye, IconFilm, IconFlag, IconKeyboard, IconLink, IconMonitor, IconPointer, IconRecord, IconRefresh, IconSpeaker, IconStop, IconWindow } from '../components/icons.tsx';
import { Dialog } from '../components/dialog.tsx';
import { Button, Checkbox, Kbd, Loading, Notice, Tabs, Toggle, cx } from '../components/ui.tsx';
import { duration } from '../format.ts';
import { explainError, useApp, type Problem } from '../state.tsx';
import { AboutCard, CaptureReturn, IdleChoice, RecordDisclosure, useRememberedProject } from './record-about.tsx';
import { useSetupField } from '../setup-draft.ts';
import { DestinationLine } from './destination-line.tsx';
import { LinkSetup } from './record-link.tsx';

/** The Record page reopens on the kind of recording made last. */
let lastMode: RecordMode = 'screen';

export function RecordView({ requestedMode }: { requestedMode?: RecordMode }) {
  const { recording, navigate, route } = useApp();
  const mode = requestedMode ?? lastMode;
  useEffect(() => { lastMode = mode; }, [mode]);
  if (recording?.active) return <Recording />;
  const choose = (m: RecordMode) => navigate({ view: 'record', mode: m, project: route.view === 'record' ? route.project : undefined }, { replace: true });
  return (
    <div class="page record-page">
      <CaptureReturn />
      <header class="page-head"><h1>{mode === 'link' ? 'Record a link' : 'Record a task'}</h1></header>
      <Tabs
        label="What to record"
        panelId="capture-panel"
        value={mode}
        onChange={choose}
        tabs={[
          { value: 'screen', label: <><IconMonitor size={15} /> Screen or window</> },
          { value: 'link', label: <><IconLink size={15} /> Link</> },
        ]}
      />
      <div role="tabpanel" id="capture-panel" aria-labelledby={'capture-panel-tab-' + mode}>
        {mode === 'link' ? <LinkSetup /> : <Setup />}
      </div>
    </div>
  );
}

function Setup() {
  const { api, attempt, notify } = useApp();
  const mac = api.platform === 'darwin';
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [source, setSource] = useSetupField('screen', 'source', null);
  const sourceId = source?.id ?? null;
  const [perms, setPerms] = useState<PermissionState | null>(null);
  const [asked, setAsked] = useState<CapturePermission | null>(null);
  const [need, setNeed] = useState<CapturePermission | null>(null);
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const startPanel = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const [title, setTitle] = useSetupField('screen', 'title', '');
  const [notes, setNotes] = useSetupField('screen', 'notes', '');
  const [project, setProject] = useRememberedProject('screen');
  const [stopWhenIdle, setStopWhenIdle] = useSetupField('screen', 'stopWhenIdle', false);
  const [cap, setCap] = useState<CaptureOptions | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [consent, setConsent] = useState(false);
  const [wholeComputer, setWholeComputer] = useState(false);
  const [silentApp, setSilentApp] = useSetupField('screen', 'silentApp', false);
  const defaults = useRef<CaptureOptions | null>(null);
  const [choices, setChoices] = useSetupField('screen', 'capture', {});

  const loadSources = async (requestAccess = false) => {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setProblem(null);
    try {
      const p = requestAccess ? await api.fixPermission('screen') : await api.getPermissions();
      if (!mounted.current) return;
      setPerms(p);
      if (!canListSources(api.platform, p)) {
        setSources(null);
        setSource(null);
        setConsent(false);
        return;
      }
      const list = await api.getCaptureSources();
      if (!mounted.current) return;
      setSources(list);
      // macOS can reuse a window ID after the original window closed.
      if (source && !list.some(s => s.id === source.id && s.name === source.name && s.kind === source.kind && s.displayId === source.displayId)) {
        setSource(null);
        setConsent(false);
        setSilentApp(false);
        notify({ kind: 'info', message: 'The selected screen or window changed. Choose a source again.' });
      }
    } catch (err) {
      if (!mounted.current) return;
      setSources(null);
      setSource(null);
      setConsent(false);
      setProblem(explainError(err, 'Check screen recording access, then refresh the sources.'));
    } finally {
      lock.current = false;
      if (mounted.current) setWorking(false);
    }
  };

  const loadOptions = async () => {
    setOptionsFailed(false);
    try {
      const settings = await api.getSettings();
      if (!mounted.current) return;
      defaults.current = settings.capture;
      // Only preserve differences. A changed boolean default supersedes an earlier override.
      const overrides = { ...choices };
      for (const key of Object.keys(overrides) as (keyof CaptureOptions)[]) {
        if (overrides[key] === settings.capture[key]) delete overrides[key];
      }
      setChoices(overrides);
      setCap({ ...settings.capture, ...overrides });
    } catch {
      if (mounted.current) setOptionsFailed(true);
    }
  };

  useEffect(() => {
    mounted.current = true;
    void loadSources();
    void loadOptions();
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!perms || canListSources(api.platform, perms)) return;
    const refresh = () => { if (!lock.current) void loadSources(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [perms]);

  const set = <K extends keyof CaptureOptions>(key: K, value: CaptureOptions[K]) => {
    setChoices(current => {
      const overrides = { ...current, [key]: value };
      if (defaults.current?.[key] === value) delete overrides[key];
      return overrides;
    });
    setCap(current => current ? { ...current, [key]: value } : current);
    if (key === 'systemAudio') setConsent(false);
  };
  const start = async (options: CaptureOptions, request?: CapturePermission) => {
    if (lock.current || !sourceId || (options.systemAudio && !consent)) return;
    lock.current = true;
    setWorking(true);
    if (request) setAsked(request);
    try {
      const p = await attempt(
        () => request ? api.fixPermission(request) : api.getPermissions(),
        'Check recording access in your system settings and try again.',
      );
      if (!p || !mounted.current) return;
      setPerms(p);
      if (!canListSources(api.platform, p)) {
        setSource(null);
        setConsent(false);
        setSources(null);
        setNeed(null);
        return;
      }
      const permission = requiredCaptureAccess(api.platform, options, p, isolated && options.systemAudio);
      if (permission) {
        setNeed(permission);
        return;
      }
      setNeed(null);
      setAsked(null);
      const isWindow = sources?.some(s => s.id === sourceId && s.kind === 'window');
      await attempt(
        () => api.startRecording({
          ...options,
          sourceId,
          title: title.trim(),
          notes: notes.trim(),
          controls: options.clicks && options.controls,
          fieldText: options.clicks && options.controls && options.fieldText,
          stopWhenIdle: options.systemAudio && stopWhenIdle,
          meetingConsent: options.systemAudio && consent,
          project,
          silentApp: Boolean(options.systemAudio && isWindow && isolated && silentApp),
          wholeComputerAudio: !isolated && wholeComputer,
        }),
        'Check that the source is still open, then try Start recording again.',
      );
    } finally {
      lock.current = false;
      if (mounted.current) setWorking(false);
    }
  };
  const skipPermission = () => {
    if (!capture || !need || lock.current) return;
    const next = need === 'microphone' ? { ...capture, microphone: false } : { ...capture, clicks: false };
    set(need === 'microphone' ? 'microphone' : 'clicks', false);
    void start(next);
  };
  const cancelPermission = () => {
    if (lock.current) return;
    setNeed(null);
    setAsked(null);
    requestAnimationFrame(() => startPanel.current?.querySelector<HTMLButtonElement>('.start-btn')?.focus());
  };
  const chooseSource = (id: string) => {
    const item = sources?.find(s => s.id === id);
    if (!item) return;
    setSource({ id, name: item.name, kind: item.kind, displayId: item.displayId });
    setSilentApp(false);
    setWholeComputer(false);
    setConsent(false);
  };
  const screenAccess = perms && !canListSources(api.platform, perms);
  const screens = sources?.filter(s => s.kind === 'screen') ?? [];
  const windows = sources?.filter(s => s.kind === 'window') ?? [];
  const selected = sources?.find(s => s.id === sourceId);
  const isolated = selected?.kind === 'window' && !!perms?.isolatedAudio;
  const silent = isolated && silentApp;
  const capture = cap && { ...cap, systemAudio: isolated ? (cap.systemAudio || silent) : wholeComputer,
    microphone: !silent && cap.microphone, clicks: !silent && cap.clicks };
  const missingConsent = Boolean(capture?.systemAudio && !consent);
  const appInputNeeded = need === 'microphone' && isolated && capture?.systemAudio;
  const appName = perms?.permissionApp ?? 'Lrny';
  return (
    <>
      <div class="record-workspace" inert={working || need !== null}>
        <section class="record-source-panel" aria-label="Choose a source">
          <header>
            <h2>Choose a source</h2>
            {!screenAccess && perms && <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} disabled={working} onClick={() => void loadSources()}>Refresh</Button>}
          </header>
          {problem ? <Notice tone="danger" title={problem.message} fix={problem.fix} actions={<Button size="sm" onClick={() => void loadSources()}>Try again</Button>} />
            : screenAccess ? (
              <div class="source-access">
                <IconMonitor size={28} />
                <h3>Screen recording access</h3>
                <p>Allow {appName} in Privacy &amp; Security → Screen &amp; System Audio Recording. Link recordings don’t need this permission.</p>
                {appName === 'Electron' && <p>This development build runs as Electron. The installed app appears as Lrny.</p>}
                {perms.relaunchNeeded ? <p>If the switch is on and sources still don’t appear, quit and reopen {appName}.</p> : null}
                <div class="capture-perm-actions">
                  {perms.screen !== 'restricted' ? <Button variant="primary" busy={working} onClick={() => void loadSources(true)}>Allow screen recording</Button> : <p>Your device policy restricts screen recording.</p>}
                  <Button size="sm" variant="ghost" disabled={working} onClick={() => void loadSources()}>Check again</Button>
                </div>
              </div>
            ) : sources === null ? <Loading label="Looking for screens and windows…" />
            : sources.length ? <>
              <SourceGroup label="Screens" icon={<IconMonitor size={14} />} list={screens} value={sourceId} onChange={chooseSource} />
              <SourceGroup label="Windows" icon={<IconWindow size={14} />} list={windows} value={sourceId} onChange={chooseSource} />
            </> : <p class="muted">No screens or windows are available. Open the window you want to record, then refresh.</p>}
        </section>
        <section ref={startPanel} class="capture-start record-controls" aria-label="Start recording">
          {selected ? (
            <h2 class="capture-selection">
              {selected.kind === 'window' ? <IconWindow size={16} /> : <IconMonitor size={16} />}
              <span>{selected.name}</span>
            </h2>
          ) : <h2>Recording options</h2>}
          {optionsFailed && <Notice tone="danger" title="Capture options could not be loaded." actions={<Button onClick={() => void loadOptions()}>Try again</Button>} />}
          <div class="capture-options">
            {cap && selected && <>
              {isolated && <Toggle label="Record silently"
                description={silent
                  ? 'Other tabs in this app may be recorded. Microphone and click tracking are off.'
                  : 'Mute the app and capture its audio. Turns off the microphone and click tracking.'}
                checked={silent} onChange={value => { setSilentApp(value); setConsent(false); }} />}
              {!silent && <>
                {isolated
                  ? <Toggle label="Include app audio" description="Includes other tabs and windows. Use Link for one page."
                      checked={cap.systemAudio} onChange={v => set('systemAudio', v)} />
                  : <Toggle label="Include all computer audio" description="Includes other apps and notifications. Use Link to record one page silently."
                      checked={wholeComputer} onChange={v => { setWholeComputer(v); setConsent(false); }} />}
                <Toggle label="Include my microphone" checked={cap.microphone} onChange={v => set('microphone', v)} />
              </>}
              {isolated && perms?.microphone !== 'granted' && capture?.systemAudio && <p class="muted">
                macOS may request microphone access for app audio. {silent ? 'Your microphone stays off.' : ''}
              </p>}
            </>}
            {capture?.systemAudio && <IdleChoice checked={stopWhenIdle} onChange={setStopWhenIdle} />}
            {cap && !silent && (
              <RecordDisclosure label="Click tracking" summary={!cap.clicks ? 'Off' : cap.controls && cap.fieldText ? 'On, including field text' : 'On'}>
                <Toggle label="Track clicks" description="Save where you click and which app you use." checked={cap.clicks} onChange={v => set('clicks', v)} />
                {cap.clicks && <>
                  <Toggle label="Record the control clicked" description="Save the button or field name." checked={cap.controls} onChange={v => set('controls', v)} />
                  <Toggle label="Field text" description="Save up to 200 characters from the field. Password fields are excluded." disabled={!cap.controls} checked={cap.controls && cap.fieldText} onChange={v => set('fieldText', v)} />
                </>}
                <p class="privacy-line"><IconKeyboard size={14} /> Click tracking saves shortcuts and character counts. Keystrokes are never recorded.</p>
              </RecordDisclosure>
            )}
            <AboutCard title={title} setTitle={setTitle} notes={notes} setNotes={setNotes} titlePlaceholder="e.g. Triage a failed build" project={project} setProject={setProject} />
          </div>
          <DestinationLine audio={!!(capture?.microphone || capture?.systemAudio)} />
          {capture?.systemAudio && <div class={cx('consent', !consent && 'is-required')}>
            <Checkbox checked={consent} disabled={!selected} onChange={setConsent}>Everyone in this meeting agreed to be recorded.</Checkbox>
          </div>}
          <Button variant="primary" size="lg" class="start-btn" icon={<IconRecord size={16} />} disabled={!selected || !capture || working || missingConsent} onClick={() => capture && void start(capture)}>Start recording</Button>
        </section>
      </div>
      {need && capture && perms ? (
        <Dialog title={appInputNeeded ? 'App audio access' : need === 'microphone' ? 'Microphone access' : 'Click tracking access'} onClose={cancelPermission}
          actions={<>
            <Button variant="ghost" disabled={working} onClick={cancelPermission}>Cancel</Button>
            {!appInputNeeded && <Button disabled={working} onClick={skipPermission}>{need === 'microphone' ? 'Continue without microphone' : 'Continue without clicks'}</Button>}
            {mac && perms[need] !== 'restricted' && asked !== need ? <Button variant="primary" busy={working} onClick={() => void start(capture, need)}>{appInputNeeded ? 'Allow input access' : need === 'microphone' ? 'Allow microphone' : 'Allow click tracking'}</Button> : <Button variant="primary" busy={working} onClick={() => void start(capture)}>Check again</Button>}
          </>}>
          {appInputNeeded ? <p>macOS lists the selected app’s audio input under Microphone. {capture.microphone ? 'Your narration is also enabled.' : 'Your physical microphone stays off.'} Choose Link instead to record a playback page without this permission.</p>
            : <p>{need === 'microphone' ? 'Allow microphone access to include your narration.' : 'Allow Accessibility access to record where you click and which control you use.'}</p>}
          {mac && <p class="muted">Look for {appName} in Privacy &amp; Security.</p>}
          {perms[need] === 'restricted' ? <p class="muted">Your device policy restricts this permission.</p>
            : perms.relaunchNeeded && need === 'accessibility' ? <p class="muted">Quit and reopen {appName} if the change hasn’t taken effect.</p>
            : !mac ? <p class="muted">Enable microphone access in Windows Settings, then check again.</p> : null}
        </Dialog>
      ) : null}
    </>
  );
}

function SourceGroup({ label, icon, list, value, onChange }: { label: string; icon: ComponentChildren; list: CaptureSource[]; value: string | null; onChange: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <fieldset class="sources">
      <legend>{icon} {label}</legend>
      <div class="source-grid">
        {list.map(s => (
          <label key={s.id} title={s.name} class={cx('source', value === s.id && 'is-selected')}>
            <input type="radio" name="capture-source" value={s.id} checked={value === s.id} onChange={() => onChange(s.id)} />
            <span class="source-thumb"><img src={s.thumbnail} alt="" />
              {value === s.id ? <span class="source-check"><IconCheck size={12} /></span> : null}
            </span>
            <span class="source-name">{s.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Recording() {
  const { api, recording, navigate, attempt, labels } = useApp();
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(false);
  const [marking, setMarking] = useState(false);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  if (!recording) return null;
  const secs = recording.startedAt ? Math.max(0, (now - recording.startedAt) / 1000) : recording.elapsedSec;

  const stop = async () => {
    setStopping(true);
    const res = await attempt(() => api.stopRecording(), 'Press Stop again. If it still won’t stop, quit the app — the recording is kept and finished at the next launch.');
    setStopping(false);
    if (res) {
      navigate({ view: 'recording', id: res.id });
    }
  };
  const mark = async () => {
    setMarking(true);
    await attempt(() => api.addMarker(null), 'Press Add marker again.');
    setMarking(false);
  };
  const link = recording.kind === 'link';
  const media = recording.media;
  const activity = link ? 'Recording a link' : 'Recording';
  const silent = link ? recording.silent !== false : recording.silent;

  return (
    <div class="page">
      <div class="recording-now">
        <div class="rec-live" role="status">
          <span class="rec-dot is-big" aria-hidden="true" /> {recording.phase === 'saving' ? 'Checking saved recording…' : recording.phase === 'starting' ? 'Starting capture…' :
            silent ? activity + ' silently' : activity}
        </div>
        <div class="rec-timer" role="timer" aria-live="off">
          {duration(secs)}
        </div>
        {recording.idle && <div class="idle-prompt">
          <strong>Is the meeting over?</strong>
          <p>No sound or picture changes for {Math.floor(recording.idle.seconds / 60)} minutes.</p>
          <p>{recording.idle.stopIn !== null
            ? <>Stopping and saving in <b role="timer">{duration(recording.idle.stopIn)}</b></>
            : recording.idle.heardSound ? 'Recording continues until you stop it.' : 'No sound detected since the start. Check the input. Recording continues.'}</p>
          <Button size="sm" onClick={() => void attempt(() => api.keepRecording(recording.id!), 'Choose Keep recording again.')}>Keep recording</Button>
        </div>}
        {!recording.idle && recording.audioSignal && recording.audioSignal !== 'off' && recording.phase !== 'saving' &&
          <p role="status" class={cx('capture-signal', recording.audioSignal)}>
            {recording.audioSignal === 'detected' ? 'Sound detected' : recording.audioSignal === 'quiet'
              ? 'No recent sound. Check playback or your audio input.' : 'Listening for sound…'}
          </p>}
        {recording.idleGuard && !recording.idle && (
          <p class={cx('capture-signal', recording.idleGuard === 'unavailable' && 'quiet')}>
            {recording.idleGuard === 'armed' ? 'Auto-stop on · 20 minutes of silence and a still picture' :
              recording.idleGuard === 'waiting' ? 'Auto-stop waits for sound first.' :
              'Auto-stop paused. Lrny can’t confirm inactivity. Stop manually if needed.'}
          </p>
        )}
        <div class="rec-counts">
          {link ? (
            <span>
              <IconFilm size={15} />{' '}
              {media ? (
                <>
                  Video at <strong>{duration(media.positionSec)}</strong>
                  {media.durationSec !== null ? ` of ${duration(media.durationSec)}` : ' (live)'}
                  {media.paused && !media.ended ? ', paused' : ''}
                </>
              ) : (
                'No video detected. Recording the page as shown.'
              )}
            </span>
          ) : recording.silent ? (
            <span><IconSpeaker size={15} /> App audio only · Microphone off</span>
          ) : (
            <span>
              <IconPointer size={15} /> <strong>{recording.clicks}</strong> {recording.clicks === 1 ? 'click' : 'clicks'}
            </span>
          )}
          <span>
            <IconFlag size={15} /> <strong>{recording.markers}</strong> {recording.markers === 1 ? 'marker' : 'markers'}
          </span>
        </div>
        <div class="rec-actions">
          <div>
            <Button size="lg" icon={<IconFlag size={16} />} busy={marking} disabled={recording.phase === 'saving'} onClick={() => void mark()}>
              Add marker
            </Button>
            <Kbd>{labels.shortcut('M')}</Kbd>
          </div>
          <div>
            <Button size="lg" variant="danger" icon={<IconStop size={14} />} busy={stopping || recording.phase === 'saving'} onClick={() => void stop()}>
              Stop recording
            </Button>
            <Kbd>{labels.shortcut('R')}</Kbd>
          </div>
        </div>
        {recording.warnings.length ? (
          <div class="stack">
            {recording.warnings.map((w, i) => {
              const p = explainError(w, 'Recording continues. You can fix this before the next one.');
              return <Notice key={i} tone="warning" title={p.message} fix={p.fix} />;
            })}
          </div>
        ) : null}
        <p class="muted">Both shortcuts work in any app. Mark the start of a task or an important moment.</p>
        {link && <>
          <div class="rec-playback">
            <Button
              icon={<IconSpeaker size={16} />}
              disabled={recording.phase === 'saving'}
              title="The recording includes the page’s audio either way."
              onClick={() => void attempt(() => api.linkPlayer(recording.silent === false ? 'silent' : 'listen'), 'Try again in a moment.')}
            >
              {recording.silent === false ? 'Mute playback' : 'Listen in'}
            </Button>
            <Button disabled={recording.phase === 'saving'} icon={<IconEye size={16} />} onClick={() => void attempt(() => api.linkPlayer('show'), 'Use Show the player in the menu bar.')}>
              Show player
            </Button>
          </div>
          <p class="muted">You can close this window. Recording continues from {labels.menuBar}.</p>
        </>}
        <p class="muted">Lrny checks the file before processing. If setup is incomplete, you can process it later.</p>
      </div>
    </div>
  );
}
