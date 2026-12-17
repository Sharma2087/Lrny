// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Live recording: a hidden recorder window captures what a CapturePlan grants (a screen or window, or the link
// player's page) and streams MediaRecorder chunks here (appended in order); input events go to timeline.raw.jsonl with
// epoch times as they happen (survives a crash); at stop they are rebased onto the video clock. Processing starts
// automatically when recording stops.
import { app, BrowserWindow, desktopCapturer, ipcMain, screen, session as electronSession, webContents, type Streams } from 'electron';
import { createWriteStream, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { createRecording, readSession, updateSession } from '../core/library.ts';
import { finished } from 'node:stream/promises';
import { inspectSavedMedia } from '../core/media/inspect.ts';
import { CaptureIdle } from '../shared/capture-idle.ts';
import { MAX_PENDING_BYTES } from '../shared/recorder.ts';
import { rec } from '../core/paths.ts';
import type { DisplayInfo, RawTimelineEvent, Session } from '../core/schemas.ts';
import { RawTimelineWriter, writeRebasedTimeline } from '../core/timeline.ts';
import type { PageMedia, RecordingState, StartRecordingOptions } from '../shared/api.ts';
import type { RecorderStart } from '../shared/recorder.ts';
import { jobFor, recordHealth } from './health.ts';
import { appAudioFor, validateAudioScope } from './app-audio.ts';

export interface InputSession {
  stop(): Promise<void>;
}

export interface InputOptions {
  clicks: boolean;
  controls: boolean;
  fieldText: boolean;
  display: DisplayInfo | null;
}

/** Starts OS input capture for a recording; implemented over src/main/capture (uiohook, get-windows, AX/UIA). */
export type StartInput = (opts: InputOptions & { onEvent: (e: RawTimelineEvent) => void; onWarning: (message: string) => void }) => Promise<InputSession>;

/** What a recording captures and how. A screen recording and a link recording differ only in their plan. */
export interface CapturePlan {
  kind: NonNullable<RecordingState['kind']>;
  surface: NonNullable<RecordingState['surface']>;
  silentApp?: boolean;
  stopWhenIdle?: boolean;
  title: string;
  notes: string;
  /** The session.json fields this kind of recording sets (source, display, audio layout, participants, capture…). */
  session: Partial<Session>;
  /** What the recorder's getDisplayMedia call is granted. */
  streams(): Promise<Streams>;
  recorder: RecorderStart;
  /** OS click capture, or null for none. */
  input: InputOptions | null;
  /** Why no video arrived, and what to do. */
  noVideoFix: string;
  hooks?: CaptureHooks;
}

export interface CaptureHooks {
  /** Once the first frame is recorded (a link presses play here). Returns a warning, if any. */
  started?(): Promise<string | null>;
  /** Every second while recording. */
  tick?(): Promise<{ media?: PageMedia | null; warning?: string | null; stop?: boolean }>;
  /** Before the recorder stops (a link silences its page here, so nothing plays aloud once capture ends). */
  stopping?(): Promise<void>;
  /** Once the recorder is gone, or the recording could not start (an app-audio tap is closed here). */
  finished?(): void;
}

const issues = {
  backlog: 'The disk fell behind. Lrny stopped before the recording could use too much memory.',
  write: 'The video could not be written. Check free space and access to your library.',
  track: 'An audio input disconnected. Check the selected app or microphone.',
  encoder: 'The video encoder stopped unexpectedly.',
  timeout: 'The recorder stopped responding. The last few seconds may be missing.',
  renderer: 'The recorder process closed unexpectedly.',
  incomplete: 'The last video chunk could not be verified.',
  navigation: 'The player changed. Check the saved recording and confirm the intended page before starting again.',
  start: 'Recording could not start.',
  verify: 'The video could not be verified. The original file is still in the recording folder.',
} as const;
export type CaptureIssue = keyof typeof issues;

/** manual = the person stopped it; auto = the plan stopped it (the video ended) or its source went away. */
export type StopReason = 'manual' | 'auto';

interface Active {
  id: string;
  dir: string;
  plan: CapturePlan;
  window: BrowserWindow;
  file: WriteStream;
  nextSeq: number;
  writing: boolean;
  lastWrite: number;
  maxWriteMs: number;
  signal: RecordingState['audioSignal'];
  issue: CaptureIssue | null;
  idle: CaptureIdle | null;
  ending: Session['idleEnding'];
  metadata: Promise<unknown>;
  mediaStartedAt: number | null;
  startedAt: number;
  writer: RawTimelineWriter;
  input: InputSession | null;
  clicks: number;
  markers: number;
  warnings: string[];
  media: PageMedia | null;
  ticking: boolean;
  stopping: Promise<void> | null;
  stopped: Promise<number>;
  resolveStopped: (lastSeq: number) => void;
}

export class RecordingController {
  private active: Active | null = null;
  private starting = false;
  /** The grant for the recorder window that is starting; getDisplayMedia from anywhere else gets nothing. */
  private pendingGrant: { recorder: Electron.WebContents; streams: () => Promise<Streams> } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Repeated by the global shortcut; never one that records a meeting, whose consent is asked each time. */
  lastOptions: StartRecordingOptions | null = null;

  private getLibrary: () => string;
  private startInput: StartInput;
  private recorderHtml: string;
  private recorderPreload: string;
  private onState: (s: RecordingState) => void;
  private onStopped: (id: string, dir: string, reason: StopReason) => void;
  private onFailed: (id: string, issue: CaptureIssue) => void;

  constructor(opts: {
    getLibrary: () => string;
    startInput: StartInput;
    recorderHtml: string;
    recorderPreload: string;
    onState: (s: RecordingState) => void;
    onStopped: (id: string, dir: string, reason: StopReason) => void;
    onFailed: (id: string, issue: CaptureIssue) => void;
  }) {
    this.getLibrary = opts.getLibrary;
    this.startInput = opts.startInput;
    this.recorderHtml = opts.recorderHtml;
    this.recorderPreload = opts.recorderPreload;
    this.onState = opts.onState;
    this.onStopped = opts.onStopped;
    this.onFailed = opts.onFailed;
    this.wireIpc();
  }

  /** True for the hidden recorder window of the recording that is running or starting. */
  isRecorder(contents: Electron.WebContents | null): boolean {
    return !!contents && !!this.active && !this.active.window.isDestroyed() && this.active.window.webContents === contents;
  }

  /**
   * getDisplayMedia is granted only to the recorder window of a recording started from our UI, once. The same goes
   * for every other permission in the app's own session: only the recorder may open a microphone or a screen, and
   * nothing gets location, notifications, clipboard, MIDI or the like.
   */
  installDisplayMediaHandler(): void {
    const s = electronSession.defaultSession;
    s.setPermissionRequestHandler((contents, permission, callback) => callback(this.isRecorder(contents) && (permission === 'media' || permission === 'display-capture')));
    s.setPermissionCheckHandler((contents, permission) => this.isRecorder(contents) && permission === 'media');
    s.setDisplayMediaRequestHandler((request, callback) => {
      const grant = this.pendingGrant;
      const from = request.frame ? webContents.fromFrame(request.frame) : null;
      if (!grant || from !== grant.recorder) return callback({});
      this.pendingGrant = null;
      grant.streams().then(callback, () => callback({}));
    });
  }

  state(): RecordingState {
    const a = this.active;
    return {
      active: Boolean(a),
      phase: a?.stopping ? 'saving' : a?.mediaStartedAt && a.nextSeq > 0 ? 'recording' : 'starting',
      idleGuard: a && !a.stopping && a.mediaStartedAt && Date.now() - a.mediaStartedAt > 8000 ? a.idle?.guard(Date.now()) : null,
      idle: a && !a.stopping ? a.idle?.notice(Date.now()) ?? null : null,
      audioSignal: a?.signal ?? 'off',
      chunks: a?.nextSeq ?? 0,
      kind: a?.plan.kind ?? null,
      id: a?.id ?? null,
      startedAt: a?.mediaStartedAt ?? a?.startedAt ?? null,
      elapsedSec: a ? (Date.now() - (a.mediaStartedAt ?? a.startedAt)) / 1000 : 0,
      clicks: a?.clicks ?? 0,
      markers: a?.markers ?? 0,
      warnings: a?.warnings ?? [],
      media: a?.media ?? null,
      surface: a?.plan.surface ?? null,
      // The player supplies the link's live monitoring state in main/index.ts.
      silent: a?.plan.silentApp ?? null,
    };
  }

  /** Records a screen or window. */
  async start(options: StartRecordingOptions): Promise<{ id: string }> {
    if (this.active || this.starting) throw new Error('A recording is already running. Stop it first (Cmd/Ctrl+Shift+R).');
    validateAudioScope(options);
    if (options.systemAudio && !options.meetingConsent) throw new Error('Confirm that everyone in the meeting agreed to be recorded, then start again.');
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 } });
    const source = sources.find((s) => s.id === options.sourceId);
    if (!source) throw new Error('That screen or window is no longer available. Pick a source again.');
    const disp = (source.display_id && screen.getAllDisplays().find((d) => String(d.id) === source.display_id)) || screen.getPrimaryDisplay();
    const display: DisplayInfo = { id: String(disp.id), name: source.name, width: disp.bounds.width, height: disp.bounds.height, scaleFactor: disp.scaleFactor, x: disp.bounds.x, y: disp.bounds.y };
    const anyAudio = options.microphone || options.systemAudio;
    // A window with system audio on macOS 14.2+: only that window's app's sound, through a process tap.
    const appAudio = options.systemAudio && !options.wholeComputerAudio ? await appAudioFor(source.id, { silent: options.silentApp === true }) : null;
    const screenFix =
      process.platform === 'darwin'
        ? `Check ${app.isPackaged ? 'Lrny' : 'Electron'} under Privacy & Security → Screen & System Audio Recording.`
        : 'Close other screen-capture apps and try again.';
    const plan: CapturePlan = {
      kind: 'screen',
      stopWhenIdle: options.stopWhenIdle === true && options.systemAudio,
      silentApp: appAudio ? !!options.silentApp : undefined,
      surface: source.id.startsWith('window:') ? 'window' : 'screen',
      title: options.title.trim() || 'Untitled recording',
      notes: options.notes,
      session: {
        source: 'live',
        display,
        audioLayout: anyAudio ? 'stereo-me-them' : 'none',
        participants: [
          ...(options.microphone ? [{ id: 'me', name: 'Me', channel: 'left' as const, role: 'me' as const }] : []),
          ...(options.systemAudio ? [{ id: 'them', name: 'Others', channel: 'right' as const, role: 'them' as const }] : []),
        ],
        capture: { microphone: options.microphone, systemAudio: options.systemAudio, clicks: options.clicks, controls: options.controls, fieldText: options.fieldText },
        meetingConsent: options.meetingConsent,
        project: options.project ?? null,
      },
      streams: async () => {
        const fresh = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 } });
        const found = fresh.find((s) => s.id === source.id);
        if (!found) throw new Error('The source closed.');
        return options.systemAudio && options.wholeComputerAudio ? { video: found, audio: 'loopback' } : { video: found };
      },
      recorder: {
        microphone: options.microphone,
        sourceAudio: options.systemAudio,
        layout: 'me-them',
        watchForDeadAudio: true,
        watchActivity: options.systemAudio,
        captureFix: screenFix,
        sourceAudioDevice: appAudio ? { label: appAudio.label, app: appAudio.app } : null,
      },
      input: options.clicks ? { clicks: options.clicks, controls: options.controls, fieldText: options.fieldText, display } : null,
      noVideoFix: `No video was recorded. ${screenFix} Then record again.`,
      hooks: appAudio ? { finished: () => appAudio.close() } : undefined,
    };
    let result: { id: string };
    try {
      result = await this.begin(plan);
    } catch (err) {
      plan.hooks?.finished?.();
      throw err;
    }
    this.lastOptions = options.systemAudio ? null : options;
    return result;
  }

  /** Starts any capture plan. */
  async begin(plan: CapturePlan): Promise<{ id: string }> {
    if (this.active || this.starting) throw new Error('A recording is already running. Stop it first (Cmd/Ctrl+Shift+R).');
    this.starting = true;
    try {
      return await this.launch(plan);
    } finally {
      this.starting = false;
    }
  }

  private async launch(plan: CapturePlan): Promise<{ id: string }> {
    const entry = await createRecording(this.getLibrary(), plan.title, { ...plan.session, notes: plan.notes, status: 'recording' });
    const win = new BrowserWindow({
      show: false,
      width: 320,
      height: 200,
      webPreferences: { preload: this.recorderPreload, sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    let resolveStopped: (n: number) => void = () => {};
    const stopped = new Promise<number>((r) => (resolveStopped = r));
    const writer = new RawTimelineWriter(rec.rawTimeline(entry.dir), {
      onError: () => this.warn(a, 'Some timeline events could not be saved. Check free disk space.'),
    });
    const a: Active = {
      id: entry.id,
      dir: entry.dir,
      plan,
      window: win,
      file: createWriteStream(rec.video(entry.dir), { flags: 'a', flush: true }),
      nextSeq: 0,
      writing: false,
      maxWriteMs: 0,
      metadata: Promise.resolve(),
      signal: plan.recorder.microphone || plan.recorder.sourceAudio ? 'waiting' : 'off',
      issue: null,
      idle: plan.recorder.watchActivity ? new CaptureIdle(plan.stopWhenIdle === true) : null,
      ending: null,
      lastWrite: Date.now(),
      mediaStartedAt: null,
      startedAt: Date.now(),
      writer,
      input: null,
      clicks: 0,
      markers: 0,
      warnings: [],
      media: null,
      ticking: false,
      stopping: null,
      stopped,
      resolveStopped,
    };
    this.active = a;
    recordHealth({event:'capture',job:jobFor(a.id),source:plan.surface,microphone:plan.recorder.microphone,
      scope:plan.kind === 'link' ? 'page' : plan.recorder.sourceAudioDevice ? 'app' : plan.recorder.sourceAudio ? 'computer' :
        plan.recorder.microphone ? 'mic' : 'none'});
    a.file.on('error', () => {
      a.issue = 'write';
      if (this.active === a && !a.stopping) void this.stop('auto');
    });
    win.webContents.on('render-process-gone', () => {
      if (this.active !== a) return;
      a.issue ??= 'renderer';
      a.resolveStopped(-2);
      void this.stop('auto');
    });
    this.onState(this.state());
    if (plan.input) {
      try {
        const input = await this.startInput({
          ...plan.input,
          onEvent: (e) => {
            if (e.type === 'click') a.clicks++;
            if (e.type !== 'focus') a.idle?.sample(Date.now(), 'motion');
            writer.append(e);
          },
          onWarning: (m) => this.warn(a, m),
        });
        if (a.stopping) await input.stop().catch(() => {});
        else a.input = input;
      } catch (e) {
        this.warn(a, `Click tracking is off for this recording: ${(e as Error).message}`);
      }
    }
    if (a.stopping) throw new Error('Recording stopped before capture began.');
    this.pendingGrant = { recorder: win.webContents, streams: plan.streams };
    try {
      await win.loadFile(this.recorderHtml);
      if (a.stopping) throw new Error('Recording cancelled.');
      win.webContents.send('rec:start', plan.recorder);
    } catch (err) {
      // End it now, kept as failed with the reason, so the next recording isn't refused as "already running".
      this.warn(a, `The recorder didn't start: ${(err as Error).message}`);
      a.issue ??= 'start';
      a.resolveStopped(-1);
      await this.stop('auto');
      throw err;
    }
    if (a.stopping) throw new Error('Recording could not start.');
    this.timer = setInterval(() => void this.tick(a), 1000);
    this.onState(this.state());
    return { id: entry.id };
  }

  keepRecording(id: string | null): void {
    const a = this.active;
    if (!a || a.id !== id || a.stopping || !a.idle) return;
    a.idle.keep();
    this.onState(this.state());
  }

  addMarker(label: string | null): void {
    const a = this.active;
    if (!a || a.stopping) return;
    a.idle?.sample(Date.now(), 'motion');
    a.markers++;
    a.writer.append({ type: 'marker', at: Date.now(), label });
    this.onState(this.state());
  }

  async stop(reason: StopReason = 'manual'): Promise<{ id: string } | null> {
    const a = this.active;
    if (!a) return null;
    // Snapshot at stop, before encoder flush and verification. Never shorten the saved file.
    const seconds = a.idle?.tailSeconds(Date.now());
    if (!a.stopping && seconds && !a.ending) a.ending = { seconds, autoStopped: false };
    a.stopping ??= Promise.resolve().then(async () => {
      this.onState(this.state());
      try {
        await Promise.race([a.plan.hooks?.stopping?.().catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
        if (!a.window.isDestroyed() && !a.window.webContents.isCrashed()) a.window.webContents.send('rec:stop');
        else a.resolveStopped(-2);
      } catch { a.resolveStopped(-2); }
      const last = await Promise.race([a.stopped, new Promise<number>(resolve => setTimeout(() => resolve(-2), 10_000))]);
      if (last === -2) a.issue ??= 'timeout';
      else if (last !== a.nextSeq - 1) a.issue ??= 'incomplete';
      try {
        await this.finish(a);
      } catch {
        a.issue ??= 'write';
      } finally {
        this.active = null;
        this.onState(this.state());
      }
      if (a.issue) {
        recordHealth({event:'failure',job:jobFor(a.id),reason:a.issue,chunks:a.nextSeq});
        this.onFailed(a.id, a.issue);
      }
      else this.onStopped(a.id, a.dir, reason);
    });
    await a.stopping;
    return { id: a.id };
  }

  private async tick(a: Active): Promise<void> {
    if (!a.stopping && Date.now() - a.lastWrite > (a.mediaStartedAt ? 30_000 : 90_000)) {
      a.issue ??= 'timeout';
      void this.stop('auto');
      return;
    }
    if (a.ticking || a.stopping || !a.plan.hooks?.tick) return this.onState(this.state());
    a.ticking = true;
    try {
      const r = await a.plan.hooks.tick();
      if (r.media !== undefined) a.media = r.media;
      if (r.warning) this.warn(a, r.warning);
      if (r.stop && this.active === a) {
        if (r.warning && a.plan.kind === 'link') a.issue ??= 'navigation';
        void this.stop('auto');
      }
    } catch {
      // The page is between loads; ask again next second.
    } finally {
      a.ticking = false;
    }
    this.onState(this.state());
  }

  private async finish(a: Active): Promise<void> {
    this.pendingGrant = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!a.window.isDestroyed()) a.window.destroy();
    try { a.plan.hooks?.finished?.(); } catch { /* continue finalizing */ }
    const flushed = finished(a.file, { cleanup: true, signal: AbortSignal.timeout(12_000) }).catch(() => {
      a.issue ??= 'write';
      a.file.destroy();
    });
    a.file.end();
    await Promise.all([flushed, a.metadata, a.input?.stop().catch(() => {})]);
    await a.writer.close();
    const started = a.mediaStartedAt ?? a.startedAt;
    const verified = a.nextSeq > 0 ? await inspectSavedMedia(rec.video(a.dir), await readSession(a.dir)).catch(() => null) : null;
    if (!verified) a.issue ??= a.nextSeq ? 'verify' : 'start';
    if (verified?.check === 'missing') a.issue ??= 'track';
    if (verified?.check === 'unverified') a.issue ??= 'verify';
    recordHealth({event:'media',job:jobFor(a.id),track:verified?.hasAudio, audio:verified?.check ?? 'unverified',
      channels:verified?.channels, micSignal:verified?.micSignal, sourceSignal:verified?.sourceSignal, maxWriteMs:a.maxWriteMs,
      chunks:a.nextSeq, videoKiB:Math.ceil(a.file.bytesWritten/1024), seconds:Math.max(0, Math.round((a.lastWrite-started)/1000))});
    await writeRebasedTimeline(a.dir, started, verified?.durationSec ?? null);
    await updateSession(a.dir, (s) => {
      s.status = a.issue ? 'failed' : 'recorded';
      s.media.mediaStartedAt = started;
      s.media.hasAudio = verified?.hasAudio ?? false;
      s.media.durationSec = verified?.durationSec ?? (a.mediaStartedAt && verified ? Math.max(0, (a.lastWrite - started) / 1000) : null);
      s.idleEnding = a.ending;
      s.audioCheck = verified?.check ?? 'unverified';
      const details: string[] = a.issue === 'start' ? (a.warnings.length ? [] : [a.plan.noVideoFix]) : a.issue ? [issues[a.issue]] : [];
      if (verified?.sourceSignal === false && verified.micSignal === true) {
        details.push('Only your microphone had sound in the opening sample. Check the meeting channel before relying on the transcript.');
      }
      s.warnings = [...new Set([...s.warnings, ...a.warnings, ...details])];
    });
  }

  private warn(a: Active, message: string): void {
    if (!a.warnings.includes(message)) a.warnings.push(message);
    this.onState(this.state());
  }

  private wireIpc(): void {
    const own = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => (this.active && !this.active.window.isDestroyed() && e.sender === this.active.window.webContents ? this.active : null);
    ipcMain.on('rec:started', (e, p: { mediaStartedAt: number }) => {
      const a = own(e);
      if (!a || a.stopping) return;
      a.lastWrite = Date.now();
      a.mediaStartedAt = p.mediaStartedAt;
      a.metadata = updateSession(a.dir, (s) => {
        s.media.mediaStartedAt = p.mediaStartedAt;
      }).catch(() => { a.issue = 'write'; void this.stop('auto'); });
      void a.plan.hooks?.started?.().then(
        (w) => w && this.warn(a, w),
        () => {
          if (this.active !== a || a.stopping) return;
          a.issue = 'navigation';
          void this.stop('auto');
        },
      );
    });
    ipcMain.on('rec:activity', (e, value: unknown) => {
      const a = own(e);
      if (!a?.idle || a.stopping || !a.mediaStartedAt) return;
      const now = Date.now();
      const ready = a.nextSeq > 0 && now - a.lastWrite < 5000 && !a.issue;
      // A page may acquire a video after capture starts. Respect explicit pause and finite playback.
      const playback = a.media && (a.media.durationSec !== null || (a.media.paused && !a.media.ended));
      const sample = ready && !playback && (value === 'sound' || value === 'motion' || value === 'still') ? value : 'unknown';
      const before = a.idle.notice(now);
      const stop = a.idle.sample(now, sample);
      const after = a.idle.notice(now);
      if (stop && after) {
        a.ending = { seconds: after.seconds, autoStopped: true };
        void this.stop('auto');
      } else if (!!before !== !!after) this.onState(this.state());
    });
    ipcMain.on('rec:signal', (e, value) => {
      const a = own(e);
      if (!a || a.stopping || (value !== 'quiet' && value !== 'detected')) return;
      a.signal = value;
      this.onState(this.state());
    });
    ipcMain.handle('rec:chunk', async (e, p: { seq: number; data: Uint8Array }) => {
      const a = own(e);
      if (!a || a.writing || a.file.destroyed || a.file.writableEnded || p.seq !== a.nextSeq ||
          !(p.data instanceof Uint8Array) || !p.data.length || p.data.length > MAX_PENDING_BYTES) return false;
      a.writing = true;
      const began = Date.now();
      try {
        await new Promise<void>((resolve, reject) => a.file.write(p.data, err => err ? reject(err) : resolve()));
        a.nextSeq++;
        a.lastWrite = Date.now();
        a.maxWriteMs = Math.max(a.maxWriteMs, a.lastWrite - began);
        return true;
      } catch {
        a.issue = 'write';
        return false;
      } finally { a.writing = false; }
    });
    ipcMain.on('rec:stopped', (e, p: { lastSeq: number; issue: CaptureIssue | null }) => {
      const a = own(e);
      if (!a) return;
      if (p.issue && Object.hasOwn(issues, p.issue)) a.issue ??= p.issue;
      a.resolveStopped(p.lastSeq);
      // Nobody pressed stop: the source went away (its window closed). Keep what was recorded.
      if (!a.stopping) void this.stop('auto');
    });
    ipcMain.on('rec:warning', (e, p: { message: string }) => {
      const a = own(e);
      if (a) this.warn(a, p.message);
    });
    ipcMain.on('rec:error', (e, p: { message: string }) => {
      const a = own(e);
      if (!a) return;
      a.issue ??= 'start';
      this.warn(a, p.message);
      a.resolveStopped(-1);
      void this.stop('auto');
    });
  }
}

/** At launch, recordings still marked "recording" were interrupted by a crash: finish them. */
export async function sessionIsRecording(dir: string): Promise<boolean> {
  try {
    return (await readSession(dir)).status === 'recording';
  } catch {
    return false;
  }
}

export const recorderFiles = (distDir: string) => ({ html: join(distDir, 'recorder', 'index.html'), preload: join(distDir, 'preload-recorder.cjs') });
