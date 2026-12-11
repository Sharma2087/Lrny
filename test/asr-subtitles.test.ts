// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Imported transcripts: Teams/Zoom VTT, SRT speakers, continuation merging, inline tags, and VTT/SRT output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { looksLikeSubtitles, parseSubtitles, parseTimestamp, toSrt, toVtt } from '../src/core/asr/subtitles.ts';
import type { TranscriptSegment } from '../src/core/schemas.ts';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'asr', name), 'utf8');
const brief = (segs: TranscriptSegment[]) => segs.map((s) => [s.speaker, s.text]);

test('timestamps: HH:MM:SS.mmm, MM:SS.mmm, SRT commas, hours > 99', () => {
  assert.equal(parseTimestamp('00:00:03.528'), 3.528);
  assert.equal(parseTimestamp('01:02.5'), 62.5);
  assert.equal(parseTimestamp('00:01:02,250'), 62.25);
  assert.equal(parseTimestamp('123:00:00.000'), 442800);
});

test('Teams VTT: voice tags, GUID cue ids, split utterances merged, NOTE/STYLE skipped, entities decoded', () => {
  const segs = parseSubtitles(fixture('teams.vtt'), 'teams.vtt');
  assert.deepEqual(brief(segs), [
    ['Maya Chen', 'OK, so the nightly build failed again and I want to walk you through what I check first.'],
    ['Maya Chen', 'The pod was OOMKilled.'],
    ['Maya Chen', 'So I raise the memory limit to 4096.'],
    ['Alex Kim', "What if it's not memory but a timeout?"],
    ['Maya Chen', 'Good question & easy to check: open the Tests tab.'],
  ]);
  assert.equal(segs[0]!.start, 3.528);
  assert.equal(segs[0]!.end, 10.208);
  assert.equal(segs[3]!.end, 18.25);
  for (const s of segs) assert.equal(s.channel, null);
});

test('Teams parts of one utterance merge even when the first part ends a sentence', () => {
  const vtt = `WEBVTT

aaaa-bbbb/7-0
00:00:01.000 --> 00:00:02.000
<v Maya>Okay.</v>

aaaa-bbbb/7-1
00:00:02.000 --> 00:00:04.000
<v Maya>Let's start.</v>

aaaa-bbbb/8-0
00:00:04.100 --> 00:00:05.000
<v Maya>Next one.</v>
`;
  assert.deepEqual(brief(parseSubtitles(vtt, 't.vtt')), [
    ['Maya', "Okay. Let's start."],
    ['Maya', 'Next one.'],
  ]);
});

test('Zoom VTT: "Name: text" prefixes and continuation merging', () => {
  const segs = parseSubtitles(fixture('zoom.vtt'), 'zoom.vtt');
  assert.deepEqual(brief(segs), [
    ['Maya Chen', 'Let me share my screen and open BuildBoard.'],
    ['Alex Kim', 'Can you see the failed job?'],
    ['Maya Chen', 'Yes.'],
  ]);
  assert.equal(segs[0]!.start, 1.2);
  assert.equal(segs[0]!.end, 5.5);
});

test('SRT: CRLF, comma millis, speaker prefixes, wrapped lines, unlabelled continuation, dash turns, [Music] dropped', () => {
  const segs = parseSubtitles(fixture('meeting.srt'), 'meeting.srt');
  assert.deepEqual(brief(segs), [
    ['Maya', 'So the build failed because the pod ran out of memory.'],
    ['Alex', 'What if it is a timeout?'],
    [null, 'Then check the logs.'],
    [null, 'Which logs?'],
  ]);
  assert.equal(segs[0]!.start, 1);
  assert.equal(segs[0]!.end, 5);
  // The dash cue's time is split by text length.
  assert.equal(segs[2]!.start, 8.5);
  assert.ok(segs[2]!.end > 9 && segs[2]!.end < 9.6);
  assert.equal(segs[3]!.end, 10);
});

test('inline tags, cue settings, MM:SS timestamps and an unclosed voice tag', () => {
  const vtt = `WEBVTT - with a title
Kind: captions

intro
00:01.000 --> 00:03.500 align:start position:10%
<v.loud Maya>Click <c.yellow>Save</c><00:02.000><c> now</c>.

00:04.000 --> 00:05.000
<i>Done</i> &lt;really&gt;&nbsp;done.
`;
  const segs = parseSubtitles(vtt, 'x.vtt');
  assert.deepEqual(brief(segs), [
    ['Maya', 'Click Save now.'],
    [null, 'Done <really> done.'],
  ]);
  assert.equal(segs[0]!.start, 1);
  assert.equal(segs[0]!.end, 3.5);
});

test('two voices in one cue become two segments that share the cue time', () => {
  const vtt = `WEBVTT

00:00:10.000 --> 00:00:14.000
<v Alice>Hi there.</v> <v Bob>Hello.</v>
`;
  const segs = parseSubtitles(vtt, 'x.vtt');
  assert.deepEqual(brief(segs), [
    ['Alice', 'Hi there.'],
    ['Bob', 'Hello.'],
  ]);
  assert.equal(segs[0]!.start, 10);
  assert.ok(Math.abs(segs[0]!.end - segs[1]!.start) < 1e-9);
  assert.equal(segs[1]!.end, 14);
});

test('merge rules: large gaps, other speakers and finished sentences stay separate; ellipses join', () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
<v A>first part

00:00:04.000 --> 00:00:05.000
<v A>after a long gap

00:00:05.100 --> 00:00:06.000
<v B>someone else

00:00:06.100 --> 00:00:07.000
<v B>Finished sentence.

00:00:07.100 --> 00:00:08.000
<v B>New sentence and so we...

00:00:08.100 --> 00:00:09.000
<v B>...need to wait.
`;
  assert.deepEqual(brief(parseSubtitles(vtt, 'x.vtt')), [
    ['A', 'first part'],
    ['A', 'after a long gap'],
    ['B', 'someone else Finished sentence.'],
    ['B', 'New sentence and so we need to wait.'],
  ]);
  assert.equal(parseSubtitles(vtt, 'x.vtt', { merge: false }).length, 6);
});

test('prose with a colon is not mistaken for a speaker', () => {
  const srt = `1
00:00:01,000 --> 00:00:03,000
Note: the limit is per pod.

2
00:00:04,000 --> 00:00:06,000
So here's the thing: it failed twice.

3
00:00:07,000 --> 00:00:08,000
10:30 is when the job runs.
`;
  assert.deepEqual(brief(parseSubtitles(srt, 'x.srt')), [
    [null, 'Note: the limit is per pod.'],
    [null, "So here's the thing: it failed twice."],
    [null, '10:30 is when the job runs.'],
  ]);
});

test('numbered speakers and bracketed names are read', () => {
  const srt = `1
00:00:01,000 --> 00:00:02,000
Speaker 1: Hello.

2
00:00:03,000 --> 00:00:04,000
[Maya Chen]: Hi.
`;
  assert.deepEqual(brief(parseSubtitles(srt, 'x.srt')), [
    ['Speaker 1', 'Hello.'],
    ['Maya Chen', 'Hi.'],
  ]);
});

test('rolling YouTube-style captions are de-duplicated', () => {
  const vtt = `WEBVTT

00:00:00.000 --> 00:00:02.000
open the build page

00:00:02.000 --> 00:00:02.010
open the build page

00:00:02.010 --> 00:00:04.000
open the build page
then<00:00:02.500><c> click</c><00:00:03.000><c> retry</c>
`;
  assert.deepEqual(brief(parseSubtitles(vtt, 'x.vtt')), [[null, 'open the build page then click retry']]);
});

test('empty, header-only and non-subtitle text give no segments', () => {
  assert.deepEqual(parseSubtitles('', 'x.vtt'), []);
  assert.deepEqual(parseSubtitles('WEBVTT\n\nNOTE nothing here\n', 'x.vtt'), []);
  assert.deepEqual(parseSubtitles('just some notes\nabout a meeting', 'x.txt'), []);
  assert.equal(looksLikeSubtitles('just some notes'), false);
  assert.equal(looksLikeSubtitles(fixture('meeting.srt')), true);
  assert.equal(looksLikeSubtitles('﻿WEBVTT\n'), true);
});

test('toVtt and toSrt round-trip through parseSubtitles', () => {
  const segs: TranscriptSegment[] = [
    { start: 0.5, end: 2.25, speaker: 'Maya Chen', channel: null, text: 'Open <Settings> & click Save.' },
    { start: 3, end: 4.5, speaker: 'Alex', channel: null, text: 'Why?' },
    { start: 3725.125, end: 3727, speaker: null, channel: null, text: 'Because it is required.' },
  ];
  const vtt = toVtt(segs);
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.500 --> 00:00:02\.250\n<v Maya Chen>Open &lt;Settings&gt; &amp; click Save\.<\/v>\n/);
  assert.match(vtt, /01:02:05\.125 --> 01:02:07\.000\nBecause it is required\./);
  assert.deepEqual(parseSubtitles(vtt, 'x.vtt', { merge: false }), segs);

  const srt = toSrt(segs.map((s) => ({ ...s, speaker: s.speaker ?? 'Narrator' })));
  assert.match(srt, /^1\n00:00:00,500 --> 00:00:02,250\nMaya Chen: Open <Settings> & click Save\.\n\n2\n/);
  const back = parseSubtitles(srt, 'x.srt', { merge: false });
  assert.deepEqual(brief(back), [
    ['Maya Chen', 'Open & click Save.'], // SRT has no escaping: <Settings> reads as a tag
    ['Alex', 'Why?'],
    ['Narrator', 'Because it is required.'],
  ]);
  assert.equal(back[2]!.start, 3725.125);
});
