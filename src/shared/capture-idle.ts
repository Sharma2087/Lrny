// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A local hint about the captured media. Only the four outcomes cross the recorder bridge.
export const IDLE_MINUTES = 20;
export const GRACE_SECONDS = 60;
export type ActivitySample = 'sound' | 'motion' | 'still' | 'unknown';
export type IdleGuard = 'waiting' | 'armed' | 'unavailable';
export interface IdleNotice {
  seconds: number;
  stopIn: number | null;
  heardSound: boolean;
}

const MIN_IDLE = IDLE_MINUTES * 60_000;
const MAX_GAP = 5_000;
export const FRAME_WIDTH = 64;
export const FRAME_HEIGHT = 36;

/** Compare against a fixed reference, so gradual changes are visible. Ignore tiny clock/cursor jitter. */
export function pictureChanged(before: Uint8ClampedArray, after: Uint8ClampedArray): boolean {
  if (before.length !== FRAME_WIDTH * FRAME_HEIGHT * 4 || before.length !== after.length) return true;
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (Math.abs(before[i]! - after[i]!) + Math.abs(before[i+1]! - after[i+1]!) +
        Math.abs(before[i+2]! - after[i+2]!) > 36 && ++changed >= 6) return true;
  }
  return false;
}

/** Err towards continuing. Even a short sound in any monitored input resets the timer. */
export function hasSignal(samples: Float32Array): boolean {
  for (const v of samples) if (Math.abs(v) > 0.0001) return true;
  return false;
}

export class CaptureIdle {
  private since: number | null = null;
  private last: number | null = null;
  private reliable = false;
  private deadline: number | null = null;
  private heard = false;
  private dismissed = false;
  private automatic: boolean;

  constructor(automatic: boolean) {
    this.automatic = automatic === true;
  }

  /** Keep recording disarms automatic stopping for this recording, even after another quiet stretch. */
  keep() {
    this.automatic = false;
    this.dismissed = true;
    this.deadline = null;
  }

  private fresh(now: number): boolean {
    return this.last !== null && now >= this.last && now - this.last <= MAX_GAP;
  }

  guard(now: number): IdleGuard | null {
    if (!this.automatic) return null;
    if (!this.reliable || !this.fresh(now)) return 'unavailable';
    return this.heard ? 'armed' : 'waiting';
  }

  sample(now: number, activity: ActivitySample): boolean {
    this.reliable = activity !== 'unknown';
    if (!this.fresh(now) || activity !== 'still') {
      this.since = this.deadline = null;
      if (activity === 'sound' || activity === 'motion') this.dismissed = false;
    }
    this.last = now;
    if (activity === 'sound') this.heard = true;
    if (activity !== 'still') return false;
    this.since ??= now;
    if (!this.automatic || !this.heard || now - this.since < MIN_IDLE) return false;
    // Start a full grace period on the sample that actually opens the warning. Never stop on a timer alone.
    this.deadline ??= now + GRACE_SECONDS * 1000;
    return now >= this.deadline;
  }

  tailSeconds(now: number): number | null {
    if (this.since === null || this.last === null || !this.fresh(now) || this.last - this.since < MIN_IDLE) return null;
    return Math.floor((this.last - this.since) / 1000);
  }

  notice(now: number): IdleNotice | null {
    const seconds = this.tailSeconds(now);
    if (this.dismissed || seconds === null) return null;
    const stopIn = this.deadline === null ? null : Math.max(1, Math.ceil((this.deadline - now) / 1000));
    return { seconds, stopIn, heardSound: this.heard };
  }
}
