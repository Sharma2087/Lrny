// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What a live check does. Each scenario drives the real app API (against the runner's target window, or for a link
// against a local page) and records what it found. To add one, write a function and list it in SCENARIOS; the runner
// needs no change.
import { app, powerMonitor, screen } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRecording, readSession, recordingDir } from '../../core/library.ts';
import { channelLevels, measureDuration, runFfmpeg, SILENCE_DB } from '../../core/media/ffmpeg.ts';
import { rec } from '../../core/paths.ts';
import type { TimelineEvent } from '../../core/schemas.ts';
import type { VLApi } from '../../shared/api.ts';
import { createWindowProbe } from '../capture/windows.ts';
import { appIsPlayingSound, soundingProcesses } from './audio-output.ts';
import { movePointer, postClick } from './clicks.ts';
import { LINK_PAGE_TITLE, QUIET_FROM_SEC, QUIET_TO_SEC, serveLinkSite } from './link-site.ts';
import { sampleFrame } from './media.ts';
import { TARGET_TITLE, type ScenarioOptions, type TargetApi } from './protocol.ts';

export interface ScenarioContext {
  api: Omit<VLApi, 'platform' | 'on' | 'pathForFile'>;
  target: TargetApi;
  jobDir: string;
  library: string;
  options: ScenarioOptions;
  /** A requirement: failing it fails the run. */
  check(name: string, ok: boolean, detail?: unknown): void;
  /** An observation with no pass or fail. */
  note(name: string, detail: unknown): void;
}

export type Scenario = (ctx: ScenarioContext) => Promise<void>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, timeoutMs: number, poll: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await poll();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await wait(200);
  }
}

interface Live {
  id: string;
  dir: string;
  /** Seconds since the video's first frame. */
  now(): number;
}

async function startRecording(ctx: ScenarioContext, title: string, defaults: Required<ScenarioOptions>): Promise<Live> {
  const options = { ...defaults, ...ctx.options };
  const permissions = await ctx.api.getPermissions();
  ctx.note('permissions', permissions);
  ctx.check('Screen Recording is allowed', permissions.screen === 'granted', permissions.screen);
  if (permissions.screen !== 'granted') throw new Error('Screen Recording is not allowed for Electron.');

  const sources = await ctx.api.getCaptureSources();
  const source = sources.find((s) => s.name === TARGET_TITLE);
  ctx.check('the target window is offered as a source', Boolean(source), `${sources.length} sources`);
  if (!source) throw new Error('The target window is not in the source list.');

  const { id } = await ctx.api.startRecording({
    sourceId: source.id,
    project: null,
    title,
    notes: 'Automated live check.',
    microphone: options.microphone,
    systemAudio: options.systemAudio,
    clicks: options.clicks,
    controls: options.clicks,
    fieldText: false,
    meetingConsent: options.systemAudio,
  });
  const dir = recordingDir(ctx.library, id);
  const startedAt = await until('the first video frame', 20_000, async () => {
    const session = await readSession(dir);
    if (session.status === 'failed') throw new Error(`The recording failed: ${session.warnings.join(' ')}`);
    return session.media.mediaStartedAt;
  });
  return { id, dir, now: () => (Date.now() - startedAt) / 1000 };
}

async function stopRecording(ctx: ScenarioContext, live: Live): Promise<void> {
  ctx.note('live warnings', (await ctx.api.getRecordingState()).warnings);
  await ctx.api.stopRecording();
  const session = await readSession(live.dir);
  ctx.check('the recording finished', session.status === 'recorded', session.status);
  ctx.note('session warnings', session.warnings);
}

/** Processing starts by itself when a recording stops; a capture-only check stops it before any model call. */
async function cancelAutoProcessing(ctx: ScenarioContext, id: string): Promise<void> {
  const saved = await readSession(recordingDir(ctx.library,id));
  if (saved.media.hasAudio && !saved.transcript) {
    const { speechReadiness } = await import('../../shared/speech.ts');
    if (!speechReadiness(await ctx.api.getSettings(), await ctx.api.getSpeechModels()).ready) {
      ctx.check('missing speech model holds processing', !(await ctx.api.getProcessing(id))?.running, {});
      return;
    }
  }
  await until('processing to start', 20_000, async () => ctx.api.getProcessing(id));
  await ctx.api.cancelProcessing(id);
  await until('processing to stop', 20_000, async () => !(await ctx.api.getProcessing(id))?.running);
}

async function checkVideo(ctx: ScenarioContext, dir: string, expectedSec: number): Promise<void> {
  const seconds = await measureDuration(rec.video(dir));
  ctx.check('the video is as long as the recording', seconds !== null && Math.abs(seconds - expectedSec) < 3, { seconds, expectedSec });
}

/** Left = microphone, right = system audio. */
async function checkAudio(ctx: ScenarioContext, live: Live, want: { microphone: boolean; systemAudio: boolean }): Promise<void> {
  const levels = await channelLevels(rec.video(live.dir));
  ctx.note('audio levels', levels);
  const heard = (channel: number) => {
    const rms = levels.find((l) => l.channel === channel)?.rmsDb ?? null;
    return rms !== null && rms > SILENCE_DB;
  };
  if (want.microphone) ctx.note('microphone channel has sound', heard(1));
  if (want.systemAudio) ctx.check('other people’s audio was captured (right channel)', heard(2), levels.find((l) => l.channel === 2)?.rmsDb ?? 'silent');
}

const PAUSE_SEC = 2;

/** Clicks each button with real OS events, only while the person has paused and the target is in front. */
async function clickButtons(ctx: ScenarioContext): Promise<number> {
  const paused = await until('a pause in mouse and keyboard use', 45_000, async () => powerMonitor.getSystemIdleTime() >= PAUSE_SEC).catch(() => false);
  if (!paused) {
    ctx.note('clicks skipped', 'The mouse and keyboard stayed busy.');
    return 0;
  }
  await ctx.target.focus();
  await wait(500);
  const front = await createWindowProbe().active();
  ctx.check('the target window is in front before clicking', front?.title === TARGET_TITLE, front?.title ?? 'unknown');
  if (front?.title !== TARGET_TITLE) return 0;
  const buttons = await ctx.target.buttons();
  const home = screen.getCursorScreenPoint();
  for (const b of buttons) {
    postClick(b);
    await wait(1200);
  }
  movePointer(home);
  ctx.check('the page received every click', (await ctx.target.clicked()).length === buttons.length, await ctx.target.clicked());
  return buttons.length;
}

async function checkClicks(ctx: ScenarioContext, live: Live, posted: number): Promise<void> {
  const lines = (await readFile(rec.timeline(live.dir), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const clicks = lines.map((l) => JSON.parse(l) as TimelineEvent).filter((e) => e.type === 'click');
  ctx.note('logged clicks', clicks);
  ctx.check('every click is in the timeline', clicks.length === posted, `${clicks.length} of ${posted}`);
  if (posted) ctx.note('clicks with a named control', clicks.filter((c) => c.control?.name).length);
}

/** About 40 s of the meeting video. No model calls: audio, video, clicks, and what a covered or minimised window gives. */
const capture: Scenario = async (ctx) => {
  await ctx.target.open({ alwaysOnTop: true, volume: 0.3 });
  const live = await startRecording(ctx, 'Live check: capture', { microphone: true, systemAudio: true, clicks: true });
  await ctx.target.play();
  await wait(5000);
  const clean = live.now();

  const posted = ctx.options.clicks === false ? 0 : await clickButtons(ctx);

  await ctx.target.cover(true);
  await wait(4000);
  const covered = live.now() - 1;
  await ctx.target.cover(false);

  await wait(1500);
  await ctx.target.minimize(true);
  await wait(4000);
  const minimized = live.now() - 1;
  await ctx.target.minimize(false);

  await wait(4000);
  const restored = live.now() - 1;
  const expectedSec = live.now();
  await stopRecording(ctx, live);
  await cancelAutoProcessing(ctx, live.id);
  await ctx.target.close();

  await checkVideo(ctx, live.dir, expectedSec);
  const video = rec.video(live.dir);
  const frame = (name: string, at: number) => sampleFrame(video, at, join(ctx.jobDir, `${name}.png`));
  const before = await frame('frame-clean', clean);
  ctx.note('frame while visible', before);
  ctx.check('the target window was recorded (not black)', before.meanLuma > 8, before.meanLuma);
  const hidden = await frame('frame-covered', covered);
  ctx.note('frame while covered', hidden);
  ctx.note('a covered window keeps recording its own content', hidden.magenta < 0.5 && hidden.meanLuma > 8);
  ctx.note('frame while minimised', await frame('frame-minimized', minimized));
  ctx.note('frame after restore', await frame('frame-restored', restored));

  await checkAudio(ctx, live, { microphone: ctx.options.microphone !== false, systemAudio: ctx.options.systemAudio !== false });
  if (ctx.options.clicks !== false) await checkClicks(ctx, live, posted);
};

/** The whole meeting video played live and recorded as a meeting would be, then the real pipeline (Codex by default). */
const meeting: Scenario = async (ctx) => {
  await ctx.target.open({ alwaysOnTop: false, volume: 0.3 });
  // No microphone: nothing spoken near this Mac should reach the engine's provider during a test.
  const live = await startRecording(ctx, 'Triage a failed build', { microphone: false, systemAudio: true, clicks: false });
  await ctx.target.play();
  await until('the meeting video to end', 180_000, () => ctx.target.ended());
  await wait(1000);
  const expectedSec = live.now();
  await stopRecording(ctx, live);
  await ctx.target.close();
  await checkVideo(ctx, live.dir, expectedSec);
  await checkAudio(ctx, live, { microphone: false, systemAudio: true });

  await until('processing to start', 20_000, async () => ctx.api.getProcessing(live.id));
  const done = await until('processing to finish', 20 * 60_000, async () => {
    const p = await ctx.api.getProcessing(live.id);
    return p && !p.running ? p : null;
  });
  ctx.check('processing finished', !done.error, done.error ?? 'ok');
  ctx.note('usage', done.usage);
  ctx.note('processing warnings', done.warnings);
  ctx.check('it produced a workflow', done.workflows.length > 0, done.workflows);
  ctx.note('library', ctx.library);
};

const CLIP_SEC = 20;
const MEETING_VIDEO = join(app.getAppPath(), 'fixtures', 'out', 'teamspace', 'meeting.webm');

/**
 * A link recorded silently in the background: a local page plays a 20 s cut of the meeting video. Needs no macOS
 * permission (the player's own page is captured), so it also runs without the test runner. No model calls.
 */
const link: Scenario = async (ctx) => {
  const clip = join(ctx.jobDir, 'clip.webm');
  await runFfmpeg(['-y', '-i', MEETING_VIDEO, '-t', String(CLIP_SEC), '-c', 'copy', clip]);
  const site = await serveLinkSite(clip);
  try {
    await ctx.api.openLink(site.url);
    const page = await until('the page’s video', 20_000, async () => {
      const p = await ctx.api.getLinkPage();
      return p.media?.durationSec ? p : null;
    });
    ctx.check('the player found the main video', Math.abs((page.media?.durationSec ?? 0) - CLIP_SEC) < 1, page.media);
    ctx.check('the page title came through', page.title === LINK_PAGE_TITLE, page.title);
    ctx.check('the player starts silent', page.silent === true, { silent: page.silent });
    await wait(600);
    ctx.check('the open page sends nothing to the speakers before recording', appIsPlayingSound() === false, soundingProcesses());

    const { id } = await ctx.api.startLinkRecording({ confirmedUrl: page.url!, title: '', notes: 'Automated live check.', hear: false, hidePlayer: true, fromStart: true, stopAtEnd: true, meetingConsent: true, project: null });
    const dir = recordingDir(ctx.library, id);
    // The page plays at full volume, which only the recording may hear. By the video's position:
    //   1 s – 5 s     silent: the speakers must get nothing;
    //   6 s – 9 s     Listen (the page itself is at 2 % volume here): the probe must see sound, which also proves it can;
    //   9 s – 11.5 s  Silent again;
    //   12 s – 16 s   the player is shown, at full volume again: still nothing on the speakers;
    //   16 s – end    hidden again.
    let aloud = 0;
    let samples = 0;
    let samplesShown = 0;
    let furthest = 0;
    let heard = false;
    let step: 'silent' | 'listening' | 'silent-again' | 'shown' | 'hidden' = 'silent';
    const reported: Record<string, boolean | null> = {};
    const leak = async (where: string, position: number) => {
      aloud++;
      ctx.note(`sound output ${where}`, { at: position, processes: soundingProcesses() });
      await ctx.api.stopRecording();
    };
    const ended = await until('the recording to stop by itself', (CLIP_SEC + 25) * 1000, async () => {
      const state = await ctx.api.getRecordingState();
      const position = state.media?.positionSec ?? 0;
      furthest = Math.max(furthest, position);
      if (!state.active || position <= 1 || state.media?.paused) return !state.active;
      const playing = appIsPlayingSound();
      if (step === 'silent') {
        reported.atStart ??= state.silent;
        if (position < QUIET_FROM_SEC) {
          if (playing !== null) samples++;
          if (playing) await leak('while it played silently', position);
        } else if (position >= QUIET_FROM_SEC + 1) {
          await ctx.api.linkPlayer('listen');
          step = 'listening';
        }
      } else if (step === 'listening') {
        reported.listening ??= state.silent;
        if (playing) heard = true;
        if (position >= 9) {
          await ctx.api.linkPlayer('silent');
          step = 'silent-again';
        }
      } else if (step === 'silent-again') {
        if (position >= QUIET_TO_SEC + 0.5) {
          await ctx.api.linkPlayer('show');
          step = 'shown';
        }
      } else if (step === 'shown') {
        reported.silentAgain ??= state.silent;
        if (playing !== null) samplesShown++;
        if (playing) await leak('after going silent again, with the player shown', position);
        if (position >= 16) {
          await ctx.api.linkPlayer('hide');
          step = 'hidden';
        }
      } else if (playing) {
        await leak('near the end', position);
      }
      return !state.active;
    }).then(
      () => true,
      () => false,
    );
    ctx.check('nothing reached the speakers while it played', samples > 0 && aloud === 0, { samples, aloud });
    ctx.check('Listen put the page on the speakers mid-recording (and the probe can tell)', heard, { step });
    ctx.check('Silent again, with the player shown: nothing on the speakers', samplesShown > 0 && aloud === 0, { samplesShown, aloud });
    ctx.check('the recording state reports the switch', reported.atStart === true && reported.listening === false && reported.silentAgain === true, reported);
    ctx.check('it stopped by itself when the video ended', ended && aloud === 0, { furthest });
    if (!ended) await ctx.api.stopRecording();
    await wait(1200);
    ctx.check('nothing plays once the recording has stopped', appIsPlayingSound() === false, soundingProcesses());
    ctx.check('the player stayed hidden', !(await ctx.api.getLinkPage()).visible);
    const after = await ctx.api.getLinkPage();
    ctx.check('the page is paused after the recording', after.media?.paused === true, after.media);

    const session = await readSession(dir);
    ctx.check('it is saved as a link recording', session.source === 'link' && session.link?.url === site.url, { source: session.source, link: session.link });
    ctx.check('saved video and audio verified', session.status === 'recorded' && session.media.hasAudio && session.audioCheck === 'signal', {status:session.status, audio:session.audioCheck});
    ctx.check('it took the page’s title', session.title === LINK_PAGE_TITLE, session.title);
    ctx.note('session warnings', session.warnings);
    await cancelAutoProcessing(ctx, id);
    await checkVideo(ctx, dir, CLIP_SEC);
    const frame = await sampleFrame(rec.video(dir), 8, join(ctx.jobDir, 'frame-link.png'));
    ctx.check('the page’s picture was recorded (not black)', frame.meanLuma > 8, frame);
    const levels = await channelLevels(rec.video(dir));
    ctx.check('the page’s sound was recorded', (levels[0]?.rmsDb ?? -Infinity) > SILENCE_DB, levels);
  } finally {
    await ctx.api.linkPlayer('close').catch(() => undefined);
    await site.close();
  }
};

/** Exercise genuine utility-process failures and the report, using synthetic data in a disposable profile only. */
const diagnostics: Scenario = async ctx => {
  const settings = await ctx.api.getSettings();
  if (ctx.library !== join(ctx.jobDir, 'lib') || process.env.VL_DATA !== join(ctx.jobDir, 'data') ||
      !settings.localOnly || Object.values(settings.engines).some(c => c.provider !== 'fake')) {
    throw new Error('Requires an isolated job with local-only test engines.');
  }
  const title = 'PRIVATE_DIAGNOSTIC_TEST_MARKER';
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const entry = await createRecording(ctx.library, title + i, { status:'recorded', source:'live', audioLayout:'mixed' });
    await writeFile(rec.video(entry.dir), 'broken webm');
    ids.push(entry.id);
    await ctx.api.processRecording(entry.id);
  }
  ctx.check('additional jobs wait', (await ctx.api.getProcessing(ids[1]!))?.queued === true);
  await ctx.api.cancelProcessing(ids[2]!);
  ctx.check('pending job can be cancelled', !(await ctx.api.getProcessing(ids[2]!))?.running);
  for (const id of ids.slice(0,2)) {
    const state = await until('worker failure', 25_000, async () => {
      const current = await ctx.api.getProcessing(id);
      return current && !current.running ? current : null;
    });
    ctx.check('damaged media failed at prepare', !!state.error && state.stages.some(s => s.stage === 'prepare' && s.status === 'failed'));
  }
  const preview = await ctx.api.previewDiagnostics();
  const rows = JSON.parse(preview).events as {event:string; phase?:string; stage?:string}[];
  ctx.check('report includes both worker exits', rows.filter(r => r.event === 'worker-exit').length === 2);
  ctx.check('report identifies the failed stage', rows.filter(r => r.stage === 'prepare' && r.phase === 'failed').length === 2);
  ctx.check('no recording titles or paths in the report', !preview.includes(title) && !preview.includes(ctx.jobDir) && !preview.includes('recording.webm'));
  ctx.check('sanitized by default, including launch events', JSON.parse(preview).detail === 'sanitized' &&
    !/"(fingerprint|os|arch|platform|at|cores|ramMiB|diskFreeMiB|workingSetMiB)":/.test(preview));
  const detailed = await ctx.api.previewDiagnostics('detailed');
  ctx.check('explicit details include system context without recording names', !!JSON.parse(detailed).build?.fingerprint &&
    !detailed.includes(title) && !detailed.includes(ctx.jobDir));
};

export const SCENARIOS: Record<string, Scenario> = { capture, meeting, link, diagnostics };
