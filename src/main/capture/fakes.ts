// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// In-memory fakes for the capture interfaces: a manual clock, a scriptable input hook, window and control probes.
import type { Control } from '../../core/schemas.ts';
import { keycodeOf } from './keys.ts';
import type { Clock, ControlProbe, HitTestOptions, InputHandlers, InputHook, KeyInput, MouseButton, WindowInfo, WindowProbe } from './types.ts';

/** Lets pending promise callbacks run (several macrotask turns). */
export async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

export class FakeClock implements Clock {
  #now: number;
  #seq = 0;
  #timers = new Map<number, { at: number; fn: () => void }>();

  constructor(start = 1_700_000_000_000) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.#seq;
    this.#timers.set(id, { at: this.#now + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  get pendingTimers(): number {
    return this.#timers.size;
  }

  /** Moves time forward, running due timers in order and letting promises settle between them. */
  async advance(ms: number): Promise<void> {
    const end = this.#now + ms;
    await settle();
    for (;;) {
      let nextId = -1;
      let next: { at: number; fn: () => void } | null = null;
      for (const [id, t] of this.#timers) {
        if (t.at > end) continue;
        if (!next || t.at < next.at || (t.at === next.at && id < nextId)) {
          next = t;
          nextId = id;
        }
      }
      if (!next) break;
      this.#timers.delete(nextId);
      this.#now = Math.max(this.#now, next.at);
      next.fn();
      await settle();
    }
    this.#now = end;
    await settle();
  }
}

export class FakeInputHook implements InputHook {
  handlers: InputHandlers | null = null;
  startError: Error | null = null;
  starts = 0;
  stops = 0;

  start(handlers: InputHandlers): void {
    this.starts++;
    if (this.startError) throw this.startError;
    this.handlers = handlers;
  }

  stop(): void {
    this.stops++;
    this.handlers = null;
  }

  click(x: number, y: number, options: { button?: MouseButton | null; clicks?: number } = {}): void {
    const e = { button: options.button === undefined ? 'left' : options.button, x, y, clicks: options.clicks ?? 1 };
    this.handlers?.mouseDown(e);
    this.handlers?.mouseUp(e);
  }

  key(keycode: number, mods: Partial<Omit<KeyInput, 'keycode'>> = {}): void {
    this.handlers?.keyDown({ keycode, meta: false, ctrl: false, alt: false, shift: false, ...mods });
  }

  /** Presses the key for each character (uppercase letters with Shift), as a keyboard would. */
  type(text: string): void {
    for (const ch of text) this.key(keycodeOf(ch === ' ' ? 'Space' : ch), { shift: ch !== ch.toLowerCase() });
  }

  /** A shortcut such as "Cmd+Shift+S" (Cmd/Win/Super = meta). */
  shortcut(combo: string): void {
    const parts = combo.split('+');
    const key = parts.pop() as string;
    const has = (...names: string[]) => parts.some((p) => names.includes(p));
    this.key(keycodeOf(key), { meta: has('Cmd', 'Win', 'Super', 'Meta'), ctrl: has('Ctrl'), alt: has('Alt'), shift: has('Shift') });
  }

  wheel(x: number, y: number, dx: number, dy: number): void {
    this.handlers?.wheel({ x, y, dx, dy });
  }
}

export interface FakeProbeTiming {
  clock?: Clock;
  delayMs?: number;
  /** Never resolves (a hung app). */
  hang?: boolean;
}

export class FakeWindowProbe implements WindowProbe {
  current: WindowInfo | null;
  error: Error | null = null;
  calls = 0;
  timing: FakeProbeTiming;

  constructor(current: WindowInfo | null = null, timing: FakeProbeTiming = {}) {
    this.current = current;
    this.timing = timing;
  }

  active(): Promise<WindowInfo | null> {
    this.calls++;
    if (this.error) return Promise.reject(this.error);
    return delayed(this.current, this.timing);
  }
}

export type ControlAnswer = Control | null | ((x: number, y: number, options: HitTestOptions) => Control | null);

export class FakeControlProbe implements ControlProbe {
  answer: ControlAnswer;
  error: Error | null = null;
  timing: FakeProbeTiming;
  calls: { x: number; y: number; fieldText: boolean }[] = [];
  prepared: number[] = [];

  constructor(answer: ControlAnswer = null, timing: FakeProbeTiming = {}) {
    this.answer = answer;
    this.timing = timing;
  }

  hitTest(x: number, y: number, options: HitTestOptions): Promise<Control | null> {
    this.calls.push({ x, y, fieldText: options.fieldText });
    if (this.error) return Promise.reject(this.error);
    const a = this.answer;
    return delayed(typeof a === 'function' ? a(x, y, options) : a, this.timing);
  }

  prepare(pid: number): void {
    this.prepared.push(pid);
  }
}

function delayed<T>(value: T, timing: FakeProbeTiming): Promise<T> {
  if (timing.hang) return new Promise<T>(() => {});
  const { clock, delayMs } = timing;
  if (!clock || !delayMs) return Promise.resolve(value);
  return new Promise<T>((resolve) => clock.setTimeout(() => resolve(value), delayMs));
}
