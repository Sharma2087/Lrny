// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Live input capture: clicks (with the window and control they hit), focus changes, shortcuts, typing and scrolls.
// Plain typing is kept only as a character count per burst: keycodes are classified and dropped, never stored.
// Every failure becomes a warning; the recording itself never breaks because of input capture.
import type { Control, DisplayInfo, RawTimelineEvent } from '../../core/schemas.ts';
import { keyAction } from './keys.ts';
import { clean, clip } from './roles.ts';
import {
  systemClock,
  toWarning,
  type CaptureWarning,
  type Clock,
  type ControlProbe,
  type InputHook,
  type KeyInput,
  type MouseButton,
  type MouseInput,
  type WheelInput,
  type WindowInfo,
  type WindowProbe,
} from './types.ts';

export interface CaptureTiming {
  /** The window a click landed in is read this long after the press. */
  windowDelayMs: number;
  windowBudgetMs: number;
  /** Hard budget for the clicked-control lookup; past it the click is kept with control null. */
  controlBudgetMs: number;
  focusPollMs: number;
  /** A typing burst ends after this much idle time (or at a click, shortcut or focus change). */
  typingIdleMs: number;
  /** At most one scroll event per window of this length. */
  scrollWindowMs: number;
  /** Presses of a double/triple click within this time fold into one click with count 2/3 (0 = never fold). */
  doubleClickMs: number;
  doubleClickSlop: number;
}

export const DEFAULT_TIMING: CaptureTiming = {
  windowDelayMs: 80,
  windowBudgetMs: 1500,
  controlBudgetMs: 300,
  focusPollMs: 500,
  typingIdleMs: 1500,
  scrollWindowMs: 500,
  doubleClickMs: 500,
  doubleClickSlop: 6,
};

export interface OwnWindowQuery {
  pid: number | null;
  /** Point in global screen points (after toPoint), when the question is about a point. */
  x: number | null;
  y: number | null;
}

export interface InputCaptureOptions {
  /** Record clicks ("click tracking" toggle). */
  clicks: boolean;
  /** Look up the clicked control. */
  controls: boolean;
  /** Include field text (first 200 characters, never password fields). */
  fieldText: boolean;
  /** The recorded display, for nx/ny. */
  display: DisplayInfo | null;
  platform?: NodeJS.Platform;
  /** Input in windows of these processes is ignored. Default: this process. */
  ownPids?: readonly number[];
  /** Extra own-window test, e.g. "is this point inside one of our visible windows". */
  isOwnWindow?: (q: OwnWindowQuery) => boolean;
  /** Our own global shortcuts (e.g. "Cmd+Shift+R"), never recorded. */
  ignoreCombos?: readonly string[];
  /** Hook coordinates → global screen points (Windows: physical pixels → DIP, e.g. screen.screenToDipPoint). */
  toPoint?: (x: number, y: number) => { x: number; y: number };
  /** Clicks outside the recorded display: dropped (default) or kept with nx/ny clamped. */
  offDisplay?: 'drop' | 'keep';
  timing?: Partial<CaptureTiming>;
}

export interface InputCaptureDeps {
  hook: InputHook | null;
  windows: WindowProbe | null;
  controls: ControlProbe | null;
  clock?: Clock;
}

export interface InputCaptureCallbacks {
  onEvent(event: RawTimelineEvent): void;
  onWarning?(warning: CaptureWarning): void;
}

export interface CaptureStats {
  clicks: number;
  keys: number;
  typing: number;
  scrolls: number;
  focus: number;
  markers: number;
  controlTimeouts: number;
  windowTimeouts: number;
  ignoredOwn: number;
  offDisplay: number;
}

interface PendingClick {
  at: number;
  button: MouseButton;
  x: number;
  y: number;
  nx: number;
  ny: number;
  count: number;
  /** undefined while the lookup is running. */
  window: WindowInfo | null | undefined;
  control: Control | null | undefined;
  holdUntil: number;
  dropped: boolean;
}

interface TypingBurst {
  at: number;
  last: number;
  chars: number;
  app: string | null;
}

interface ScrollWindow {
  at: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  app: string | null;
}

export class InputCapture {
  #hook: InputHook | null;
  #windows: WindowProbe | null;
  #controls: ControlProbe | null;
  #clock: Clock;
  #opts: InputCaptureOptions;
  #timing: CaptureTiming;
  #cb: InputCaptureCallbacks;
  #platform: NodeJS.Platform;
  #ownPids: Set<number>;
  #ignoreCombos: Set<string>;

  #running = false;
  #stopping: Promise<void> | null = null;
  #timers = new Set<unknown>();
  #warned = new Set<string>();
  #stats: CaptureStats = { clicks: 0, keys: 0, typing: 0, scrolls: 0, focus: 0, markers: 0, controlTimeouts: 0, windowTimeouts: 0, ignoredOwn: 0, offDisplay: 0 };

  #pending: PendingClick[] = [];
  #idle: (() => void)[] = [];
  #clickSeq = 0;
  #flushAll = false;

  #typing: TypingBurst | null = null;
  #typingTimer: unknown = null;
  #scroll: ScrollWindow | null = null;
  #scrollTimer: unknown = null;

  #polling = false;
  /** Latest polled window, ours included. */
  #current: WindowInfo | null = null;
  /** Latest polled window that is not ours. */
  #other: WindowInfo | null = null;
  #lastFocusKey: string | null = null;

  constructor(deps: InputCaptureDeps, options: InputCaptureOptions, callbacks: InputCaptureCallbacks) {
    this.#hook = deps.hook;
    this.#windows = deps.windows;
    this.#controls = deps.controls;
    this.#clock = deps.clock ?? systemClock;
    this.#opts = options;
    this.#timing = { ...DEFAULT_TIMING, ...options.timing };
    this.#cb = callbacks;
    this.#platform = options.platform ?? process.platform;
    this.#ownPids = new Set(options.ownPids ?? [process.pid]);
    this.#ignoreCombos = new Set(options.ignoreCombos ?? []);
  }

  get running(): boolean {
    return this.#running;
  }

  get stats(): Readonly<CaptureStats> {
    return { ...this.#stats };
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#polling = false; // a poll that hung in an earlier run must not block this one
    if (this.#hook) {
      try {
        this.#hook.start({
          mouseDown: (e) => this.#guard(() => this.#mouseDown(e)),
          mouseUp: () => {},
          keyDown: (e) => this.#guard(() => this.#keyDown(e)),
          wheel: (e) => this.#guard(() => this.#wheel(e)),
        });
      } catch (err) {
        this.#warn(toWarning(err, 'input-hook', 'Clicks and shortcuts are not being recorded'));
      }
    }
    if (this.#windows) this.#schedulePoll(0);
  }

  /** Stops listening, ends the open typing burst and scroll window, and waits for pending click lookups. */
  stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    if (!this.#running) return Promise.resolve();
    this.#running = false;
    this.#stopping = (async () => {
      try {
        this.#hook?.stop();
      } catch (err) {
        this.#warn(toWarning(err, 'input-hook-stop', 'The input hook did not stop cleanly'));
      }
      this.#endTyping();
      this.#flushScroll();
      this.#flushAll = true;
      this.#flush();
      if (this.#pending.length) await new Promise<void>((resolve) => this.#idle.push(resolve));
      for (const t of this.#timers) this.#clock.clearTimeout(t);
      this.#timers.clear();
      this.#flushAll = false;
    })().finally(() => {
      this.#stopping = null;
    });
    return this.#stopping;
  }

  /** A marker (Cmd/Ctrl+Shift+M) at the current time. */
  addMarker(label: string | null = null): void {
    if (!this.#running) return;
    this.#stats.markers++;
    this.#emit({ type: 'marker', at: this.#clock.now(), label: clean(label) });
  }

  // -------------------------------------------------------------------------
  // Clicks
  // -------------------------------------------------------------------------

  #mouseDown(e: MouseInput): void {
    if (!this.#running) return;
    this.#endTyping();
    if (!this.#opts.clicks || !e.button) return;
    const at = this.#clock.now();
    const p = this.#point(e.x, e.y);
    if (this.#isOwn({ pid: null, x: p.x, y: p.y })) {
      this.#stats.ignoredOwn++;
      return;
    }
    const norm = this.#normalise(p.x, p.y);
    if (!norm.inside) {
      this.#stats.offDisplay++;
      const drop = (this.#opts.offDisplay ?? 'drop') === 'drop';
      this.#warn({
        code: 'off-display',
        message: drop ? 'Clicks on other displays are not recorded, because the video only shows the recorded display.' : 'Some clicks landed outside the recorded display.',
        fix: 'Record the display you work on, or move the windows you use onto it.',
      });
      if (drop) return;
    }
    const t = this.#timing;
    const last = this.#pending[this.#pending.length - 1];
    if (e.clicks >= 2 && t.doubleClickMs > 0 && last && !last.dropped && last.button === e.button && at - last.at <= t.doubleClickMs && Math.hypot(last.x - p.x, last.y - p.y) <= t.doubleClickSlop) {
      last.count = Math.max(last.count, e.clicks);
      return;
    }
    const wantControl = this.#opts.controls && this.#controls !== null;
    const click: PendingClick = {
      at,
      button: e.button,
      x: p.x,
      y: p.y,
      nx: norm.nx,
      ny: norm.ny,
      count: Math.max(1, e.clicks || 1),
      window: this.#windows ? undefined : null,
      control: wantControl ? undefined : null,
      holdUntil: at + t.doubleClickMs,
      dropped: false,
    };
    this.#pending.push(click);
    // The hit test uses the raw hook point (UIA wants physical pixels; AX uses the same points as the hook).
    if (wantControl) this.#lookupControl(click, e.x, e.y);
    if (this.#windows) this.#after(t.windowDelayMs, () => void this.#lookupWindow(click));
    if (t.doubleClickMs > 0) this.#after(t.doubleClickMs, () => this.#flush());
    else this.#flush();
  }

  #lookupControl(click: PendingClick, x: number, y: number): void {
    const probe = this.#controls as ControlProbe;
    let settled = false;
    const settle = (c: Control | null) => {
      if (settled) return;
      settled = true;
      click.control = c;
      this.#flush();
    };
    const timer = this.#after(this.#timing.controlBudgetMs, () => {
      if (!settled) this.#stats.controlTimeouts++;
      settle(null);
    });
    let lookup: Promise<Control | null>;
    try {
      lookup = probe.hitTest(x, y, { fieldText: this.#opts.fieldText });
    } catch (err) {
      lookup = Promise.reject(err);
    }
    lookup.then(
      (c) => {
        this.#cancel(timer);
        settle(this.#sanitize(c));
      },
      (err: unknown) => {
        this.#cancel(timer);
        this.#warn(toWarning(err, 'control', 'Clicked controls are not being recorded'));
        settle(null);
      },
    );
  }

  async #lookupWindow(click: PendingClick): Promise<void> {
    const w = this.#windows ? await this.#withBudget(this.#windows.active(), this.#timing.windowBudgetMs) : null;
    click.window = w;
    if (w && this.#isOwn({ pid: w.pid, x: null, y: null })) {
      click.dropped = true;
      this.#stats.ignoredOwn++;
    }
    this.#flush();
  }

  /** Emits resolved clicks in press order; ids are assigned at emit time, so they have no gaps. */
  #flush(): void {
    const now = this.#clock.now();
    while (this.#pending.length) {
      const head = this.#pending[0] as PendingClick;
      if (head.window === undefined || head.control === undefined) break;
      if (!this.#flushAll && now < head.holdUntil) break;
      this.#pending.shift();
      if (head.dropped) continue;
      const w = head.window ?? this.#other;
      this.#stats.clicks++;
      this.#emit({
        type: 'click',
        at: head.at,
        id: `c${++this.#clickSeq}`,
        button: head.button,
        x: round(head.x, 2),
        y: round(head.y, 2),
        nx: head.nx,
        ny: head.ny,
        count: head.count,
        app: w?.app ?? null,
        window: w?.title ?? null,
        url: w?.url ?? null,
        control: head.control,
      });
    }
    if (!this.#pending.length && this.#idle.length) {
      const idle = this.#idle;
      this.#idle = [];
      for (const resolve of idle) resolve();
    }
  }

  #sanitize(c: Control | null): Control | null {
    if (!c) return null;
    const role = clean(c.role, 60);
    const name = clean(c.name);
    const value = this.#opts.fieldText ? clip(c.value) : null;
    return role === null && name === null && value === null ? null : { role, name, value };
  }

  // -------------------------------------------------------------------------
  // Keys and typing
  // -------------------------------------------------------------------------

  #keyDown(e: KeyInput): void {
    if (!this.#running || this.#ownFocused()) return;
    const action = keyAction(e, this.#platform);
    if (action.kind === 'char') return this.#typeChar();
    if (action.kind !== 'shortcut' || this.#ignoreCombos.has(action.combo)) return;
    this.#endTyping();
    this.#stats.keys++;
    this.#emit({ type: 'key', at: this.#clock.now(), combo: action.combo, app: this.#other?.app ?? null });
  }

  #typeChar(): void {
    const now = this.#clock.now();
    this.#typing ??= { at: now, last: now, chars: 0, app: this.#other?.app ?? null };
    this.#typing.chars++;
    this.#typing.last = now;
    this.#cancel(this.#typingTimer);
    this.#typingTimer = this.#after(this.#timing.typingIdleMs, () => this.#endTyping());
  }

  #endTyping(): void {
    const t = this.#typing;
    this.#typing = null;
    this.#cancel(this.#typingTimer);
    this.#typingTimer = null;
    if (!t || t.chars <= 0) return;
    this.#stats.typing++;
    this.#emit({ type: 'typing', at: t.at, chars: t.chars, durationSec: round((t.last - t.at) / 1000, 2), app: t.app });
  }

  // -------------------------------------------------------------------------
  // Scrolls
  // -------------------------------------------------------------------------

  #wheel(e: WheelInput): void {
    if (!this.#running) return;
    const p = this.#point(e.x, e.y);
    if (this.#isOwn({ pid: null, x: p.x, y: p.y })) return;
    if (!this.#scroll) {
      this.#scroll = { at: this.#clock.now(), x: p.x, y: p.y, dx: 0, dy: 0, app: this.#other?.app ?? null };
      this.#scrollTimer = this.#after(this.#timing.scrollWindowMs, () => this.#flushScroll());
    }
    this.#scroll.dx += e.dx;
    this.#scroll.dy += e.dy;
  }

  #flushScroll(): void {
    const s = this.#scroll;
    this.#scroll = null;
    this.#cancel(this.#scrollTimer);
    this.#scrollTimer = null;
    if (!s || (s.dx === 0 && s.dy === 0)) return;
    this.#stats.scrolls++;
    this.#emit({ type: 'scroll', at: s.at, x: round(s.x, 2), y: round(s.y, 2), dx: round(s.dx, 2), dy: round(s.dy, 2), app: s.app });
  }

  // -------------------------------------------------------------------------
  // Focus
  // -------------------------------------------------------------------------

  #schedulePoll(ms: number): void {
    this.#after(ms, () => {
      if (!this.#running) return;
      void this.#poll();
      this.#schedulePoll(this.#timing.focusPollMs);
    });
  }

  async #poll(): Promise<void> {
    if (this.#polling || !this.#windows) return;
    this.#polling = true;
    const at = this.#clock.now();
    let w: WindowInfo | null;
    try {
      w = await this.#withBudget(this.#windows.active(), this.#timing.windowBudgetMs);
    } finally {
      this.#polling = false;
    }
    if (!this.#running || !w) return;
    this.#current = w;
    if (this.#isOwn({ pid: w.pid, x: null, y: null })) return;
    this.#other = w;
    const key = JSON.stringify([w.app, w.title, w.url]);
    if (key === this.#lastFocusKey) return;
    this.#lastFocusKey = key;
    this.#endTyping();
    this.#stats.focus++;
    this.#emit({ type: 'focus', at, app: w.app, title: w.title, url: w.url });
    if (w.pid !== null && this.#opts.controls) {
      try {
        this.#controls?.prepare?.(w.pid);
      } catch {
        // only a hint
      }
    }
  }

  #ownFocused(): boolean {
    const c = this.#current;
    return c !== null && this.#isOwn({ pid: c.pid, x: null, y: null });
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  #isOwn(q: OwnWindowQuery): boolean {
    if (q.pid !== null && this.#ownPids.has(q.pid)) return true;
    if (!this.#opts.isOwnWindow) return false;
    try {
      return this.#opts.isOwnWindow(q);
    } catch {
      return false;
    }
  }

  #point(x: number, y: number): { x: number; y: number } {
    if (!this.#opts.toPoint) return { x, y };
    try {
      return this.#opts.toPoint(x, y);
    } catch {
      return { x, y };
    }
  }

  #normalise(x: number, y: number): { nx: number; ny: number; inside: boolean } {
    const d = this.#opts.display;
    if (!d || !(d.width > 0) || !(d.height > 0)) return { nx: 0, ny: 0, inside: true };
    const fx = (x - d.x) / d.width;
    const fy = (y - d.y) / d.height;
    const inside = fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1;
    return { nx: round(clamp01(fx), 4), ny: round(clamp01(fy), 4), inside };
  }

  /** Resolves null when the budget runs out or the probe fails (with a warning). */
  #withBudget<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      let done = false;
      const timer = this.#after(ms, () => {
        if (done) return;
        done = true;
        this.#stats.windowTimeouts++;
        resolve(null);
      });
      promise.then(
        (v) => {
          if (done) return;
          done = true;
          this.#cancel(timer);
          resolve(v);
        },
        (err: unknown) => {
          if (done) return;
          done = true;
          this.#cancel(timer);
          this.#warn(toWarning(err, 'window-probe', 'The active window could not be read'));
          resolve(null);
        },
      );
    });
  }

  #emit(event: RawTimelineEvent): void {
    try {
      this.#cb.onEvent(event);
    } catch (err) {
      this.#warn(toWarning(err, 'timeline-write', 'An input event could not be saved'));
    }
  }

  #warn(w: CaptureWarning): void {
    if (this.#warned.has(w.code)) return;
    this.#warned.add(w.code);
    try {
      this.#cb.onWarning?.(w);
    } catch {
      // a broken warning sink must not break capture
    }
  }

  #guard(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.#warn(toWarning(err, 'capture-internal', 'Some input could not be recorded'));
    }
  }

  #after(ms: number, fn: () => void): unknown {
    const handle: unknown = this.#clock.setTimeout(() => {
      this.#timers.delete(handle);
      fn();
    }, ms);
    this.#timers.add(handle);
    return handle;
  }

  #cancel(handle: unknown): void {
    if (handle == null) return;
    this.#clock.clearTimeout(handle);
    this.#timers.delete(handle);
  }
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}
