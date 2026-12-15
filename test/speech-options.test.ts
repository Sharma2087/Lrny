// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { COHERE_FULL, COHERE_NANO, SPEAKERS_MODEL, listSpeechModels, modelStatus, withDependencies } from '../src/core/asr/models.ts';
import { decodeTokens, cohereFeatures } from '../src/core/asr/cohere.ts';
import { transcribeCacheKey, transcribeRecording } from '../src/core/asr/index.ts';
import { checkedSpeechServer, transcribeViaApi } from '../src/core/asr/local-api.ts';
import { restoreWeights } from '../src/core/asr/restore.ts';
import { turnSplitter } from '../src/core/asr/speakers.ts';
import { blankSession } from '../src/core/library.ts';
import { readSent } from '../src/core/llm/audit.ts';
import { modelsDir } from '../src/core/paths.ts';
import { Settings } from '../src/core/schemas.ts';
import { defaultSettings, saveSettings } from '../src/core/settings.ts';
import { evidenceTranscript, summarizeSpeakers, transcriptPage } from '../src/core/transcript-speakers.ts';
import { CUSTOM_SPEECH, speechEndpoint, speechReadiness } from '../src/shared/speech.ts';

const scratch = () => mkdtemp(join(tmpdir(), 'lrny-speech-test-'));

test('legacy settings keep recognition and default to no speaker profiles or custom server', () => {
  const { speakerSeparation, speechServer, ...old } = defaultSettings();
  const parsed = Settings.parse(old);
  assert.equal(parsed.speakerSeparation, null);
  assert.equal(parsed.speechServer, null);
  assert.equal(parsed.speechModel, old.speechModel);
  for (const count of [-1, 1, 3.5, 9]) assert.throws(() => Settings.parse({ ...old, speakerSeparation: { count } }));
});

test('Cohere downloads include only data and licenses, use checked paths and share Silero', () => {
  const choices = listSpeechModels(join(import.meta.dirname, '../runs/speech-test-absent'));
  for (const id of [COHERE_NANO, COHERE_FULL]) {
    const info = choices.find(m => m.id === id)!;
    assert.ok(info.diskBytes > info.sizeBytes && info.description && !info.installed);
    const files = withDependencies(id);
    assert.equal(files[0]!.id, 'silero-vad');
    const weights = files.at(-1)!.files.filter(f => f.restore);
    assert.equal(weights.length, 3);
    for (const file of files.flatMap(m => m.files)) {
      assert.doesNotMatch(file.name, /(^\/|\.\.|\.(py|js|so|dll|dylib)$)/);
      if (file.restore) {
        assert.match(file.restore.name, /^(encoder|cache_init|decoder)\/model\.onnx\.data$/);
        assert.match(file.restore.sha256, /^[a-f0-9]{64}$/);
      }
    }
  }
  assert.equal(choices.find(m => m.id === SPEAKERS_MODEL)?.kind, 'speakers');
});

test('restores shuffled weights across block boundaries, rejecting tampering, expansion and cancellation', async t => {
  const dir = await scratch();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const block = 1024 * 1024;
  const data = Buffer.alloc(block + 107);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const shuffled = Buffer.from(data);
  for (let start = 0; start < data.length; start += block) {
    const n = Math.floor(Math.min(block, data.length - start) / 4);
    for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) shuffled[start + j*n + i] = data[start + 4*i + j]!;
  }
  const src = join(dir, 'weights.gz'), dest = join(dir, 'weights');
  const meta = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  await writeFile(src, gzipSync(shuffled));
  await restoreWeights(src, dest, meta);
  assert.deepEqual(await readFile(dest), data);
  await assert.rejects(restoreWeights(src, dest, { ...meta, sha256: '0'.repeat(64) }), /verification/);
  await assert.rejects(restoreWeights(src, dest, { ...meta, size: 20 }), /larger/);
  await assert.rejects(restoreWeights(src, dest, meta, AbortSignal.abort()));
  await assert.rejects(stat(dest + '.unpacking'));
  assert.deepEqual(await readFile(dest), data);
});

test('Cohere frame masking and byte fallback decode multilingual speech', () => {
  const { mask, features } = cohereFeatures(new Float32Array(1600), new Float32Array(33296));
  assert.equal(mask.length, 11);
  assert.equal(mask.at(-1), 0);
  assert.equal(features.length, 11 * 128);
  assert.ok(features.every(Number.isFinite));
  assert.equal(decodeTokens([0,1,2,3,4], ['▁Hello','▁','<0xE4>','<0xB8>','<0x96>']), 'Hello 世');
});

test('speaker grouping preserves all audio, abstains on overlap and keeps labels scoped to the recording', () => {
  assert.equal(turnSplitter([{ start: 0, end: 0.2, speaker: 7 }])(0, 64000)[0]!.speaker, null);
  assert.equal(turnSplitter([{ start: 0, end: 1, speaker: 7 }, { start: 0, end: 1, speaker: 7 }])(0, 48000)[0]!.speaker, null);
  const padded = turnSplitter([{ start: 0, end: 0.2, speaker: 1 }, { start: 0.3, end: 0.7, speaker: 2 }]);
  assert.deepEqual(padded(0, 16000, 4800, 11200), [{ from: 0, to: 16000, speaker: 'Speaker 1' }]);
  const split = turnSplitter([{ start: 0, end: 1, speaker: 42 }, { start: 1, end: 2, speaker: 7 }, { start: 3, end: 4, speaker: 42 }]);
  assert.deepEqual(split(0,32000), [{from:0,to:16000,speaker:'Speaker 1'},{from:16000,to:32000,speaker:'Speaker 2'}]);
  assert.equal(split(48000,64000)[0]!.speaker, 'Speaker 1');
  assert.equal(split(64000,80000)[0]!.speaker, null);
  assert.equal(turnSplitter([{start:0,end:2,speaker:0},{start:1,end:3,speaker:1}])(0,48000)[0]!.speaker, null);
  assert.equal(turnSplitter([{start:0,end:1,speaker:7}])(0,16000)[0]!.speaker, 'Speaker 1');
});

test('speaker estimates reach recording filters and evidence while the microphone stays separate', () => {
  const transcript = { source: 'asr' as const, model: COHERE_NANO + '+speaker-turns', segments: [
    { start: 0, end: 1, speaker: 'Pat', channel: 'left' as const, text: 'hello' },
    { start: 1, end: 2, speaker: 'Speaker 1', channel: 'right' as const, text: 'hello' },
    { start: 2, end: 3, speaker: 'Speaker 2', channel: 'right' as const, text: 'thanks' },
  ] };
  assert.deepEqual(summarizeSpeakers(transcript).groups.map(g=>g.kind), ['channel','estimate','estimate']);
  assert.equal(transcriptPage(transcript,'estimate:Speaker 2',0).rows[0]!.index,2);
  assert.deepEqual(evidenceTranscript(transcript).map(s=>s.speaker), ['Microphone','Speaker 1','Speaker 2']);
});

test('server destinations and speaker settings invalidate speech cache, imported captions take priority', async t => {
  const dir = await scratch();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const session = blankSession('test','Import',{ transcript: 'speech.vtt' });
  await writeFile(join(dir,'speech.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Rae>Hello\n');
  const speech = { ...defaultSettings(), localOnly: true, speechServer: { url:'http://localhost:5000',model:'test' } };
  const opts = { modelsDir: dir, modelId: CUSTOM_SPEECH, speech };
  const key = transcribeCacheKey(dir,session,opts);
  for (const changes of [{ speakerSeparation: { count: 2 } }, { speechServer: null }, { localOnly: false }]) {
    assert.notDeepEqual(transcribeCacheKey(dir,session,{ ...opts, speech: { ...speech, ...changes } }),key);
  }
  const result = await transcribeRecording(dir,session,opts);
  assert.equal(result.source,'imported');
  assert.equal(result.segments[0]?.speaker,'Rae');
});

test('custom API accepts only literal loopback destinations, safe model IDs and fixed paths', () => {
  for (const url of ['https://example.org/v1','http://localhost:8000@evil.org','http://127.0.0.1:8080?key=abc','http://127.1:5000','http://0.0.0.0:3000','http://localhost:1234/proxy','http://[::ffff:7f00:1]:8000','http://localhost:70000','http://localhost:1000/#x']) {
    assert.throws(() => speechEndpoint({ url, model: 'test' }));
  }
  const url = 'http://localhost:8888/v1';
  for (const model of ['','../secret','a\r\nb','https://example.org']) assert.throws(() => speechEndpoint({ url, model }));
  assert.equal(speechEndpoint({url,model:'org/test'}).url, 'http://127.0.0.1:8888/v1/audio/transcriptions');
  assert.throws(() => checkedSpeechServer({url,model:'test'},true), /local-only/);
});

test('local API sends only WAV and model, audits duration, refuses redirects and rechecks local-only on every call', async t => {
  const dir = await scratch(), log = join(dir, 'sent.jsonl');
  const env = { VL_DATA: dir };
  const calls: string[] = [];
  const server = createServer((req,res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      calls.push(Buffer.concat(chunks).toString('latin1'));
      if (calls.length === 2) res.writeHead(307, { Location: '/unexpected' }).end();
      else if (calls.length === 3) res.end('sensitive server response');
      else res.end(JSON.stringify({ text: 'private result' }));
    });
  });
  t.after(() => { server.close(); return rm(dir, { recursive: true, force: true }); });
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = speechEndpoint({url:'http://127.0.0.1:' + address.port,model:'my-local-model'});
  const settings = {...defaultSettings(),speechModel:CUSTOM_SPEECH,speechServer:endpoint};
  const send = () => transcribeViaApi(endpoint,new Float32Array(16000),log,undefined,env);
  await saveSettings({...settings, localOnly:true},env);
  await assert.rejects(send(),/local-only/);
  await saveSettings({...settings,speechModel:COHERE_NANO},env);
  await assert.rejects(send(),/changed/);
  assert.equal(calls.length,0);
  await saveSettings(settings,env);
  assert.equal(await send(),'private result');
  assert.match(calls[0]!,/my-local-model/);
  assert.match(calls[0]!,/RIFF[\s\S]{4}WAVE/);
  assert.doesNotMatch(calls[0]!,/settings.json|recording|VL_DATA/);
  await assert.rejects(send(),/Redirects/);
  await assert.rejects(send(),/JSON object/);
  await saveSettings({...settings,localOnly:true},env);
  await assert.rejects(send(),/local-only/);
  assert.equal(calls.length,3);
  const summary = await readSent(log);
  assert.equal(summary.requests,3);
  assert.equal(summary.audioSeconds,3);
  assert.equal(summary.failed,2);
  assert.doesNotMatch(await readFile(log,'utf8'),/private result|sensitive server response|RIFF/);
});

for (const id of [COHERE_NANO, COHERE_FULL]) {
  const models = modelsDir();
  const enabled = !!process.env.VL_DATA && modelStatus(models,id).installed && modelStatus(models,SPEAKERS_MODEL).installed && !!process.env.VL_SPEECH_FIXTURE;
  test(id + ' runs offline with a four-speaker reference clip', { skip: enabled ? false : 'requires isolated models and VL_SPEECH_FIXTURE' }, async t => {
    const dir = await scratch();
    t.after(() => rm(dir, { recursive: true, force: true }));
    const session = blankSession('test','Test',{ audioLayout:'mixed',media:{file:process.env.VL_SPEECH_FIXTURE!,durationSec:57,hasAudio:true,width:null,height:null,fps:null,mediaStartedAt:null} });
    const transcript = await transcribeRecording(dir,session,{modelsDir:models,modelId:id,speech:{speakerSeparation:{count:null},speechServer:null,localOnly:true}});
    assert.equal(summarizeSpeakers(transcript).groups.length,4);
    assert.match(transcript.segments[0]!.text,/测试/);
    assert.equal(transcript.segments[0]!.speaker,transcript.segments.at(-1)!.speaker);
  });
}

test('transcription preflight requires the chosen speech model or a permitted server and detector', () => {
  const s = defaultSettings();
  const detector = { id:'vad',kind:'vad',installed:true };
  const models = [{id:s.speechModel,kind:'asr',installed:false},detector];
  assert.equal(speechReadiness(s, models).ready,false);
  models[0]!.installed = true;
  assert.equal(speechReadiness(s,models).ready,true);
  s.speechModel = CUSTOM_SPEECH;
  s.speechServer = {url:'http://localhost:8080',model:'test'};
  assert.equal(speechReadiness(s,models).selected,detector);
  assert.equal(speechReadiness(s,models.slice(0,1)).ready,false);
  assert.equal(speechReadiness({...s,localOnly:true},models).ready,false);
});
