// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What the test runner (scripts/live/runner.ts) and the app under test share. The runner owns the target window, so it
// is a different process from the recorder and clicks on it aren't filtered out as Lrny's own.

/** Must not start with "Lrny": the source list hides those. */
export const TARGET_TITLE = 'Live Check Target';

/** Lines on the app's stdout that start with this are calls to the target; replies arrive on its stdin as JSON lines. */
export const RPC_PREFIX = '@@target ';

export interface LiveJob {
  /** A key of SCENARIOS in scenarios.ts. */
  scenario: string;
  /** Extra Chromium switches for the app under test, e.g. `--enable-features=…`. */
  electronArgs?: string[];
  options?: ScenarioOptions;
  timeoutSec?: number;
}

export interface ScenarioOptions {
  microphone?: boolean;
  systemAudio?: boolean;
  clicks?: boolean;
}

export interface TargetButton {
  name: string;
  /** Global screen points. */
  x: number;
  y: number;
}

export interface TargetApi {
  open(o: { alwaysOnTop: boolean; volume: number }): Promise<void>;
  play(): Promise<void>;
  ended(): Promise<boolean>;
  buttons(): Promise<TargetButton[]>;
  /** Names of the buttons the page saw clicked, in order. */
  clicked(): Promise<string[]>;
  focus(): Promise<void>;
  /** Puts an opaque magenta window exactly over the target, or removes it. */
  cover(on: boolean): Promise<void>;
  minimize(on: boolean): Promise<void>;
  close(): Promise<void>;
}

export interface RpcCall {
  id: number;
  method: keyof TargetApi;
  args: unknown[];
}

export interface RpcReply {
  id: number;
  result?: unknown;
  error?: string;
}
