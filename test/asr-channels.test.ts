// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Channel → speaker mapping and the per-channel transcription flow, with a fake engine over ffmpeg-generated audio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODEL_MISSING_FIX, transcribeRecording, transcribeCacheKey } from '../src/core/asr/index.ts';
import { planChannels, sentencesFrom, speakerForChannel, splitLongSegment, transcribeChannels, type AsrWarning, type SpeechEngine, type SpeechSegment } from '../src/core/asr/sherpa.ts';
import { blankSession } from '../src/core/library.ts';
import { runFfmpeg } from '../src/core/media/ffmpeg.ts';
import type { Participant, Session } from '../src/core/schemas.ts';
import { isCancelled } from '../src/core/util/abort.ts';

const SR = 16_000;
let tmp = '';
let stereo = '';
let silentRight = '';
let mono = '';

/** Tone bursts: left at 1–2 s and 4–5 s, right at 2.5–3.5 s (or silent). */
async function makeAudio(file: string, right: 'tone' | 'silent' | 'none'): Promise<void> {
  const left = "volume='if(between(t,1,2)+between(t,4,5),4,0)':eval=frame";
  if (right === 'none') {
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6', '-af', left, '-c:a', 'pcm_s16le', file]);
    return;
  }
  const r = right === 'tone' ? 'sine=frequency=660:sample_rate=48000:duration=6' : 'anullsrc=r=48000:cl=mono:d=6';
  await runFfmpeg([
    '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6', '-f', 'lavfi', '-i', r,
    '-filter_complex', `[0]${left}[l];[1]volume='between(t,2.5,3.5)*4':eval=frame[r];[l][r]join=inputs=2:channel_layout=stereo[a]`,
    '-map', '[a]', '-c:a', 'pcm_s16le', file,
  ]);
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'vl-asr-ch-'));
  stereo = join(tmp, 'stereo.wav');
  silentRight = join(tmp, 'silent-right.wav');
  mono = join(tmp, 'mono.wav');
  await Promise.all([makeAudio(stereo, 'tone'), makeAudio(silentRight, 'silent'), makeAudio(mono, 'none')]);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Energy VAD (ends a segment after 0.3 s below 0.01) and a recognizer that reports the length it heard. */
function fakeEngine(heard: number[] = []): SpeechEngine {
  return {
    modelId: 'fake',
    createSegmenter() {
      let pos = 0;
      let start = -1;
      let quiet = 0;
      const ready: SpeechSegment[] = [];
      return {
        accept(samples) {
          for (let i = 0; i < samples.length; i++) {
            const s = pos + i;
            if (Math.abs(samples[i]!) > 0.01) {
              if (start < 0) start = s;
              quiet = 0;
            } else if (start >= 0 && ++quiet > 0.3 * SR) {
              ready.push({ start, samples: new Float32Array(s - start) });
              start = -1;
              quiet = 0;
            }
          }
          pos += samples.length;
        },
        flush() {
          if (start >= 0) ready.push({ start, samples: new Float32Array(pos - start) });
          start = -1;
        },
        drain: () => ready.splice(0),
      };
    },
    async recognize(samples) {
      heard.push(samples.length / SR);
      return { text: 'Tone heard.', tokens: [], timestamps: [], durations: [] };
    },
  };
}

const people: Participant[] = [
  { id: 'p1', name: 'Maya', channel: 'left', role: 'me' },
  { id: 'p2', name: 'Alex', channel: 'right', role: 'them' },
];

function session(init: Partial<Session> = {}): Session {
  return blankSession('rec', 'Test', {
    audioLayout: 'stereo-me-them',
    participants: people,
    media: { file: 'recording.wav', durationSec: 6, width: null, height: null, fps: null, mediaStartedAt: null, hasAudio: true },
    ...init,
  });
}

function recordingDir(media: string, name = 'recording.wav'): string {
  const dir = mkdtempSync(join(tmp, 'rec-'));
  copyFileSync(media, join(dir, name));
  return dir;
}

test('speakerForChannel: the one participant on a channel, else by role, else Me/Them', () => {
  assert.equal(speakerForChannel(people, 'left'), 'Maya');
  assert.equal(speakerForChannel(people, 'right'), 'Alex');
  assert.equal(speakerForChannel([], 'left'), 'Me');
  assert.equal(speakerForChannel([], 'right'), 'Them');
  const byRole: Participant[] = [
    { id: 'a', name: 'Rahul', channel: null, role: 'me' },
    { id: 'b', name: 'Sam', channel: null, role: 'them' },
  ];
  assert.deepEqual([speakerForChannel(byRole, 'left'), speakerForChannel(byRole, 'right')], ['Rahul', 'Sam']);
  const crowd: Participant[] = [people[0]!, { id: 'b', name: 'Sam', channel: 'right', role: 'them' }, { id: 'c', name: 'Kim', channel: 'right', role: 'them' }];
  assert.equal(speakerForChannel(crowd, 'right'), 'Them'); // several remote voices share the right channel
  assert.equal(speakerForChannel([{ id: 'x', name: '  ', channel: 'left', role: 'me' }], 'left'), 'Me');
});

test('planChannels: stereo splits left/right with pan filters; mixed and mono files get one unnamed pass', () => {
  assert.deepEqual(planChannels('stereo-me-them', people, 2), [
    { channel: 'left', speaker: 'Maya', filter: 'pan=mono|c0=c0' },
    { channel: 'right', speaker: 'Alex', filter: 'pan=mono|c0=c1' },
  ]);
  assert.deepEqual(planChannels('mixed', people, 2), [{ channel: 'mixed', speaker: null, filter: null }]);
  assert.deepEqual(planChannels('stereo-me-them', people, 1), [{ channel: 'mixed', speaker: null, filter: null }]);
  assert.deepEqual(planChannels('none', people, 2), []);
});

test('sentencesFrom splits on sentence ends using token times; no tokens gives one segment', () => {
  const r = {
    text: 'Open the tab. Then click Save.',
    tokens: [' Open', ' the', ' tab', '.', ' Then', ' click', ' Sa', 've', '.'],
    timestamps: [0.1, 0.3, 0.5, 0.7, 1.2, 1.4, 1.6, 1.7, 1.9],
    durations: [0.2, 0.2, 0.2, 0.08, 0.2, 0.2, 0.1, 0.2, 0.08],
  };
  assert.deepEqual(sentencesFrom(r, 10, 2.5, 'Maya', 'left'), [
    { start: 10.1, end: 10.78, speaker: 'Maya', channel: 'left', text: 'Open the tab.' },
    { start: 11.2, end: 12.5, speaker: 'Maya', channel: 'left', text: 'Then click Save.' },
  ]);
  assert.deepEqual(sentencesFrom({ text: 'Hi.', tokens: [], timestamps: [], durations: [] }, 3, 1, null, 'mixed'), [{ start: 3, end: 4, speaker: null, channel: 'mixed', text: 'Hi.' }]);
  assert.deepEqual(sentencesFrom({ text: '', tokens: [], timestamps: [], durations: [] }, 3, 1, null, 'mixed'), []);
});

test('splitLongSegment keeps pieces ≤ 30 s, contiguous, and cuts at a quiet spot', () => {
  const samples = new Float32Array(70 * SR).map((_, i) => Math.sin(i / 3) * 0.5);
  samples.fill(0, Math.round(25 * SR), Math.round(25.5 * SR)); // a pause inside the allowed cut range
  const pieces = splitLongSegment({ start: 1000, samples });
  assert.ok(pieces.length >= 3);
  let next = 1000;
  for (const p of pieces) {
    assert.equal(p.start, next);
    assert.ok(p.samples.length <= 30 * SR);
    next += p.samples.length;
  }
  assert.equal(next, 1000 + samples.length);
  const firstCut = pieces[0]!.samples.length / SR;
  assert.ok(firstCut > 25 && firstCut < 25.5, `cut at ${firstCut}`);
  assert.equal(splitLongSegment({ start: 0, samples: new Float32Array(SR) }).length, 1);
});

test('each channel is transcribed on its own, with its speaker, in time order; temp audio is removed', async () => {
  const work = mkdtempSync(join(tmp, 'work-'));
  const heard: number[] = [];
  const progress: number[] = [];
  let total = 0;
  const segs = await transcribeChannels(stereo, planChannels('stereo-me-them', people, 2), fakeEngine(heard), {
    workDir: work,
    durationSec: 6,
    onProgress: (p) => {
      progress.push(p.done);
      total = p.total;
    },
  });
  assert.deepEqual(
    segs.map((s) => [s.channel, s.speaker]),
    [
      ['left', 'Maya'],
      ['right', 'Alex'],
      ['left', 'Maya'],
    ],
  );
  const near = (a: number, b: number, tol = 0.45) => Math.abs(a - b) <= tol;
  assert.ok(near(segs[0]!.start, 0.75), `left starts ${segs[0]!.start}`);
  assert.ok(near(segs[1]!.start, 2.25), `right starts ${segs[1]!.start}`);
  assert.ok(near(segs[2]!.start, 3.75), `second left ${segs[2]!.start}`);
  assert.ok(segs.every((s) => s.end > s.start && s.text === 'Tone heard.'));
  assert.equal(heard.length, 3);
  assert.equal(total, 12);
  assert.equal(progress.at(-1), 12);
  assert.deepEqual(readdirSync(work), []);
});

test('diarization runs only on meeting audio, splits a shared utterance and cleans up private temporary audio', async () => {
  const work = mkdtempSync(join(tmp, 'work-'));
  let calls = 0;
  const segments = await transcribeChannels(stereo, planChannels('stereo-me-them', people, 2), fakeEngine(), {
    workDir: work,
    diarize: async fh => {
      calls++;
      if (process.platform !== 'win32') assert.equal((await fh.stat()).nlink, 0);
      return [{ start: 2.5, end: 3, speaker: 9 }, { start: 3, end: 3.5, speaker: 1 }];
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(segments.map(s => s.speaker), ['Maya', 'Speaker 1', 'Speaker 2', 'Maya']);
  assert.deepEqual(readdirSync(work), []);
});

test('speaker model failure preserves shared speech and warns, with no network fallback', async () => {
  const work = mkdtempSync(join(tmp, 'work-'));
  const warnings: AsrWarning[] = [];
  const segments = await transcribeChannels(mono, planChannels('mixed', people, 1), fakeEngine(), {
    workDir: work, diarize: async () => { throw new Error('Speaker engine offline.'); }, onWarning: w => warnings.push(w),
  });
  assert.equal(segments.length, 2);
  assert.ok(segments.every(s => s.speaker === null));
  assert.match(warnings[0]!.message, /Speaker separation was unavailable/);
  assert.deepEqual(readdirSync(work), []);
});

test('a silent channel is skipped with a warning that says how to fix it', async () => {
  const work = mkdtempSync(join(tmp, 'work-'));
  const warnings: AsrWarning[] = [];
  const heard: number[] = [];
  const segs = await transcribeChannels(silentRight, planChannels('stereo-me-them', people, 2), fakeEngine(heard), { workDir: work, onWarning: (w) => warnings.push(w) });
  assert.deepEqual([...new Set(segs.map((s) => s.speaker))], ['Maya']);
  assert.equal(heard.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!.message, /system audio \(right channel, Alex\) is silent/);
  assert.match(warnings[0]!.fix ?? '', /system audio/);
});

test('transcribeRecording: an imported transcript wins and the .vl folder is created first', async () => {
  const dir = recordingDir(stereo);
  copyFileSync(join(import.meta.dirname, 'fixtures', 'asr', 'teams.vtt'), join(dir, 'transcript.vtt'));
  assert.equal(existsSync(join(dir, '.vl')), false);
  const explode: SpeechEngine = { ...fakeEngine(), recognize: () => Promise.reject(new Error('ASR must not run')) };
  const t = await transcribeRecording(dir, session({ transcript: 'transcript.vtt' }), { modelsDir: join(tmp, 'no-models'), engine: explode });
  assert.equal(t.source, 'imported');
  assert.equal(t.model, null);
  assert.equal(t.segments[0]!.speaker, 'Maya Chen');
  assert.ok(existsSync(join(dir, '.vl')));
});

test('transcribeRecording: without the model, an empty transcript and a warning with the download fix', async () => {
  const dir = recordingDir(stereo);
  const warnings: AsrWarning[] = [];
  const t = await transcribeRecording(dir, session(), { modelsDir: join(tmp, 'no-models'), onWarning: (w) => warnings.push(w) });
  assert.deepEqual(t, { source: 'none', model: null, segments: [] });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]!.fix, MODEL_MISSING_FIX);
  assert.match(MODEL_MISSING_FIX, /Settings → Recording → Speech to text, or run `visuallearner models download`/);
  assert.ok(existsSync(join(dir, '.vl')));
});

test('transcribeRecording: stereo ASR, mixed layout, a mono file, a broken transcript, no audio', async () => {
  const opts = { modelsDir: join(tmp, 'no-models'), modelId: 'parakeet-tdt-0.6b-v3-int8' };

  const stereoT = await transcribeRecording(recordingDir(stereo), session(), { ...opts, engine: fakeEngine() });
  assert.equal(stereoT.source, 'asr');
  assert.equal(stereoT.model, 'parakeet-tdt-0.6b-v3-int8');
  assert.deepEqual([...new Set(stereoT.segments.map((s) => `${s.channel}:${s.speaker}`))].sort(), ['left:Maya', 'right:Alex']);

  const mixedT = await transcribeRecording(recordingDir(stereo), session({ audioLayout: 'mixed' }), { ...opts, engine: fakeEngine() });
  assert.ok(mixedT.segments.length >= 2);
  assert.ok(mixedT.segments.every((s) => s.channel === 'mixed' && s.speaker === null));

  const warnings: AsrWarning[] = [];
  const monoT = await transcribeRecording(recordingDir(mono), session(), { ...opts, engine: fakeEngine(), onWarning: (w) => warnings.push(w) });
  assert.ok(monoT.segments.every((s) => s.channel === 'mixed'));
  assert.match(warnings[0]!.message, /one audio channel/);

  const dir = recordingDir(stereo);
  mkdirSync(join(dir, 'sub'));
  const w2: AsrWarning[] = [];
  const brokenT = await transcribeRecording(dir, session({ transcript: 'sub/missing.vtt' }), { ...opts, engine: fakeEngine(), onWarning: (w) => w2.push(w) });
  assert.equal(brokenT.source, 'asr');
  assert.match(w2[0]!.message, /missing\.vtt is missing/);

  const w3: AsrWarning[] = [];
  const silentT = await transcribeRecording(recordingDir(stereo), session({ audioLayout: 'none' }), { ...opts, engine: fakeEngine(), onWarning: (w) => w3.push(w) });
  assert.equal(silentT.source, 'none');
  assert.match(w3[0]!.fix ?? '', /import a \.vtt\/\.srt/);
});

test('transcribeRecording honours a signal that already fired', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(transcribeRecording(recordingDir(stereo), session(), { modelsDir: tmp, engine: fakeEngine(), signal: ac.signal }), (e) => isCancelled(e));
});

test('cancelling mid-transcription stops and removes the temp audio', async () => {
  const dir = recordingDir(stereo);
  const ac = new AbortController();
  const engine = fakeEngine();
  const slow: SpeechEngine = {
    ...engine,
    recognize: async (s) => {
      ac.abort();
      return engine.recognize(s);
    },
  };
  await assert.rejects(transcribeRecording(dir, session(), { modelsDir: tmp, engine: slow, signal: ac.signal }), (e) => isCancelled(e));
  assert.deepEqual(readdirSync(join(dir, '.vl')), []);
});

test('legacy crash metadata cannot suppress real audio or reuse the old empty transcript', async () => {
  const dir = recordingDir(stereo);
  const s = session();
  s.media.hasAudio = false;
  const opts = { modelsDir: join(tmp, 'no-models'), engine: fakeEngine() };
  const before = transcribeCacheKey(dir, s, opts);
  const t = await transcribeRecording(dir, s, opts);
  assert.ok(t.segments.length);
  s.media.hasAudio = true;
  assert.notDeepEqual(before, transcribeCacheKey(dir, s, opts));
  s.capture = { systemAudio: false, microphone: false, clicks: false, controls: false, fieldText: false };
  assert.equal((await transcribeRecording(dir, s, opts)).source, 'none');
  s.capture.systemAudio = true;
  const onlyMeeting = await transcribeRecording(dir, s, opts);
  assert.ok(onlyMeeting.segments.length);
  assert.ok(onlyMeeting.segments.every(segment => segment.channel === 'right'));
});
