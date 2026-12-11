// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Runs native code that talks to other apps (AX, UIA) on a worker thread, under a hard time budget per request.
// The worker source is a self-contained function serialised with toString(), so it works from the CJS bundle,
// the packaged app and `node --test` alike, without a separate worker entry file.
import { Worker } from 'node:worker_threads';
import { CaptureError } from './types.ts';

export interface WorkerLike {
  postMessage(message: unknown): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches Worker.on overloads
  on(event: string, listener: (arg: any) => void): unknown;
  terminate(): Promise<number>;
  unref?(): void;
}

export type WorkerMain = (req: NodeJS.Require, wt: typeof import('node:worker_threads')) => void;

/** Messages a worker sends back. Requests carry `id` and `deadline` (epoch ms) added by the host. */
export type WorkerReply =
  | { type: 'result'; id: number; ok: true; data: unknown }
  | { type: 'result'; id: number; ok: false; code: string; message: string }
  | { type: 'fatal'; code: string; message: string };

export interface WorkerHostOptions {
  name: string;
  main: WorkerMain;
  workerData?: unknown;
  /** Hard budget per request: past it, the request resolves null. */
  budgetMs: number;
  /** A worker that has not answered for this long is replaced. */
  stuckMs?: number;
  /** Crashes tolerated before the probe gives up for the session. */
  maxRestarts?: number;
  spawn?: (source: string, options: { workerData: unknown; name: string }) => WorkerLike;
}

export function workerSource(main: WorkerMain): string {
  return `(${main.toString()})(require, require('node:worker_threads'));`;
}

interface Pending {
  resolve(value: unknown): void;
  reject(err: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class NativeWorkerHost {
  #opts: Required<Omit<WorkerHostOptions, 'workerData' | 'spawn'>> & Pick<WorkerHostOptions, 'workerData' | 'spawn'>;
  #source: string;
  #worker: WorkerLike | null = null;
  #restarts = 0;
  #fatal: CaptureError | null = null;
  #closed = false;
  #seq = 0;
  #pending = new Map<number, Pending>();
  /** Requests sent and not yet answered by the worker (including ones that already timed out), id → sent at. */
  #outstanding = new Map<number, number>();

  constructor(options: WorkerHostOptions) {
    this.#opts = { stuckMs: 3000, maxRestarts: 3, ...options };
    this.#source = workerSource(options.main);
  }

  get disabled(): CaptureError | null {
    return this.#fatal;
  }

  /** Resolves the worker's data, null when the budget runs out; rejects with a CaptureError the worker reported. */
  request<T>(message: Record<string, unknown>, budgetMs = this.#opts.budgetMs): Promise<T | null> {
    if (this.#closed) return Promise.resolve(null);
    this.#replaceIfStuck();
    let worker: WorkerLike;
    try {
      worker = this.#ensure();
    } catch (err) {
      return Promise.reject(err);
    }
    const id = ++this.#seq;
    const sentAt = Date.now();
    return new Promise<T | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve(null);
      }, budgetMs);
      timer.unref?.();
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.#outstanding.set(id, sentAt);
      try {
        worker.postMessage({ ...message, id, deadline: sentAt + budgetMs });
      } catch (err) {
        clearTimeout(timer);
        this.#pending.delete(id);
        this.#outstanding.delete(id);
        reject(new CaptureError('control-worker', `Could not reach the ${this.#opts.name} worker: ${String(err)}`));
      }
    });
  }

  /** Fire-and-forget message (no reply expected). */
  post(message: Record<string, unknown>): void {
    if (this.#closed || this.#fatal) return;
    try {
      this.#ensure().postMessage(message);
    } catch {
      // best effort
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    const w = this.#worker;
    this.#worker = null;
    this.#settleAll(null);
    if (!w) return;
    try {
      w.postMessage({ type: 'close' });
    } catch {
      // already gone
    }
    await w.terminate().catch(() => 0);
  }

  #ensure(): WorkerLike {
    if (this.#fatal) throw this.#fatal;
    if (this.#worker) return this.#worker;
    const spawn = this.#opts.spawn ?? ((source, o) => new Worker(source, { eval: true, workerData: o.workerData, name: o.name }));
    let w: WorkerLike;
    try {
      w = spawn(this.#source, { workerData: this.#opts.workerData, name: this.#opts.name });
    } catch (err) {
      this.#fatal = new CaptureError('control-unavailable', `The ${this.#opts.name} worker could not start: ${String(err)}`);
      throw this.#fatal;
    }
    w.unref?.();
    w.on('message', (m: WorkerReply) => this.#onMessage(w, m));
    w.on('error', (err: Error) => this.#onCrash(w, err));
    w.on('exit', (code: number) => this.#onCrash(w, new Error(`exited with code ${code}`)));
    this.#worker = w;
    return w;
  }

  #onMessage(w: WorkerLike, m: WorkerReply): void {
    if (w !== this.#worker || !m || typeof m !== 'object') return;
    if (m.type === 'fatal') {
      this.#fatal = new CaptureError(m.code, m.message);
      this.#worker = null;
      this.#settleAll(this.#fatal);
      void w.terminate().catch(() => 0);
      return;
    }
    if (m.type !== 'result') return;
    this.#outstanding.delete(m.id);
    const p = this.#pending.get(m.id);
    if (!p) return; // answered after its budget ran out
    clearTimeout(p.timer);
    this.#pending.delete(m.id);
    if (m.ok) p.resolve(m.data ?? null);
    else p.reject(new CaptureError(m.code, m.message));
  }

  #onCrash(w: WorkerLike, err: Error): void {
    if (w !== this.#worker) return;
    this.#worker = null;
    if (this.#closed) return;
    this.#restarts++;
    const crash = new CaptureError('control-worker', `The ${this.#opts.name} worker stopped: ${err.message}`);
    if (this.#restarts > this.#opts.maxRestarts) {
      this.#fatal = new CaptureError('control-unavailable', `The ${this.#opts.name} worker kept stopping, so clicked controls are off for this recording (${err.message}).`);
    }
    this.#settleAll(crash);
  }

  #replaceIfStuck(): void {
    if (!this.#worker || !this.#outstanding.size) return;
    const oldest = Math.min(...this.#outstanding.values());
    if (Date.now() - oldest < this.#opts.stuckMs) return;
    const w = this.#worker;
    this.#worker = null;
    this.#restarts++;
    this.#settleAll(null);
    void w.terminate().catch(() => 0);
    if (this.#restarts > this.#opts.maxRestarts) {
      this.#fatal = new CaptureError('control-unavailable', `The ${this.#opts.name} worker stopped answering, so clicked controls are off for this recording.`);
    }
  }

  /** Settles every waiting request: with an error, or with null when err is null. */
  #settleAll(err: Error | null): void {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      if (err) p.reject(err);
      else p.resolve(null);
    }
    this.#pending.clear();
    this.#outstanding.clear();
  }
}
