// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The fixture meeting: Maya triages a failed build in Teamspace + BuildBoard while Alex watches and asks about timeouts.
// Pure: narration lines, the action script, and a plan (speech times, cursor path, clicks, timeline) built from line durations.
import type { TimelineEvent } from '../../src/core/schemas.ts';

export const FPS = 10;
export const WIDTH = 1280;
export const HEIGHT = 800;

export type Speaker = 'maya' | 'alex';
export type AppId = 'teamspace' | 'buildboard';

export const PEOPLE = {
  maya: { id: 'p-maya', name: 'Maya Chen', voice: 'Samantha', channel: 'left', role: 'me' },
  alex: { id: 'p-alex', name: 'Alex Rivera', voice: 'Daniel', channel: 'right', role: 'them' },
} as const;

export const APP_NAME: Record<AppId, string> = { teamspace: 'Teamspace', buildboard: 'BuildBoard' };

export const WINDOW_TITLE = {
  general: '#general | Northwind Eng',
  alerts: '#build-alerts | Northwind Eng',
  build: 'Build #1842 · web-app · BuildBoard',
} as const;

export const REPLY_TEXT = 'Fixed: build #1842 was OOMKilled (exit code 137). I raised the memory limit to 4096 MB and re-ran it, it is green now.';

export interface Line {
  id: string;
  speaker: Speaker;
  /** Transcript wording (also what Teams writes in the VTT). */
  text: string;
  /** What `say` speaks, when it should differ from the transcript wording. */
  say?: string;
}

export const LINES: readonly Line[] = [
  { id: 'm-hello', speaker: 'maya', text: 'Hi Alex, thanks for jumping on. Can you see my screen okay?' },
  { id: 'a-see', speaker: 'alex', text: 'Yep, I can see it.' },
  { id: 'm-intro', speaker: 'maya', text: "Great. Since you're on call next week, I'll show you how I triage a failed build." },
  { id: 'm-channel', speaker: 'maya', text: 'It always starts with an alert in the build alerts channel.' },
  { id: 'm-alert', speaker: 'maya', text: "Here's this morning's alert from the CI bot. Build 1842 failed on main. I'll click it to open the build." },
  { id: 'm-logs', speaker: 'maya', text: 'This opens the build in BuildBoard. The integration tests job failed, so the first thing I check is the logs.' },
  {
    id: 'm-oom',
    speaker: 'maya',
    text: "And there it is. OOMKilled, exit code 137. Exit code 137 means the container ran out of memory and got killed, so it's not a real test failure.",
    say: "And there it is. O O M killed, exit code 1 37. Exit code 1 37 means the container ran out of memory and got killed, so it's not a real test failure.",
  },
  { id: 'a-timeout', speaker: 'alex', text: "What if it's not memory but a timeout?" },
  { id: 'm-tests', speaker: 'maya', text: "Good question. Then you'd open the Tests tab instead." },
  { id: 'm-flaky', speaker: 'maya', text: 'A timeout shows up here, on the test itself. If the test is flaky, like this one with the Flaky badge, you quarantine it.' },
  { id: 'm-assign', speaker: 'maya', text: 'Otherwise, you assign it to the owning team. The owner is listed right here.' },
  { id: 'a-ok', speaker: 'alex', text: 'Okay, got it.' },
  { id: 'm-settings', speaker: 'maya', text: "But in our case it's memory, so I go to Settings." },
  {
    id: 'm-memory',
    speaker: 'maya',
    text: "The memory limit is 2048, which is too small for this suite. I'll change it to 4096. That's what we use for the integration suite.",
    say: "The memory limit is 20 48, which is too small for this suite. I'll change it to 40 96. That's what we use for the integration suite.",
  },
  { id: 'm-save', speaker: 'maya', text: 'Now Save. You should see the Saved message.' },
  { id: 'm-rerun', speaker: 'maya', text: 'Then re-run the build.', say: 'Then ree-run the build.' },
  { id: 'm-summary', speaker: 'maya', text: "I'll watch it on the Summary tab." },
  {
    id: 'm-rule',
    speaker: 'maya',
    text: "While it runs, my rule of thumb: when a job gets OOMKilled, double the memory limit. Don't just re-run it as is, because it will fail the same way again.",
    say: "While it runs, my rule of thumb: when a job gets O O M killed, double the memory limit. Don't just ree-run it as is, because it will fail the same way again.",
  },
  { id: 'm-passed', speaker: 'maya', text: 'And it passed. Everything is green.' },
  { id: 'm-reply', speaker: 'maya', text: "Last step, I switch back to Teamspace and reply in the channel, so everyone knows it's fixed." },
  { id: 'm-write', speaker: 'maya', text: 'I write what the cause was and what I changed.' },
  { id: 'm-send', speaker: 'maya', text: 'And send.' },
  { id: 'a-thanks', speaker: 'alex', text: "Perfect, that's really clear. Thanks, Maya." },
  { id: 'm-bye', speaker: 'maya', text: 'Anytime. Ping me if you get stuck on call.' },
];

/** Every element the cursor visits. Clicked ones carry the control as the AX hit test would report it. */
export const TARGETS = {
  'ts-channel': { app: 'teamspace', role: 'AXLink', name: '#build-alerts' },
  'ts-alert': { app: 'teamspace', role: 'AXLink', name: 'Build #1842 failed on main' },
  'bb-tab-logs': { app: 'buildboard', role: 'AXRadioButton', name: 'Logs' },
  'bb-log-error': { app: 'buildboard', role: 'AXStaticText', name: null },
  'bb-tab-tests': { app: 'buildboard', role: 'AXRadioButton', name: 'Tests' },
  'bb-flaky': { app: 'buildboard', role: 'AXStaticText', name: 'Flaky' },
  'bb-quarantine': { app: 'buildboard', role: 'AXButton', name: 'Quarantine' },
  'bb-assign': { app: 'buildboard', role: 'AXButton', name: 'Assign to team' },
  'bb-owner': { app: 'buildboard', role: 'AXCell', name: 'Search' },
  'bb-tab-settings': { app: 'buildboard', role: 'AXRadioButton', name: 'Settings' },
  'bb-memory': { app: 'buildboard', role: 'AXTextField', name: 'Memory limit (MB)' },
  'bb-save': { app: 'buildboard', role: 'AXButton', name: 'Save' },
  'bb-rerun': { app: 'buildboard', role: 'AXButton', name: 'Re-run' },
  'bb-tab-summary': { app: 'buildboard', role: 'AXRadioButton', name: 'Summary' },
  'ts-reply': { app: 'teamspace', role: 'AXButton', name: 'Reply' },
  'ts-send': { app: 'teamspace', role: 'AXButton', name: 'Send' },
} as const satisfies Record<string, { app: AppId; role: string; name: string | null }>;
export type TargetId = keyof typeof TARGETS;

export type JobState = 'passed' | 'failed' | 'running' | 'queued' | 'skipped';
export interface Job {
  name: string;
  state: JobState;
  duration: string;
}

/** Everything the scripted screens show at one instant; the page renders it idempotently. */
export interface ScreenState {
  app: AppId;
  clock: string;
  ts: {
    channel: 'general' | 'build-alerts';
    unread: boolean;
    replyOpen: boolean;
    replyText: string;
    caret: boolean;
    sent: boolean;
    sentTime: string;
  };
  bb: {
    tab: 'summary' | 'logs' | 'tests' | 'settings';
    status: 'failed' | 'running' | 'passed';
    attempt: number;
    started: string;
    duration: string;
    jobs: Job[];
    progress: number;
    spin: number;
    memory: string;
    memoryFocus: boolean;
    memorySelected: boolean;
    caret: boolean;
    toast: number;
  };
  cursor: { x: number; y: number };
  ripple: { x: number; y: number; p: number } | null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Positions = Partial<Record<TargetId, Rect>>;

export interface SpokenLine extends Line {
  start: number;
  end: number;
}

export interface PlannedClick {
  id: string;
  t: number;
  target: TargetId;
  x: number;
  y: number;
}

export interface Visit {
  /** Plan time at which the target must be measured (the state just before the cursor arrives). */
  t: number;
  target: TargetId;
  kind: 'click' | 'hover';
}

interface Move {
  t0: number;
  t1: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

interface Patch {
  t: number;
  apply: (s: ScreenState) => void;
}

export interface Plan {
  durationSec: number;
  frames: number;
  lines: SpokenLine[];
  clicks: PlannedClick[];
  visits: Visit[];
  timeline: TimelineEvent[];
  /** When the re-run turned green. */
  passedAt: number;
  patches: Patch[];
  moves: Move[];
  typing: { t0: number; t1: number }[];
  start: { x: number; y: number };
}

/** Wall clock the screens show: 10:17:15 AM at t = 0. */
export const CLOCK_START_SEC = 10 * 3600 + 17 * 60 + 15;

export function clockAt(t: number, withDay = true): string {
  const total = CLOCK_START_SEC + Math.floor(t);
  const h24 = Math.floor(total / 3600) % 24;
  const m = Math.floor(total / 60) % 60;
  const h = h24 % 12 || 12;
  const s = `${h}:${String(m).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
  return withDay ? `Tue Oct 20  ${s}` : s;
}

export function initialState(): ScreenState {
  return {
    app: 'teamspace',
    clock: clockAt(0),
    ts: { channel: 'general', unread: true, replyOpen: false, replyText: '', caret: false, sent: false, sentTime: '' },
    bb: {
      tab: 'summary',
      status: 'failed',
      attempt: 1,
      started: 'Started 10:09 AM',
      duration: '6m 12s',
      jobs: [
        { name: 'lint', state: 'passed', duration: '42s' },
        { name: 'unit-tests', state: 'passed', duration: '2m 10s' },
        { name: 'integration-tests', state: 'failed', duration: '3m 51s' },
        { name: 'deploy-preview', state: 'skipped', duration: '—' },
      ],
      progress: 0,
      spin: 0,
      memory: '2048',
      memoryFocus: false,
      memorySelected: false,
      caret: false,
      toast: 0,
    },
    cursor: { x: 760, y: 430 },
    ripple: null,
  };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The point a click lands on: the target's centre, nudged a little so it doesn't look robotic. */
export function clickPoint(r: Rect, n: number): { x: number; y: number } {
  const dx = ((n * 37) % 7) - 3;
  const dy = ((n * 53) % 5) - 2;
  return { x: Math.round(r.x + r.w / 2 + Math.min(dx, r.w / 4)), y: Math.round(r.y + r.h / 2 + Math.min(dy, r.h / 4)) };
}

interface Builder {
  readonly now: number;
  pause(sec: number): void;
  waitUntil(t: number): void;
  say(id: string): SpokenLine;
  sayAt(id: string): SpokenLine;
  click(target: TargetId, effect: (s: ScreenState) => void, opts?: { move?: number; dwell?: number; effectDelay?: number }): number;
  hover(target: TargetId, opts?: { move?: number }): void;
  key(combo: string, effect?: (s: ScreenState) => void): void;
  type(chars: number, step: (s: ScreenState, k: number) => void, cps: number): { t0: number; t1: number };
  set(t: number, apply: (s: ScreenState) => void): void;
  focus(t: number, app: AppId, title: string): void;
  appAt(): AppId;
}

/**
 * Builds the plan from line durations (seconds) and measured target rectangles.
 * Without positions, cursor points are (0, 0); timing does not depend on positions.
 */
export function buildPlan(durations: Readonly<Record<string, number>>, positions: Positions = {}): Plan {
  const lines: SpokenLine[] = [];
  const clicks: PlannedClick[] = [];
  const visits: Visit[] = [];
  const timeline: TimelineEvent[] = [];
  const patches: Patch[] = [];
  const moves: Move[] = [];
  const typing: { t0: number; t1: number }[] = [];
  const start = initialState().cursor;
  let cursor = { ...start };
  let now = 0;
  let app: AppId = 'teamspace';
  let speechEnd = 0;

  const line = (id: string): Line => {
    const l = LINES.find((x) => x.id === id);
    if (!l) throw new Error(`Unknown line ${id}`);
    return l;
  };
  const dur = (id: string): number => {
    const d = durations[id];
    if (d === undefined || !(d > 0)) throw new Error(`No duration for line ${id}`);
    return d;
  };
  const pointOf = (target: TargetId, n: number) => {
    const r = positions[target];
    return r ? clickPoint(r, n) : { x: 0, y: 0 };
  };
  const moveTo = (to: { x: number; y: number }, seconds: number) => {
    moves.push({ t0: now, t1: now + seconds, from: cursor, to });
    cursor = to;
    now += seconds;
  };

  const b: Builder = {
    get now() {
      return now;
    },
    pause(sec) {
      now += sec;
    },
    waitUntil(t) {
      now = Math.max(now, t);
    },
    sayAt(id) {
      const startAt = Math.max(now, speechEnd + 0.15);
      const l: SpokenLine = { ...line(id), start: round3(startAt), end: round3(startAt + dur(id)) };
      lines.push(l);
      speechEnd = l.end;
      return l;
    },
    say(id) {
      const l = b.sayAt(id);
      now = l.end;
      return l;
    },
    click(target, effect, opts = {}) {
      const n = clicks.length + 1;
      visits.push({ t: now, target, kind: 'click' });
      const p = pointOf(target, n);
      moveTo(p, opts.move ?? 0.7);
      // People rest on a target for a moment before clicking, so the frame 0.25 s before shows the pointer on it.
      now += opts.dwell ?? 0.35;
      const t = round3(now);
      const id = `c${n}`;
      const meta = TARGETS[target];
      clicks.push({ id, t, target, x: p.x, y: p.y });
      timeline.push({
        type: 'click',
        t,
        id,
        button: 'left',
        x: p.x,
        y: p.y,
        nx: round3(p.x / WIDTH),
        ny: round3(p.y / HEIGHT),
        count: 1,
        app: APP_NAME[meta.app],
        window: titleFor(meta.app, patchesStateAt(patches, t)),
        url: null,
        control: { role: meta.role, name: meta.name, value: null },
      });
      patches.push({ t: t + (opts.effectDelay ?? 0.12), apply: effect });
      now += 0.3;
      return t;
    },
    hover(target, opts = {}) {
      visits.push({ t: now, target, kind: 'hover' });
      moveTo(pointOf(target, visits.length), opts.move ?? 0.8);
      now += 0.2;
    },
    key(combo, effect) {
      timeline.push({ type: 'key', t: round3(now), combo, app: APP_NAME[app] });
      if (effect) patches.push({ t: now + 0.08, apply: effect });
      now += 0.35;
    },
    type(chars, step, cps) {
      const t0 = now;
      for (let k = 1; k <= chars; k++) {
        const kk = k;
        patches.push({ t: t0 + (k - 0.5) / cps, apply: (s) => step(s, kk) });
      }
      const t1 = t0 + chars / cps;
      typing.push({ t0, t1 });
      timeline.push({ type: 'typing', t: round3(t0), chars, durationSec: round3(t1 - t0), app: APP_NAME[app] });
      now = t1 + 0.2;
      return { t0, t1 };
    },
    set(t, apply) {
      patches.push({ t, apply });
    },
    focus(t, a, title) {
      app = a;
      timeline.push({ type: 'focus', t: round3(t), app: APP_NAME[a], title, url: null });
    },
    appAt() {
      return app;
    },
  };

  const passedAt = script(b);
  const durationSec = Math.ceil((Math.max(now, speechEnd) + 1.5) * FPS) / FPS;
  patches.sort((a, c) => a.t - c.t);
  timeline.sort((a, c) => a.t - c.t);
  return { durationSec, frames: Math.round(durationSec * FPS), lines, clicks, visits, timeline, passedAt, patches, moves, typing, start };
}

function titleFor(app: AppId, s: ScreenState): string {
  if (app === 'buildboard') return WINDOW_TITLE.build;
  return s.ts.channel === 'general' ? WINDOW_TITLE.general : WINDOW_TITLE.alerts;
}

function patchesStateAt(patches: readonly Patch[], t: number): ScreenState {
  const s = initialState();
  for (const p of [...patches].sort((a, c) => a.t - c.t)) if (p.t <= t) p.apply(s);
  return s;
}

/** The demonstration itself. Returns the time the re-run passed. */
function script(b: Builder): number {
  b.focus(0, 'teamspace', WINDOW_TITLE.general);
  b.pause(1.2);
  b.say('m-hello');
  b.pause(0.5);
  b.say('a-see');
  b.pause(0.5);
  b.say('m-intro');
  b.pause(0.3);

  let l = b.sayAt('m-channel');
  b.waitUntil(l.start + (l.end - l.start) * 0.5);
  const c1 = b.click('ts-channel', (s) => {
    s.ts.channel = 'build-alerts';
    s.ts.unread = false;
  });
  b.focus(c1 + 0.5, 'teamspace', WINDOW_TITLE.alerts);
  b.waitUntil(l.end + 0.4);

  l = b.sayAt('m-alert');
  b.waitUntil(l.end - 0.8);
  const c2 = b.click('ts-alert', (s) => (s.app = 'buildboard'), { effectDelay: 0.45 });
  b.focus(c2 + 0.8, 'buildboard', WINDOW_TITLE.build);
  b.waitUntil(l.end + 0.9);

  l = b.sayAt('m-logs');
  b.waitUntil(l.end - 0.6);
  b.click('bb-tab-logs', (s) => (s.bb.tab = 'logs'));
  b.waitUntil(l.end + 0.6);

  l = b.sayAt('m-oom');
  b.waitUntil(l.start + 0.6);
  b.hover('bb-log-error', { move: 0.9 });
  b.waitUntil(l.end + 0.7);

  b.say('a-timeout');
  b.pause(0.5);

  l = b.sayAt('m-tests');
  b.waitUntil(l.end - 0.6);
  b.click('bb-tab-tests', (s) => (s.bb.tab = 'tests'));
  b.waitUntil(l.end + 0.5);

  l = b.sayAt('m-flaky');
  b.waitUntil(l.start + (l.end - l.start) * 0.45);
  b.hover('bb-flaky');
  b.waitUntil(l.end - 1.2);
  b.hover('bb-quarantine');
  b.waitUntil(l.end + 0.4);

  l = b.sayAt('m-assign');
  b.waitUntil(l.start + 0.4);
  b.hover('bb-assign');
  b.waitUntil(l.end - 1.4);
  b.hover('bb-owner');
  b.waitUntil(l.end + 0.6);

  b.say('a-ok');
  b.pause(0.5);

  l = b.sayAt('m-settings');
  b.waitUntil(l.end - 0.5);
  b.click('bb-tab-settings', (s) => (s.bb.tab = 'settings'));
  b.waitUntil(l.end + 0.4);

  l = b.sayAt('m-memory');
  b.waitUntil(l.start + (l.end - l.start) * 0.2);
  b.click('bb-memory', (s) => (s.bb.memoryFocus = true));
  b.pause(0.3);
  b.key('Cmd+A', (s) => (s.bb.memorySelected = true));
  b.waitUntil(l.start + (l.end - l.start) * 0.5);
  b.type(
    4,
    (s, k) => {
      s.bb.memory = '4096'.slice(0, k);
      s.bb.memorySelected = false;
    },
    5,
  );
  b.waitUntil(l.end + 0.4);

  l = b.sayAt('m-save');
  b.waitUntil(l.start + 0.2);
  const save = b.click('bb-save', (s) => (s.bb.memoryFocus = false));
  b.set(save + 0.35, (s) => (s.bb.toast = 1));
  b.set(save + 4.2, (s) => (s.bb.toast = 0));
  b.waitUntil(l.end + 0.5);

  l = b.sayAt('m-rerun');
  b.waitUntil(l.end - 0.5);
  let startedText = '';
  const rerun = b.click('bb-rerun', (s) => {
    s.bb.status = 'running';
    s.bb.attempt = 2;
    s.bb.started = startedText;
    s.bb.duration = '—';
    for (const j of s.bb.jobs) {
      j.state = 'queued';
      j.duration = '—';
    }
  });
  startedText = `Started ${clockAt(rerun, false)}`;
  const r = rerun + 0.12;
  const job = (i: number, state: JobState, duration = '—') => (s: ScreenState) => {
    const j = s.bb.jobs[i];
    if (j) Object.assign(j, { state, duration });
  };
  b.set(r + 0.7, job(0, 'running'));
  b.set(r + 2.0, job(0, 'passed', '40s'));
  b.set(r + 2.0, job(1, 'running'));
  b.set(r + 4.2, job(1, 'passed', '2m 05s'));
  b.set(r + 4.2, job(2, 'running'));
  b.set(r + 11.0, job(2, 'passed', '4m 02s'));
  b.set(r + 11.0, job(3, 'running'));
  const passedAt = round3(r + 12.2);
  b.set(passedAt, (s) => {
    job(3, 'passed', '1m 15s')(s);
    s.bb.status = 'passed';
    s.bb.duration = '8m 02s';
  });
  b.waitUntil(l.end + 0.3);

  l = b.sayAt('m-summary');
  b.waitUntil(l.end - 0.4);
  b.click('bb-tab-summary', (s) => (s.bb.tab = 'summary'));
  b.waitUntil(l.end + 0.5);

  b.say('m-rule');
  b.waitUntil(passedAt + 0.6);
  b.say('m-passed');
  b.pause(0.6);

  l = b.sayAt('m-reply');
  b.waitUntil(l.start + (l.end - l.start) * 0.3);
  const tab = b.now;
  b.key('Cmd+Tab', (s) => (s.app = 'teamspace'));
  b.focus(tab + 0.4, 'teamspace', WINDOW_TITLE.alerts);
  b.waitUntil(l.end - 0.7);
  b.click('ts-reply', (s) => (s.ts.replyOpen = true));
  b.waitUntil(l.end + 0.3);

  l = b.sayAt('m-write');
  const typed = b.type(REPLY_TEXT.length, (s, k) => (s.ts.replyText = REPLY_TEXT.slice(0, k)), 16);
  b.waitUntil(Math.max(l.end, typed.t1) + 0.5);

  l = b.sayAt('m-send');
  b.click(
    'ts-send',
    (s) => {
      s.ts.sent = true;
      s.ts.replyOpen = false;
      s.ts.replyText = '';
    },
    { move: 0.6 },
  );
  const sentAt = b.now;
  b.set(0, (s) => (s.ts.sentTime = clockAt(sentAt, false)));
  b.waitUntil(l.end + 0.8);

  b.say('a-thanks');
  b.pause(0.4);
  b.say('m-bye');
  return passedAt;
}

const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/** The screen at time t: discrete patches plus the continuous cursor, ripple, spinner, caret and progress. */
export function stateAt(plan: Plan, t: number): ScreenState {
  const s = initialState();
  for (const p of plan.patches) {
    if (p.t > t) break;
    p.apply(s);
  }
  s.clock = clockAt(t);

  let pos = plan.start;
  for (const m of plan.moves) {
    if (t >= m.t1) pos = m.to;
    else if (t >= m.t0) {
      const p = ease((t - m.t0) / (m.t1 - m.t0));
      const dx = m.to.x - m.from.x;
      const dy = m.to.y - m.from.y;
      const bow = Math.sin(Math.PI * p) * 0.06;
      pos = { x: m.from.x + dx * p - dy * bow, y: m.from.y + dy * p + dx * bow };
      break;
    } else break;
  }
  s.cursor = { x: Math.round(pos.x), y: Math.round(pos.y) };

  s.ripple = null;
  for (const c of plan.clicks) {
    if (t >= c.t && t < c.t + 0.5) s.ripple = { x: c.x, y: c.y, p: Math.round(((t - c.t) / 0.5) * 100) / 100 };
  }

  const typingNow = plan.typing.some((r) => t >= r.t0 - 0.05 && t <= r.t1 + 0.4);
  const blink = typingNow || Math.floor(t * 2) % 2 === 0;
  s.bb.caret = s.bb.memoryFocus && !s.bb.memorySelected && blink;
  s.ts.caret = s.ts.replyOpen && blink;

  if (s.bb.status === 'running') {
    s.bb.spin = Math.round((t * 360) % 360);
    const rerun = plan.clicks.find((c) => c.target === 'bb-rerun');
    if (rerun) s.bb.progress = Math.max(0, Math.min(1, (t - (rerun.t + 4.3)) / 6.8));
  } else {
    s.bb.progress = s.bb.status === 'passed' ? 1 : 0;
  }
  return s;
}
