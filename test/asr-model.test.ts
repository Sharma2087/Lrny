// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { encodeFixture } from '../scripts/fixture/encoder.ts';
// Real Parakeet + Silero run on a two-voice stereo recording made with macOS `say`.
// Skipped unless the speech model is installed (`visuallearner models download`) and `say` exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribeRecording } from '../src/core/asr/index.ts';
import { DEFAULT_SPEECH_MODEL, modelStatus } from '../src/core/asr/models.ts';
import { blankSession } from '../src/core/library.ts';
import { probe } from '../src/core/media/ffmpeg.ts';
import { modelsDir } from '../src/core/paths.ts';

const models = modelsDir();
const ready = modelStatus(models, DEFAULT_SPEECH_MODEL).installed;
const canSay = process.platform === 'darwin' && existsSync('/usr/bin/say');
const skip = !ready ? 'speech model not installed' : !canSay ? 'needs macOS `say`' : false;

const LEFT = 'Open the build page and click the retry button.';
const RIGHT = 'What if the job times out instead?';

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
function wer(ref: string, hyp: string): number {
  const r = words(ref);
  const h = words(hyp);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length]! / r.length;
}

test('Parakeet transcribes each stereo channel and names the speakers', { skip, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vl-asr-real-'));
  try {
    spawnSync('/usr/bin/say', ['-v', 'Samantha', '-o', join(dir, 'l.aiff'), LEFT]);
    spawnSync('/usr/bin/say', ['-v', 'Daniel', '-o', join(dir, 'r.aiff'), RIGHT]);
    const leftEnd = 0.5 + ((await probe(join(dir, 'l.aiff'))).durationSec ?? 3);
    const rightAt = Math.ceil((leftEnd + 1) * 1000);
    const total = (rightAt / 1000 + ((await probe(join(dir, 'r.aiff'))).durationSec ?? 3) + 1).toFixed(2);
    await encodeFixture([
      '-y', '-i', join(dir, 'l.aiff'), '-i', join(dir, 'r.aiff'),
      '-filter_complex', `[0]aresample=48000,adelay=500,apad=whole_dur=${total}[l];[1]aresample=48000,adelay=${rightAt},apad=whole_dur=${total}[r];[l][r]join=inputs=2:channel_layout=stereo[a]`,
      '-map', '[a]', '-c:a', 'libopus', '-b:a', '64k', '-t', total, join(dir, 'recording.webm'),
    ]);
    const session = blankSession('real', 'Real ASR', {
      audioLayout: 'stereo-me-them',
      participants: [
        { id: 'p1', name: 'Maya', channel: 'left', role: 'me' },
        { id: 'p2', name: 'Alex', channel: 'right', role: 'them' },
      ],
      media: { file: 'recording.webm', durationSec: null, width: null, height: null, fps: null, mediaStartedAt: null, hasAudio: true },
    });
    const warnings: string[] = [];
    let lastDone = 0;
    const t = await transcribeRecording(dir, session, { modelsDir: models, onWarning: (w) => warnings.push(w.message), onProgress: (p) => (lastDone = p.done) });
    assert.equal(t.source, 'asr');
    assert.equal(t.model, DEFAULT_SPEECH_MODEL);
    assert.deepEqual(warnings, []);
    const left = t.segments.filter((s) => s.channel === 'left');
    const right = t.segments.filter((s) => s.channel === 'right');
    assert.ok(left.length && right.length, JSON.stringify(t.segments));
    assert.ok(left.every((s) => s.speaker === 'Maya') && right.every((s) => s.speaker === 'Alex'));
    const lw = wer(LEFT, left.map((s) => s.text).join(' '));
    const rw = wer(RIGHT, right.map((s) => s.text).join(' '));
    assert.ok(lw <= 0.25 && rw <= 0.25, `WER left ${lw}, right ${rw}: ${JSON.stringify(t.segments)}`);
    assert.ok(right[0]!.start > left[0]!.start && right[0]!.start >= leftEnd, 'right speech comes after left speech');
    assert.ok(lastDone > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
