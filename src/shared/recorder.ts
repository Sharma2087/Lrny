// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What main tells the hidden recorder window to build (src/recorder/recorder.ts).

export interface RecorderStart {
  /** Only for meeting audio and live pages. */
  watchActivity?: boolean;
  /** The microphone, on the left channel ("me"). Only with layout me-them. */
  microphone: boolean;
  /** The captured source's own sound: system audio for a screen or window, the page for a link. */
  sourceAudio: boolean;
  /**
   * me-them: one stereo track, left = microphone, right = the source's sound (speakers can be told apart).
   * source: the source's sound as it is (a link's page: one mixed track, like an imported video).
   */
  layout: 'me-them' | 'source';
  /** Warn when the source's sound is exact zeros for a while: macOS can hand over a dead system-audio track. */
  watchForDeadAudio: boolean;
  /** The next step when capture can't start. */
  captureFix: string;
  /**
   * Take the source's sound from this audio input instead (macOS: a tap on the recorded window's app, so other apps'
   * sound stays out). Matched by label prefix, as device ids are hashed per origin. No other audio input may be substituted.
   */
  sourceAudioDevice?: { label: string; app: string } | null;
}

/** A slow IPC or disk must never queue an entire movie in the capture process. */
export const MAX_PENDING_BYTES = 16 * 1024 * 1024;
export class ChunkQueue {
  pending = Promise.resolve();
  bytes = 0;
  next = 0;
  issue: 'backlog' | 'write' | null = null;

  enqueue(blob: Blob, send: (seq: number, data: ArrayBuffer) => Promise<boolean>, stop: () => void): void {
    if (!blob.size || this.issue) return;
    if (this.bytes + blob.size > MAX_PENDING_BYTES) {
      this.issue = 'backlog';
      stop();
      return;
    }
    this.bytes += blob.size;
    this.pending = this.pending.then(async () => {
      try {
        if (this.issue === 'write') return;
        if (!await send(this.next, await blob.arrayBuffer())) throw new Error('Chunk rejected');
        this.next++;
      } catch {
        this.issue = 'write';
        stop();
      } finally {
        this.bytes -= blob.size;
      }
    });
  }
}
