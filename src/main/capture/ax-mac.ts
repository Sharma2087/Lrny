// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// macOS clicked-control probe: AXUIElementCopyElementAtPosition on a worker thread, under a hard time budget.
import type { Control } from '../../core/schemas.ts';
import { nativeRequire } from '../../core/util/native.ts';
import { axWorkerMain, type AxHitResult, type AxWorkerData } from './ax-mac-worker.ts';
import { controlFromAxChain, MAX_TEXT } from './roles.ts';
import { CaptureError, FIX, type ControlProbe, type HitTestOptions } from './types.ts';
import { NativeWorkerHost, type WorkerHostOptions } from './worker-host.ts';

export interface AxProbeOptions {
  /** Hard budget per hit test; past it the click is recorded without a control. */
  budgetMs?: number;
  maxAncestors?: number;
  spawn?: WorkerHostOptions['spawn'];
}

export class AxControlProbe implements ControlProbe {
  #host: NativeWorkerHost | null = null;
  #error: CaptureError | null = null;

  constructor(options: AxProbeOptions = {}) {
    const budgetMs = options.budgetMs ?? 250;
    let koffiPath: string;
    try {
      koffiPath = nativeRequire.resolve('koffi');
    } catch (err) {
      this.#error = new CaptureError('control-native', `koffi is missing (${String(err)}).`, FIX.reinstall);
      return;
    }
    const workerData: AxWorkerData = {
      koffiPath,
      messagingTimeoutSec: Math.max(0.05, Math.min(0.2, budgetMs / 1000)),
      maxAncestors: options.maxAncestors ?? 4,
      maxChars: MAX_TEXT,
    };
    this.#host = new NativeWorkerHost({ name: 'Accessibility', main: axWorkerMain, workerData, budgetMs, spawn: options.spawn });
  }

  async hitTest(x: number, y: number, options: HitTestOptions): Promise<Control | null> {
    try {
      if (!this.#host) throw this.#error;
      const r = await this.#host.request<AxHitResult>({ type: 'hit', x, y, fieldText: options.fieldText });
      return r ? controlFromAxChain(r.chain, options.fieldText) : null;
    } catch (err) {
      throw withFix(err);
    }
  }

  prepare(pid: number): void {
    this.#host?.post({ type: 'prepare', pid });
  }

  async close(): Promise<void> {
    await this.#host?.close();
  }
}

export function createAxControlProbe(options: AxProbeOptions = {}): ControlProbe {
  if (process.platform !== 'darwin') throw new CaptureError('control-unsupported', 'The Accessibility probe only runs on macOS.');
  return new AxControlProbe(options);
}

function withFix(err: unknown): Error {
  if (!(err instanceof CaptureError)) return err instanceof Error ? err : new Error(String(err));
  if (err.code === 'accessibility') return new CaptureError(err.code, 'Clicked controls are not being recorded: Lrny needs the Accessibility permission.', FIX.accessibility);
  return new CaptureError(err.code, `Clicked controls are not being recorded: ${err.message}`, err.fix ?? FIX.reinstall);
}
