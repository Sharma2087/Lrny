// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Live recording: a hidden recorder window captures what a CapturePlan grants (a screen or window, or the link
// player's page) and streams MediaRecorder chunks here (appended in order); input events go to timeline.raw.jsonl with
// epoch times as they happen (survives a crash); at stop they are rebased onto the video clock. Processing starts
// automatically when recording stops.
import { BrowserWindow, desktopCapturer, ipcMain, screen, session as electronSession, webContents, type Streams } from 'electron';
import { createWriteStream, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { createRecording, readSession, updateSession } from '../core/library.ts';
import { channelLevels } from '../core/media/ffmpeg.ts';
import { silentChannelWarnings, type ChannelRole } from '../core/media/silence.ts';
import { rec } from '../core/paths.ts';
import type { DisplayInfo, RawTimelineEvent, Session } from '../core/schemas.ts';
import { RawTimelineWriter, writeRebasedTimeline } from '../core/timeline.ts';
import type { PageMedia, RecordingState, StartRecordingOptions } from '../shared/api.ts';
import type { RecorderStart } from '../shared/recorder.ts';
import { appAudioFor } from './app-audio.ts';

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
  title: string;
  notes: string;
  /** The session.json fields this kind of recording sets (source, display, audio layout, participants, capture…). */
  session: Partial<Session>;
  /** What the recorder's getDisplayMedia call is granted. */
  streams(): Promise<Streams>;
  recorder: RecorderStart;
  /** OS click capture, or null for none. */
  input: InputOptions | null;
  /** Which audio channels must not come out silent. */
  audible: { channel: number; role: ChannelRole }[];
  /** Why no video arrived, and what to do. */
  noVideoFix: string;
  /** Notes known before capture starts (e.g. why all system audio is recorded rather than one app's). */
  warnings?: string[];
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

const SILENCE_CHECK_SEC = 600;

/** manual = the person stopped it; auto = the plan stopped it (the video ended) or its source went away. */
export type StopReason = 'manual' | 'auto';

interface Active {
  id: string;
  dir: string;
  plan: CapturePlan;
  window: BrowserWindow;
  file: WriteStream;
  nextSeq: number;
  pendingChunks: Map<number, Uint8Array>;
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
  /** The recorder page never started; its own warning says why (not the usual no-video advice). */
  failedToStart?: boolean;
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
  private onFailed: (id: string) => void;

  constructor(opts: {
    getLibrary: () => string;
    startInput: StartInput;
    recorderHtml: string;
    recorderPreload: string;
    onState: (s: RecordingState) => void;
    onStopped: (id: string, dir: string, reason: StopReason) => void;
    onFailed: (id: string) => void;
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
      kind: a?.plan.kind ?? null,
      id: a?.id ?? null,
      startedAt: a?.mediaStartedAt ?? a?.startedAt ?? null,
      elapsedSec: a ? (Date.now() - (a.mediaStartedAt ?? a.startedAt)) / 1000 : 0,
      clicks: a?.clicks ?? 0,
      markers: a?.markers ?? 0,
      warnings: a?.warnings ?? [],
      media: a?.media ?? null,
      surface: a?.plan.surface ?? null,
      // The player's switch; whoever owns the player fills it in (see src/main/index.ts).
      silent: null,
    };
  }

  /** Records a screen or window. */
  async start(options: StartRecordingOptions): Promise<{ id: string }> {
    if (this.active || this.starting) throw new Error('A recording is already running. Stop it first (Cmd/Ctrl+Shift+R).');
    if (options.systemAudio && !options.meetingConsent) throw new Error('Confirm that everyone in the meeting agreed to be recorded, then start again.');
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 } });
    const source = sources.find((s) => s.id === options.sourceId);
    if (!source) throw new Error('That screen or window is no longer available. Pick a source again.');
    const disp = (source.display_id && screen.getAllDisplays().find((d) => String(d.id) === source.display_id)) || screen.getPrimaryDisplay();
    const display: DisplayInfo = { id: String(disp.id), name: source.name, width: disp.bounds.width, height: disp.bounds.height, scaleFactor: disp.scaleFactor, x: disp.bounds.x, y: disp.bounds.y };
    const anyAudio = options.microphone || options.systemAudio;
    // A window with system audio on macOS 14.2+: only that window's app's sound, through a process tap.
    const appAudio = options.systemAudio ? await appAudioFor(source.id, { silent: options.silentApp === true }) : { audio: null, note: null };
    const screenFix =
      process.platform === 'darwin'
        ? 'Allow screen recording for Lrny in System Settings → Privacy & Security → Screen Recording, then relaunch.'
        : 'Close other screen-capture apps and try again.';
    const plan: CapturePlan = {
      kind: 'screen',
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
        return options.systemAudio ? { video: found, audio: 'loopback' } : { video: found };
      },
      recorder: {
        microphone: options.microphone,
        sourceAudio: options.systemAudio,
        layout: 'me-them',
        watchForDeadAudio: true,
        captureFix: screenFix,
        sourceAudioDevice: appAudio.audio ? { label: appAudio.audio.label, app: appAudio.audio.app } : null,
      },
      input: options.clicks ? { clicks: options.clicks, controls: options.controls, fieldText: options.fieldText, display } : null,
      audible: [...(options.microphone ? [{ channel: 1, role: 'microphone' as const }] : []), ...(options.systemAudio ? [{ channel: 2, role: 'others' as const }] : [])],
      noVideoFix: `No video was recorded. ${screenFix} Then record again.`,
      warnings: appAudio.note ? [appAudio.note] : [],
      hooks: appAudio.audio ? { finished: () => appAudio.audio?.close() } : undefined,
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
    const writer = new RawTimelineWriter(rec.rawTimeline(entry.dir));
    const a: Active = {
      id: entry.id,
      dir: entry.dir,
      plan,
      window: win,
      file: createWriteStream(rec.video(entry.dir), { flags: 'a' }),
      nextSeq: 0,
      pendingChunks: new Map(),
      mediaStartedAt: null,
      startedAt: Date.now(),
      writer,
      input: null,
      clicks: 0,
      markers: 0,
      warnings: [...(plan.warnings ?? [])],
      media: null,
      ticking: false,
      stopping: null,
      stopped,
      resolveStopped,
    };
    this.active = a;
    if (plan.input) {
      try {
        a.input = await this.startInput({
          ...plan.input,
          onEvent: (e) => {
            if (e.type === 'click') a.clicks++;
            writer.append(e);
          },
          onWarning: (m) => this.warn(a, m),
        });
      } catch (e) {
        this.warn(a, `Click tracking is off for this recording: ${(e as Error).message}`);
      }
    }
    this.pendingGrant = { recorder: win.webContents, streams: plan.streams };
    try {
      await win.loadFile(this.recorderHtml);
      win.webContents.send('rec:start', plan.recorder);
    } catch (err) {
      // End it now, kept as failed with the reason, so the next recording isn't refused as "already running".
      this.warn(a, `The recorder didn't start: ${(err as Error).message}`);
      a.failedToStart = true;
      await this.finish(a, 'auto');
      throw err;
    }
    this.timer = setInterval(() => void this.tick(a), 1000);
    this.onState(this.state());
    return { id: entry.id };
  }

  addMarker(label: string | null): void {
    const a = this.active;
    if (!a) return;
    a.markers++;
    a.writer.append({ type: 'marker', at: Date.now(), label });
    this.onState(this.state());
  }

  async stop(reason: StopReason = 'manual'): Promise<{ id: string } | null> {
    const a = this.active;
    if (!a) return null;
    a.stopping ??= (async () => {
      await a.plan.hooks?.stopping?.().catch(() => {});
      a.window.webContents.send('rec:stop');
      const timeout = new Promise<number>((r) => setTimeout(() => r(-2), 10_000));
      await Promise.race([a.stopped, timeout]);
      await this.finish(a, reason);
    })();
    await a.stopping;
    return { id: a.id };
  }

  private async tick(a: Active): Promise<void> {
    if (a.ticking || a.stopping || !a.plan.hooks?.tick) return this.onState(this.state());
    a.ticking = true;
    try {
      const r = await a.plan.hooks.tick();
      if (r.media !== undefined) a.media = r.media;
      if (r.warning) this.warn(a, r.warning);
      if (r.stop && this.active === a) void this.stop('auto');
    } catch {
      // The page is between loads; ask again next second.
    } finally {
      a.ticking = false;
    }
    this.onState(this.state());
  }

  private async finish(a: Active, reason: StopReason): Promise<void> {
    if (this.active !== a) return;
    this.active = null;
    this.pendingGrant = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await a.input?.stop().catch(() => {});
    await a.writer.close();
    await new Promise<void>((r) => a.file.end(() => r()));
    if (!a.window.isDestroyed()) a.window.destroy();
    try {
      a.plan.hooks?.finished?.();
    } catch {
      // closing a tap never blocks finishing the recording
    }
    const started = a.mediaStartedAt ?? a.startedAt;
    await writeRebasedTimeline(a.dir, started, null);
    // No video arrived (capture was refused or failed at once): keep the folder for its warnings, don't process it.
    const gotVideo = a.nextSeq > 0;
    const hasAudio = a.plan.recorder.microphone || a.plan.recorder.sourceAudio;
    // The first minutes tell a dead channel from a quiet one, and keep stopping quick after a long recording.
    const levels = gotVideo && hasAudio ? await channelLevels(rec.video(a.dir), { limitSec: SILENCE_CHECK_SEC }).catch(() => null) : null;
    const silent = levels ? silentChannelWarnings(levels, a.plan.audible) : [];
    await updateSession(a.dir, (s) => {
      s.status = gotVideo ? 'recorded' : 'failed';
      s.media.mediaStartedAt = started;
      s.media.hasAudio = hasAudio;
      s.warnings = [...new Set([...s.warnings, ...a.warnings, ...silent, ...(gotVideo || a.failedToStart ? [] : [a.plan.noVideoFix])])];
    });
    this.onState(this.state());
    if (gotVideo) this.onStopped(a.id, a.dir, reason);
    else this.onFailed(a.id);
  }

  private warn(a: Active, message: string): void {
    if (!a.warnings.includes(message)) a.warnings.push(message);
    this.onState(this.state());
  }

  private wireIpc(): void {
    const own = (e: Electron.IpcMainEvent) => (this.active && e.sender === this.active.window.webContents ? this.active : null);
    ipcMain.on('rec:started', (e, p: { mediaStartedAt: number }) => {
      const a = own(e);
      if (!a) return;
      a.mediaStartedAt = p.mediaStartedAt;
      void updateSession(a.dir, (s) => {
        s.media.mediaStartedAt = p.mediaStartedAt;
      });
      void a.plan.hooks?.started?.().then(
        (w) => w && this.warn(a, w),
        () => undefined,
      );
    });
    ipcMain.on('rec:chunk', (e, p: { seq: number; data: Uint8Array }) => {
      const a = own(e);
      if (!a) return;
      a.pendingChunks.set(p.seq, p.data);
      while (a.pendingChunks.has(a.nextSeq)) {
        a.file.write(Buffer.from(a.pendingChunks.get(a.nextSeq) as Uint8Array));
        a.pendingChunks.delete(a.nextSeq);
        a.nextSeq++;
      }
    });
    ipcMain.on('rec:stopped', (e, p: { lastSeq: number }) => {
      const a = own(e);
      if (!a) return;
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
