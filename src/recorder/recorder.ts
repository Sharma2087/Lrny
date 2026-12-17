// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Runs in a hidden window owned by main. Captures what main granted (getDisplayMedia: a screen or window, or the link
// player's page) for a recording started from our UI. For a screen it builds ONE stereo audio track: left =
// microphone ("me"), right = system audio ("them"); a page's sound is kept as it is. MediaRecorder chunks stream to
// main, which appends them in order.
import { watchActivity } from './activity.ts';
import type { ActivitySample } from '../shared/capture-idle.ts';
import { ChunkQueue, type RecorderStart } from '../shared/recorder.ts';

interface RecorderBridge {
  onStart(cb: (opts: RecorderStart) => void): void;
  onStop(cb: () => void): void;
  started(mediaStartedAt: number, mimeType: string): void;
  chunk(seq: number, data: ArrayBuffer): Promise<boolean>;
  activity(value: ActivitySample): void;
  signal(value: 'detected' | 'quiet'): void;
  stopped(lastSeq: number, issue: string | null): void;
  warning(message: string): void;
  error(message: string): void;
}

declare global {
  interface Window {
    vlRecorder: RecorderBridge;
  }
}

const bridge = window.vlRecorder;
const DEAD_AUDIO_SECONDS = 12;

let recorder: MediaRecorder | null = null;
let streams: MediaStream[] = [];
let audioCtx: AudioContext | null = null;
let stopWatching: (() => void) | null = null;
let deadTimer: ReturnType<typeof setInterval> | null = null;
const queue = new ChunkQueue();

function pickMime(): string {
  for (const m of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']) if (MediaRecorder.isTypeSupported(m)) return m;
  return '';
}

/** Mono-ises a source and routes it to one input of the merger. */
function route(ctx: AudioContext, stream: MediaStream, merger: ChannelMergerNode, input: number): AnalyserNode {
  const src = ctx.createMediaStreamSource(stream);
  const mono = ctx.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  mono.channelInterpretation = 'speakers';
  src.connect(mono);
  mono.connect(merger, 0, input);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  mono.connect(analyser);
  return analyser;
}

/** Other people's voices and a page's sound go to the transcriber as they are: no voice processing or gain riding. */
const RAW_AUDIO: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

/** Warns when the source's sound is exact zeros for ~12 s. */
function watchForDeadAudio(analyser: AnalyserNode): void {
  const buf = new Float32Array(analyser.fftSize);
  let zeroSeconds = 0;
  let signal = '';
  deadTimer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    zeroSeconds = buf.some(v => Math.abs(v) > 0.0001) ? 0 : zeroSeconds + 1;
    const next = !zeroSeconds ? 'detected' : zeroSeconds >= DEAD_AUDIO_SECONDS ? 'quiet' : null;
    if (next && next !== signal) {
      signal = next;
      bridge.signal(next);
    }
  }, 1000);
}

/** An audio input by label prefix (an app tap's aggregate shows up a moment after main creates it), opened raw. */
async function openInputByLabel(label: string): Promise<MediaStreamTrack[]> {
  const find = async () => (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label.startsWith(label));
  let device = await find();
  for (let i = 0; !device && i < 10; i++) {
    await new Promise((r) => setTimeout(r, 200));
    device = await find();
  }
  if (!device) throw new Error('the device is not listed');
  const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: device.deviceId }, ...RAW_AUDIO }, video: false });
  streams.push(s);
  return s.getAudioTracks();
}

/** One stereo track: left = microphone, right = the source's sound. */
async function meThemAudio(opts: RecorderStart, sourceTracks: MediaStreamTrack[]): Promise<MediaStreamTrack[]> {
  let mic: MediaStream | null = null;
  if (opts.microphone) {
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }, video: false });
      streams.push(mic);
    } catch {
      throw new Error('Allow the microphone or switch it off before recording.');
    }
  }
  const ctx = new AudioContext({ sampleRate: 48000, sinkId: { type:'none' } } as AudioContextOptions);
  audioCtx = ctx;
  const merger = ctx.createChannelMerger(2);
  const dest = ctx.createMediaStreamDestination();
  dest.channelCount = 2;
  merger.connect(dest);
  await ctx.resume();
  if (mic) {
    const analyser = route(ctx, mic, merger, 0);
    if (!sourceTracks.length) watchForDeadAudio(analyser);
  }
  if (sourceTracks.length) {
    const analyser = route(ctx, new MediaStream(sourceTracks), merger, 1);
    if (opts.watchForDeadAudio) watchForDeadAudio(analyser);
  }
  return dest.stream.getAudioTracks();
}

async function start(opts: RecorderStart): Promise<void> {
  try {
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 10, max: 10 }, width: { max: 1920 }, height: { max: 1080 } },
      audio: opts.sourceAudio && !opts.sourceAudioDevice ? RAW_AUDIO : false,
    });
    streams.push(display);
    let sourceTracks = display.getAudioTracks();
    if (opts.sourceAudio && opts.sourceAudioDevice) {
      try {
        sourceTracks = await openInputByLabel(opts.sourceAudioDevice.label);
      } catch {
        throw new Error('Couldn’t open audio for the selected app. Try Link or reselect the window.');
      }
    }
    if (opts.sourceAudio && !sourceTracks.length) throw new Error('The selected source did not provide audio.');
    if (opts.layout === 'source' && sourceTracks.length) {
      // The monitor must never acquire a speaker output, including while the player is hidden.
      audioCtx = new AudioContext({ sinkId: { type:'none' } } as AudioContextOptions);
      await audioCtx.resume();
      const analyser = audioCtx.createAnalyser();
      audioCtx.createMediaStreamSource(new MediaStream(sourceTracks)).connect(analyser);
      watchForDeadAudio(analyser);
    }
    const audio = opts.layout === 'me-them' && (opts.microphone || opts.sourceAudio) ? await meThemAudio(opts, sourceTracks) : sourceTracks;
    const videoTrack = display.getVideoTracks()[0];
    if (!videoTrack) throw new Error('The capture has no video.');
    const combined = new MediaStream([videoTrack, ...audio]);
    const mimeType = pickMime();
    // A keyframe every 2 s keeps frame extraction fast (each seek decodes from the previous keyframe).
    const rec = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 128_000, videoKeyFrameIntervalDuration: 2000 } as MediaRecorderOptions);
    recorder = rec;
    rec.addEventListener('start', () => bridge.started(Date.now(), rec.mimeType || mimeType));
    let issue: 'track' | 'encoder' | null = null;
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    for (const stream of streams) for (const track of stream.getAudioTracks()) {
      if (track.readyState === 'ended') throw new Error('Audio input disconnected.');
      track.addEventListener('ended', () => {
        if (rec.state === 'inactive') return;
        issue = 'track';
        stop();
      });
    }
    rec.addEventListener('dataavailable', ev => queue.enqueue(ev.data, bridge.chunk, stop));
    rec.addEventListener('stop', () => {
      cleanup();
      void queue.pending.then(() => bridge.stopped(queue.next - 1, queue.issue ?? issue));
    });
    rec.addEventListener('error', () => { issue = 'encoder'; stop(); });
    videoTrack.addEventListener('ended', stop);
    rec.start(1000);
    if (opts.watchActivity && audioCtx && audio.length) {
      try { stopWatching = watchActivity(audioCtx, videoTrack, audio, streams, bridge.activity); }
      catch { bridge.activity('unknown'); } // Optional monitoring must never stop the actual recording.
    }
  } catch (e) {
    cleanup();
    bridge.error(`Capture could not start (${(e as Error).message}). ${opts.captureFix}`);
  }
}

function cleanup(): void {
  stopWatching?.();
  stopWatching = null;
  if (deadTimer) clearInterval(deadTimer);
  deadTimer = null;
  for (const s of streams) for (const t of s.getTracks()) t.stop();
  streams = [];
  void audioCtx?.close();
  audioCtx = null;
}

bridge.onStart((opts) => void start(opts));
bridge.onStop(() => {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  else if (!recorder) bridge.stopped(-1, null);
});

export {};
