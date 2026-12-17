// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { FRAME_HEIGHT, FRAME_WIDTH, hasSignal, pictureChanged, type ActivitySample } from '../shared/capture-idle.ts';

/** Reuse the granted tracks, with no device requests or speaker output. Keep one tiny reference in memory.
 * Missing frames, a muted track or a suspended audio graph are not evidence that the meeting ended. */
export function watchActivity(
  ctx: AudioContext, videoTrack: MediaStreamTrack, audio: MediaStreamTrack[], inputs: MediaStream[],
  report: (sample: ActivitySample) => void,
): () => void {
  const canvas = document.createElement('canvas');
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  if (!paint) return () => {};
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = new MediaStream([videoTrack]);
  // Examine the two channels independently. A mono analyser could cancel opposite waveforms.
  const source = ctx.createMediaStreamSource(new MediaStream(audio));
  const splitter = ctx.createChannelSplitter(2);
  source.connect(splitter);
  const meters = [0, 1].map(i => {
    const node = ctx.createAnalyser();
    node.fftSize = 32768;
    splitter.connect(node, i);
    return node;
  });
  const buffer = new Float32Array(32768);
  const tracks = [...inputs.flatMap(s => s.getTracks()), ...audio];
  let reference: Uint8ClampedArray | null = null;
  let lastFrame: number | null = null;
  let lastTime = ctx.currentTime;
  let lastCheck = performance.now();
  let sound = false;
  let gap = false;
  void video.play().catch(() => { /* Without live frames only unknown samples can be emitted. */ });

  function sample() {
    const time = ctx.currentTime;
    const now = performance.now();
    // Require overlapping samples. Don't count time for which the recorder wasn't observing the input.
    if (ctx.state !== 'running' || time <= lastTime || time - lastTime > buffer.length / ctx.sampleRate ||
        tracks.some(t => t.readyState !== 'live' || !t.enabled || t.muted)) gap = true;
    lastTime = time;
    if (!sound) for (const meter of meters) {
      meter.getFloatTimeDomainData(buffer);
      if (hasSignal(buffer)) { sound = true; break; }
    }
    if (now - lastCheck < 1000) return;
    lastCheck = now;
    let result: ActivitySample = 'unknown';
    if (!gap && sound) result = 'sound';
    else if (!gap) {
      // Chromium counts frames as dropped when the recorder is hidden, even though new pixels are
      // available to draw. Check the timestamp of the actual frame we read, not compositor stats.
      if (video.readyState < 2) return;
      const frame = new VideoFrame(video);
      try {
        // A frozen source is not evidence of a still meeting. A prolonged gap expires in main.
        if (lastFrame === frame.timestamp) return;
        lastFrame = frame.timestamp;
        paint!.drawImage(frame, 0, 0, FRAME_WIDTH, FRAME_HEIGHT);
      } finally { frame.close(); }
      const pixels = paint!.getImageData(0, 0, FRAME_WIDTH, FRAME_HEIGHT).data;
      result = reference && !pictureChanged(reference, pixels) ? 'still' : 'motion';
      if (result === 'motion') reference = pixels;
    }
    if (result === 'sound' || result === 'unknown') reference = null;
    gap = sound = false;
    report(result);
  }
  const timer = setInterval(() => {
    try { sample(); }
    catch { clearInterval(timer); report('unknown'); }
  }, 200);
  return () => {
    clearInterval(timer);
    video.srcObject = null;
    source.disconnect();
    splitter.disconnect();
  };
}
