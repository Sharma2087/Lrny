// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import test from 'node:test';
import type { Transcript, TranscriptSegment } from '../src/core/schemas.ts';
import { speechCitation, evidenceTranscript, PASSAGES_PER_PAGE, summarizeSpeakers, transcriptPage } from '../src/core/transcript-speakers.ts';

function cue(start: number, speaker: string | null, channel: TranscriptSegment['channel'] = null): TranscriptSegment {
  return { start, end: start + 1, speaker, channel, text: 'Passage ' + start };
}
const imported = (segments: TranscriptSegment[]): Transcript => ({ source: 'imported', model: null, segments });

test('counts full transcripts and pages the selected speaker, including a first appearance after 200 cues', () => {
  const t = imported(Array.from({length: 230}, (_, i) => cue(i, i % 2 ? 'Rae' : '  Rae ')));
  t.segments[226] = cue(226, 'Lee');
  t.segments.push(cue(230, null), cue(231, ' '));
  const summary = summarizeSpeakers(t);
  assert.equal(summary.total, 232);
  assert.deepEqual(summary.groups.map(g => [g.label,g.passages]), [['Rae',229],['Lee',1],['Unlabelled',2]]);
  assert.deepEqual(transcriptPage(t,'speaker:Lee',0).rows, [{index:226,start:226,label:'Lee',text:'Passage 226'}]);
  const first = transcriptPage(t,'speaker:Rae',0), second = transcriptPage(t,'speaker:Rae',PASSAGES_PER_PAGE);
  assert.equal(first.rows.length, PASSAGES_PER_PAGE);
  assert.equal(second.rows[0]!.index, PASSAGES_PER_PAGE);
  assert.equal(transcriptPage(t,null,220).total,232);
  assert.equal(transcriptPage(t,'unlabelled',0).rows[0]!.label,null);
  assert.throws(() => transcriptPage(t,null,-1));
});

test('audio channels may carry multiple people, even when a name was assigned to a channel', () => {
  const t: Transcript = { source:'asr',model:'local',segments:[cue(0,'Me','left'),cue(1,'Sam','right'),cue(2,'Them','right'),cue(3,null,'mixed')] };
  const summary = summarizeSpeakers(t);
  assert.deepEqual(summary.groups.map(g => [g.kind,g.label,g.passages]), [['channel','Microphone',1],['channel','Meeting audio',2],['unlabelled','Unlabelled',1]]);
  assert.deepEqual(transcriptPage(t,'channel:right',0).rows.map(r=>r.index),[1,2]);
  assert.deepEqual(evidenceTranscript(t).map(r=>r.speaker), ['Microphone','Meeting audio','Meeting audio',null]);
});

test('caption grounding distinguishes opposite conditions and different engineering targets', () => {
  const s = [{ ...cue(1, 'Mina'), text: 'Continue if status != blocked. Use ci.example.test:8443.' }];
  assert.equal(speechCitation(s, 1, 'Continue if status = blocked'), null);
  assert.equal(speechCitation(s, 1, 'Use ci example test 8443'), null);
  assert.equal(speechCitation(s, 1, 'Continue if status != blocked')?.speaker, 'Mina');
});

test('withheld names stay absent and literal names never collide with filter keys', () => {
  const anonymous = imported([cue(0,null),cue(1,' ')]);
  assert.deepEqual(summarizeSpeakers(anonymous).groups,[{kind:'unlabelled',key:'unlabelled',label:'Unlabelled',passages:2}]);
  assert.equal(summarizeSpeakers(null).total,0);
  assert.deepEqual(transcriptPage(null,null,0).rows,[]);
  const named = imported([cue(0,'Unlabelled'),cue(1,null),cue(2,'Me')]);
  assert.equal(transcriptPage(named,'speaker:Unlabelled',0).total,1);
  assert.equal(transcriptPage(named,'unlabelled',0).total,1);
  assert.equal(summarizeSpeakers(named).groups.at(-1)?.kind,'speaker');
});

test('last transcript time uses the latest nonempty cue end across overlapping speakers', () => {
  const t = imported([{ ...cue(3170, 'A'), end: 3180 }, cue(3174, 'B'), { ...cue(4490, null), text: ' ' }]);
  assert.equal(summarizeSpeakers(t).lastEnd, 3180);
  assert.equal(summarizeSpeakers(null).lastEnd, undefined);
});
