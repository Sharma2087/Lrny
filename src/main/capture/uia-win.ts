// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Windows clicked-control probe: UI Automation ElementFromPoint on an MTA worker thread, under a hard time budget.
// UNVERIFIED on Windows (written on macOS); on other platforms it refuses to load.
import type { Control } from '../../core/schemas.ts';
import { nativeRequire } from '../../core/util/native.ts';
import { controlFromUiaChain, MAX_TEXT } from './roles.ts';
import { CaptureError, FIX, type ControlProbe, type HitTestOptions } from './types.ts';
import { uiaWorkerMain, type UiaHitResult, type UiaWorkerData } from './uia-win-worker.ts';
import { NativeWorkerHost, type WorkerHostOptions } from './worker-host.ts';

export interface UiaProbeOptions {
  budgetMs?: number;
  maxAncestors?: number;
  spawn?: WorkerHostOptions['spawn'];
}

export class UiaControlProbe implements ControlProbe {
  #host: NativeWorkerHost | null = null;
  #error: CaptureError | null = null;

  constructor(options: UiaProbeOptions = {}) {
    let koffiPath: string;
    try {
      koffiPath = nativeRequire.resolve('koffi');
    } catch (err) {
      this.#error = new CaptureError('control-native', `koffi is missing (${String(err)}).`, FIX.reinstall);
      return;
    }
    const workerData: UiaWorkerData = { koffiPath, maxAncestors: options.maxAncestors ?? 4, maxChars: MAX_TEXT };
    this.#host = new NativeWorkerHost({ name: 'UI Automation', main: uiaWorkerMain, workerData, budgetMs: options.budgetMs ?? 250, spawn: options.spawn });
  }

  async hitTest(x: number, y: number, options: HitTestOptions): Promise<Control | null> {
    try {
      if (!this.#host) throw this.#error;
      const r = await this.#host.request<UiaHitResult>({ type: 'hit', x, y, fieldText: options.fieldText });
      return r ? controlFromUiaChain(r.chain, options.fieldText) : null;
    } catch (err) {
      if (err instanceof CaptureError) throw new CaptureError(err.code, `Clicked controls are not being recorded: ${err.message}`, err.fix ?? FIX.reinstall);
      throw err;
    }
  }

  async close(): Promise<void> {
    await this.#host?.close();
  }
}

export function createUiaControlProbe(options: UiaProbeOptions = {}): ControlProbe {
  if (process.platform !== 'win32') throw new CaptureError('control-unsupported', 'The UI Automation probe only runs on Windows.');
  return new UiaControlProbe(options);
}
