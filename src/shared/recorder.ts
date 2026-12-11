// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// What main tells the hidden recorder window to build (src/recorder/recorder.ts).

export interface RecorderStart {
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
   * sound stays out). Matched by label prefix, as device ids are hashed per origin. The getDisplayMedia sound is the
   * fallback when it can't be opened.
   */
  sourceAudioDevice?: { label: string; app: string } | null;
}
