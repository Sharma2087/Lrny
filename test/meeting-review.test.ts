// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile, symlink, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { projectKnowledgeFile, assertKnowledgeFileCurrent } from '../src/core/project-knowledge-file.ts';
import { createProject } from '../src/core/projects.ts';
import { linkAgentFolder } from '../src/core/agent-folders.ts';
import { createMeeting, reviewItem, setItemAside, suggestOutcomes, addSuggestions, fromProcessedEvidence } from '../src/core/meeting-review.ts';
import { approveHandoff, copyHandoff, deleteMeeting, getMeeting, getProjectHandoff, importMeetingFile, listHandoffs, listMeetings, meetingFromRecording, previewHandoff, storeMeeting, updateMeeting } from '../src/core/meeting-store.ts';
import { renderHandoff } from '../src/core/export/meeting-handoff.ts';
import { FakeProvider } from '../src/core/llm/fake.ts';
import { handoffProblem, surroundingPassages } from '../src/shared/meeting.ts';
import { parseHash, routeHash } from '../src/shared/routes.ts';
import type { MeetingItem, MeetingReview, Transcript } from '../src/core/schemas.ts';
import { workflow, node } from './helpers.ts';

const transcript: Transcript = {
  source: 'imported',
  model: null,
  segments: [
    { start: 720, end: 750, speaker: 'Private Speaker', channel: null, text: 'Compare the original payment reference with the receipt.' },
    { start: 755, end: 780, speaker: 'Another Speaker', channel: null, text: 'Stop on a mismatch and ask the returns lead.' },
    { start: 3500, end: 3600, speaker: null, channel: null, text: 'Confidential supplier negotiation.' },
  ]
};
const make = () => createMeeting('Private supplier call', structuredClone(transcript));
const outcome = (): MeetingItem => ({
  id: randomUUID(),
  kind: 'procedure',
  title: 'Check a return',
  context: 'Use for an unmatched receipt.',
  lines: ['Find the original payment.', 'Compare references.'],
  check: 'The references agree.',
  decision: { condition: 'Do the references agree?', yes: 'Continue the review.', no: 'Stop and ask the returns lead.' },
  question: 'Which role owns a mismatch?',
  answer: 'Ask the returns lead.',
  cues: [0, 1],
  savedTo: null
});
async function workspace(t: { after: (cb: () => Promise<void>) => unknown }) {
  const scratch = resolve('runs', 'meeting-test');
  await mkdir(scratch, { recursive: true });
  const library = await mkdtemp(join(scratch, 'case-'));
  t.after(() => rm(library, { recursive: true, force: true }));
  return library;
}

test('setting a draft aside saves its edits in one revision and keeps them private until restored', async t => {
  const lib = await workspace(t);
  await createProject(lib, 'Returns');
  const original = outcome();
  const stored = await storeMeeting(lib, reviewItem(make(), original));
  const edits = { ...original, title: 'Corrected receipt procedure', answer: 'Stop and ask the duty lead.', cues: [1, 0, 1] };
  const next = await updateMeeting(lib, stored.id, stored.version, current => setItemAside(current, original.id, true, edits));
  assert.equal(next.version, stored.version + 1);
  assert.deepEqual(next.setAside, [original.id]);
  const route = { id: next.id, version: next.version, item: original.id, project: 'returns' };
  await assert.rejects(previewHandoff(lib, route), /private outcome/);
  await assert.rejects(updateMeeting(lib, stored.id, stored.version, current => setItemAside(current, original.id, true, original)), /changed/);
  const restored = await updateMeeting(lib, next.id, next.version, current => setItemAside(current, original.id, false));
  assert.deepEqual(restored.items[0], { ...edits, cues: [0, 1] });
  const preview = await previewHandoff(lib, { ...route, version: restored.version });
  assert.match(preview.markdown, /Stop and ask the duty lead/);
  assert.deepEqual(await listHandoffs(lib, 'returns'), []);
});

test('invalid edits cannot move another outcome, lose a recorded question, or alter the saved version', async t => {
  const lib = await workspace(t);
  const item = outcome();
  const saved = await storeMeeting(lib, reviewItem(make(), item));
  for (const bad of [{ ...item, cues: [99] }, { ...item, question: null }, outcome()]) {
    await assert.rejects(updateMeeting(lib, saved.id, saved.version, current => setItemAside(current, item.id, true, bad)),
      /missing|recorded question|belong/);
  }
  assert.deepEqual(await getMeeting(lib, saved.id), saved);
  assert.throws(() => setItemAside(saved, item.id, false, item), /belong/);
  assert.throws(() => setItemAside({ ...saved, items: [{ ...item, savedTo: 'returns' }] }, item.id, true, item), /private/);
});

test('canonical revision includes speaker and time, is independent of downstream models, and retains the hour-end cue', async () => {
  const m = make();
  assert.equal(m.revision, make().revision);
  assert.equal(m.transcript.segments.at(-1)?.end, 3600);
  const changed = structuredClone(transcript);
  changed.segments[0]!.speaker = null;
  assert.notEqual(createMeeting('same', changed).revision, m.revision);
  const fake = new FakeProvider(() => ({ outcomes: [outcome()] }));
  const drafts = await suggestOutcomes(m, fake);
  assert.equal(fake.calls.length, 1);
  assert.doesNotMatch(fake.calls[0]!.prompt, /Private Speaker|Another Speaker|Private supplier call/);
  assert.match(fake.calls[0]!.prompt, /supplier negotiation/);
  const withDrafts = addSuggestions(m, drafts);
  assert.equal(withDrafts.revision, m.revision);
  assert.equal(addSuggestions(withDrafts, drafts).items.length, 1);
  assert.equal((await suggestOutcomes(m, new FakeProvider(() => ({ outcomes: [] })))).length, 0);
});
test('a late batch cannot cite an earlier passage or invent an index', async () => {
  const m = make();
  m.transcript.segments[0]!.text = 'x'.repeat(15980);
  const model = new FakeProvider((_r, i) => ({ outcomes: i === 0 ? [] : [{ ...outcome(), cues: [0] }] }));
  await assert.rejects(suggestOutcomes(m, model), /unavailable passage/);
  await assert.rejects(suggestOutcomes(make(), new FakeProvider(() => ({ outcomes: [{ ...outcome(), cues: [99] }] }))), /unavailable/);
});
test('export blocks unanswered questions, incomplete branches and one-time actions; renders reviewed branch labels safely', () => {
  const item = outcome();
  assert.match(handoffProblem({ ...item, answer: '' })!, /question/);
  assert.throws(() => renderHandoff({ ...item, kind: 'action' }), /One-time/);
  assert.throws(() => renderHandoff({ ...item, decision: { condition: '?', yes: 'Continue', no: '' } }), /both decision/);
  const doc = renderHandoff({ ...item, decision: { condition: 'Ready? "ok"', yes: 'Proceed', no: 'Stop' }, lines: ['Token sk-proj-' + 'x'.repeat(30)] }).markdown;
  assert.match(doc, /mermaid/);
  assert.match(doc, /class condition decisionNode/);
  assert.match(doc, /Ready\? #quot;ok#quot;/);
  assert.doesNotMatch(doc, /sk-proj-|Private Speaker|supplier negotiation/);
});
test('timed import strips label fields when requested and handles a blank transcript', async t => {
  const lib = await workspace(t);
  const file = join(lib, 'meeting.vtt');
  await writeFile(file, 'WEBVTT\n\n00:12:00.000 --> 00:12:05.000\n<v Sam>Compare references.\n');
  assert.equal((await importMeetingFile(file, false)).transcript.segments[0]?.speaker, null);
  assert.equal((await importMeetingFile(file, true)).transcript.segments[0]?.speaker, 'Sam');
  await writeFile(file, 'WEBVTT\n');
  await assert.rejects(importMeetingFile(file, false), /No timed speech/);
});
test('two-project rehearsal publishes exactly the preview, leaves unrelated content private, and copies to only one linked target', async t => {
  const lib = await workspace(t);
  await createProject(lib, 'Returns');
  await createProject(lib, 'Suppliers');
  const code = join(lib, 'code');
  await mkdir(code);
  await linkAgentFolder(lib, 'returns', code, { agents: true, claude: false });
  const item = outcome();
  let m = await storeMeeting(lib, reviewItem(make(), item));
  const route = { id: m.id, version: m.version, item: item.id, project: 'returns' };
  const p = await previewHandoff(lib, route);
  assert.deepEqual(await listHandoffs(lib, 'returns'), []);
  await assert.rejects(approveHandoff(lib, { ...route, project: 'suppliers' }, p.token), /Preview/);
  m = await approveHandoff(lib, route, p.token);
  assert.equal(m.items[0]?.savedTo, 'returns');
  assert.equal(await readFile(p.path, 'utf8'), p.markdown);
  assert.deepEqual(await listHandoffs(lib, 'suppliers'), []);
  assert.equal((await listHandoffs(lib, 'returns')).length, 1);
  assert.equal((await getProjectHandoff(lib, 'returns', p.name)).markdown, p.markdown);
  const target = { agent: 'agents' as const, folder: code };
  const dest = await copyHandoff(lib, 'returns', p.name, target);
  await assert.rejects(readFile(dest.path), { code: 'ENOENT' });
  await assert.rejects(copyHandoff(lib, 'returns', p.name, { ...target, agent: 'claude' }), /enabled agent/);
  await assert.rejects(copyHandoff(lib, 'returns', p.name, target, 'wrong'), /preview/i);
  await copyHandoff(lib, 'returns', p.name, target, dest.token);
  await copyHandoff(lib, 'returns', p.name, target, dest.token);
  assert.deepEqual(await readdir(join(code, '.agents', 'skills', p.name)), ['SKILL.md']);
  assert.equal(await readFile(dest.path, 'utf8'), p.markdown);
  assert.doesNotMatch(p.markdown, /supplier|Private Speaker|00:|Another Speaker/i);
  await writeFile(dest.path, 'Team edit');
  await assert.rejects(copyHandoff(lib, 'returns', p.name, target, dest.token), /preserved/);
  assert.equal(await readFile(dest.path, 'utf8'), 'Team edit');
  await deleteMeeting(lib, m.id, m.version);
  assert.deepEqual(await listMeetings(lib), []);
  assert.equal(await readFile(p.path, 'utf8'), p.markdown);
});
test('stale reviews, concurrent edits, invalid citations, and symlinked destinations cannot publish', async t => {
  const lib = await workspace(t);
  await createProject(lib, 'Returns');
  const m = await storeMeeting(lib, make());
  const i = outcome();
  assert.throws(() => reviewItem(m, { ...i, cues: [87] }), /missing/);
  const writes = await Promise.allSettled([1, 2].map(() => updateMeeting(lib, m.id, m.version, current => reviewItem(current, i))));
  assert.equal(writes.filter(r => r.status === 'fulfilled').length, 1);
  const current = await getMeeting(lib, m.id);
  const r = { id: m.id, item: i.id, version: current.version, project: 'returns' };
  const p = await previewHandoff(lib, r);
  await symlink(lib, join(lib, 'projects', 'returns', 'handoffs'));
  await assert.rejects(approveHandoff(lib, r, p.token), /link/);
  assert.equal((await getMeeting(lib, m.id)).items[0]?.savedTo, null);
  await assert.rejects(approveHandoff(lib, { ...r, version: m.version }, p.token), /changed/);
  await assert.rejects(previewHandoff(lib, { ...r, project: '../other' }));
});
test('recording review reuses canonical local evidence and refuses cross-meeting workflow text', async t => {
  const lib = await workspace(t);
  const dir = join(lib, 'recordings', 'one');
  await mkdir(join(dir, '.vl'), { recursive: true });
  await writeFile(join(dir, 'session.json'), JSON.stringify({ id: 'one', title: 'Case', status: 'processed' }));
  await writeFile(join(dir, '.vl', 'transcribe.json'), JSON.stringify(transcript));
  const source = { recordingId: 'one', title: 'Case', taskId: 't1', start: 720, end: 780, mode: 'described' as const };
  const wf = workflow([node('check', 'check', 'Compare references', { evidence: [{ t: 730, kind: 'speech', grade: 'high', recordingId: 'one', frameId: null, clickId: null, qaId: null, quote: 'reference' }] })], [], { sources: [source] });
  await writeFile(join(dir, '.vl', 'assemble.json'), JSON.stringify({ workflows: [wf] }));
  const m = await meetingFromRecording(lib, 'one', false);
  assert.equal(m.items.length, 1);
  assert.equal(m.transcript.segments[0]?.speaker, null);
  assert.equal(fromProcessedEvidence(m, [{ ...wf, sources: [source, { ...source, recordingId: 'another' }] }], null, 'one').length, 0);
  assert.deepEqual(parseHash(routeHash({ view: 'meetings', id: m.id })), { view: 'meetings', id: m.id });
});

test('cross-window contradictions block publication and retain the private citations for both sides', async () => {
  const m = make();
  m.transcript.segments[0]!.text = 'a'.repeat(15950);
  const model = new FakeProvider(req => {
    if (req.schemaName === 'meeting_conflicts_v1') return { conflicts: [{ first: 0, second: 1, question: 'Which regional limit is approved?' }] };
    const rows = JSON.parse(req.prompt) as { cue: number }[];
    return { outcomes: [{ ...outcome(), title: 'Limit ' + rows[0]!.cue, question: null, cues: [rows[0]!.cue] }] };
  });
  const addressed = await suggestOutcomes(m, model);
  assert.equal(model.calls.length, 3);
  assert.equal(addressed.length, 2);
  const staged = addSuggestions(m, addressed);
  for (const item of staged.items) {
    assert.equal(item.question, 'Which regional limit is approved?');
    assert.deepEqual(item.cues, [0, 1]);
    assert.throws(() => renderHandoff(item), /question/);
    assert.throws(() => reviewItem(staged, { ...item, question: null }), /Keep the recorded question/);
  }
});

test('private review and project approval receipts detect file drift; private reviews are excluded from the agent file reader', async t => {
  const lib = await workspace(t);
  await createProject(lib, 'Returns');
  const item = outcome();
  const m = await storeMeeting(lib, reviewItem(make(), item));
  const { openLibrary } = await import('../src/mcp/safe-fs.ts');
  const reader = await openLibrary(lib);
  await assert.rejects(reader.readText('.meeting-reviews', m.id, 'review.json'), /not served/);
  const route = { id: m.id, version: m.version, item: item.id, project: 'returns' };
  const file = await previewHandoff(lib, route);
  await approveHandoff(lib, route, file.token);
  await writeFile(file.path, 'Unapproved replacement');
  await assert.rejects(getProjectHandoff(lib, 'returns', file.name), /changed on disk/);
  const altered = await getMeeting(lib, m.id);
  altered.transcript.segments[0]!.text = 'Different source';
  await writeFile(join(lib, '.meeting-reviews', m.id, 'review.json'), JSON.stringify(altered));
  await assert.rejects(getMeeting(lib, m.id), /transcript changed/);
});
test('private analysis validates the visible endpoint and the local-only setting before sending', async () => {
  const { defaultSettings, engine } = await import('../src/core/settings.ts');
  const { meetingEngine } = await import('../src/core/meeting-engine.ts');
  const s = defaultSettings();
  assert.equal(meetingEngine(s).allowed, false);
  s.engines.reasoning = engine('openai', 'pilot', { baseUrl: 'http://127.0.0.1:11434/v1' });
  s.localOnly = true;
  const local = meetingEngine(s);
  assert.ok(local.allowed && local.local);
  s.engines.reasoning.baseUrl = 'https://models.example.test/v1';
  assert.equal(meetingEngine(s).allowed, false);
  s.localOnly = false;
  const company = meetingEngine(s);
  assert.ok(company.allowed && !company.local);
  assert.notEqual(company.token, local.token);
  for (const baseUrl of ['http://models.example.test/v1', 'https://alice:secret@models.example.test/v1', 'https://models.example.test/v1?token=secret']) {
    s.engines.reasoning.baseUrl = baseUrl;
    assert.equal(meetingEngine(s).allowed, false);
  }
});

test('two outcomes from one transcript go to separate projects without their neighboring evidence', async t => {
  const library = await workspace(t);
  await createProject(library, 'Returns');
  await createProject(library, 'Procurement');
  const procedure = outcome();
  const policy = { ...outcome(), kind: 'knowledge' as const, title: 'Supplier terms', context: 'In supplier negotiations.', lines: ['The buyer reviews renewal terms.'], decision: null, check: '', question: null, answer: '', cues: [2] };
  let meeting = await storeMeeting(library, reviewItem(reviewItem(make(), procedure), policy));
  for (const [item, project] of [[procedure,'returns'], [policy,'procurement']] as const) {
    const route = { id: meeting.id, version: meeting.version, project, item: item.id };
    const file = await previewHandoff(library, route);
    meeting = await approveHandoff(library, route, file.token);
    const bytes = await readFile(file.path, 'utf8');
    if (project === 'returns') assert.doesNotMatch(bytes, /buyer|supplier/i);
    else assert.doesNotMatch(bytes, /receipt|payment|returns lead/i);
  }
  assert.deepEqual(meeting.items.map(item => item.savedTo), ['returns', 'procurement']);
});

test('an OpenAI-compatible loopback service receives masked text and writes a local audit record', async t => {
  const {createServer} = await import('node:http');
  const {OpenAIProvider} = await import('../src/core/llm/openai.ts');
  const {withAudit,readSent} = await import('../src/core/llm/audit.ts');
  const {engine} = await import('../src/core/settings.ts');
  const {engineDestination} = await import('../src/core/llm/destination.ts');
  const library = await workspace(t);
  const received: string[] = [];
  const server = createServer(async(req,res)=>{
    let body='';for await (const chunk of req) body+=chunk;
    received.push(body);
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({model:'fixture',choices:[{message:{content:JSON.stringify({outcomes:[]})}}],usage:{prompt_tokens:10,completion_tokens:3}}));
  });
  await new Promise<void>((resolve,reject)=>{server.on('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
  const address=server.address();assert.ok(address&&typeof address==='object');
  const cfg=engine('openai','fixture',{baseUrl:'http://127.0.0.1:'+address.port+'/v1'});
  const file=join(library,'sent.jsonl');
  const gated=withAudit(new OpenAIProvider(cfg,{env:{},retries:0}),file,engineDestination(cfg));
  const privateInput=make();
  privateInput.transcript.segments[0]!.text+=' sk-proj-'+'q'.repeat(30);
  assert.deepEqual(await suggestOutcomes(privateInput,gated),[]);
  assert.equal(received.length,1);assert.match(received[0]!,/secret removed/);
  assert.doesNotMatch(received[0]!,/sk-proj-|Private Speaker|Another Speaker|Private supplier call/);
  const log=await readSent(file);assert.equal(log.requests,1);assert.equal(log.where[0]?.local,true);assert.equal(log.images,0);
});

test('a hosted project file includes only receipt-verified outcomes assigned to this project', async t => {
  const lib = await workspace(t);
  await createProject(lib, 'Returns');
  await createProject(lib, 'Suppliers');
  const m = make();
  const item = outcome();
  const privateItem = { ...outcome(), title: 'Unpublished alternative' };
  await storeMeeting(lib, { ...m, items: [item, privateItem] });
  const route = { id: m.id, version: m.version, item: item.id, project: 'returns' };
  const before = await projectKnowledgeFile(lib, 'returns');
  const preview = await previewHandoff(lib, route);
  await approveHandoff(lib, route, preview.token);
  const approved = await projectKnowledgeFile(lib, 'returns');
  assert.throws(() => assertKnowledgeFileCurrent(approved, before.token), /Refresh/);
  assert.doesNotThrow(() => assertKnowledgeFileCurrent(approved, approved.token));
  assert.match(approved.text, /### Check a return/);
  assert.match(approved.text, /flowchart TD/);
  assert.match(approved.text, /Stop and ask the returns lead/);
  assert.doesNotMatch(approved.text, /Unpublished alternative|Private Speaker|Private supplier call|Confidential supplier|\.approved\.sha256/);
  assert.doesNotMatch((await projectKnowledgeFile(lib, 'suppliers', true)).text, /Check a return/);
  await writeFile(preview.path, 'unapproved replacement');
  await assert.rejects(projectKnowledgeFile(lib, 'returns'), /changed on disk/);
});

test('surrounding passages preserve exact citations, clip to the transcript and merge overlapping context', () => {
  const indices = [6, 1, 1, 2, -1, 9];
  assert.deepEqual(surroundingPassages(indices, 7), [
    { index: 0, cited: false }, { index: 1, cited: true }, { index: 2, cited: true },
    { index: 3, cited: false }, { index: 5, cited: false }, { index: 6, cited: true },
  ]);
  assert.deepEqual(surroundingPassages([0], 1), [{ index: 0, cited: true }]);
  assert.deepEqual(surroundingPassages([], 0), []);
  assert.deepEqual(indices, [6, 1, 1, 2, -1, 9]);
});
