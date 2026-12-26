// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRecording, writeWorkflowJson } from '../src/core/library.ts';
import { createProject } from '../src/core/projects.ts';
import { askQuestion } from '../src/core/questions.ts';
import { readSearchIndex } from '../src/main/search-index.ts';
import { tempDir } from './export-fixture.test.ts';
import { buildSearchIndex, rankSearch, searchActions, type SearchEntry } from '../src/core/search.ts';
import { NOTES_SCHEMA } from '../src/core/constants.ts';
import type { Fact, MeetingNotes, OwnerQuestion } from '../src/core/schemas.ts';
import { SETTINGS_SECTIONS } from '../src/shared/routes.ts';
import { node, workflow } from './helpers.ts';

const row = (id: string, title: string, detail = '', project: string | null = null): SearchEntry =>
  ({ id, kind: 'recording', title, detail, project, draft: false, route: { view: 'recording', id } });

test('ranks an exact title above a prefix, above other titles and supporting text', () => {
  const rows = [row('detail', 'Project guide', 'Café'), row('inside', 'The CAFÉ handbook'), row('prefix', 'Cafe handbook'), row('exact', 'Café')];
  assert.deepEqual(rankSearch(rows, 'CAFE').map(r => r.id), ['exact', 'prefix', 'inside', 'detail']);
  assert.deepEqual(rankSearch(rows, 'cáf', 2).map(r => r.id), ['prefix', 'exact']);
  assert.deepEqual(rankSearch(rows, 'unrelated'), []);
});

test('searches across words and fields and keeps stable ties without changing the input', () => {
  const rows = [row('a', 'Review release', '', 'Payments'), row('b', 'Review release', '', 'Payments'), row('c', 'Review checkout')];
  assert.deepEqual(rankSearch(rows, 'pay rel').map(r => r.id), ['a', 'b']);
  assert.deepEqual(rankSearch(rows, 'pay rel missing'), []);
  assert.deepEqual(rankSearch(rows, ' ', 1), [rows[0]]);
  assert.deepEqual(rankSearch(rows, ' -- '), []);
  assert.deepEqual(rankSearch(rows, '', 0), []);
  assert.deepEqual(rows.map(r => r.id), ['a', 'b', 'c']);
  rows[0]!.title = 'New title';
  assert.deepEqual(rankSearch(rows, 'pay rel').map(r => r.id), ['b']);
});

test('search actions cover both recording modes, import and every live Settings section', () => {
  const actions = searchActions();
  assert.deepEqual(rankSearch(actions, 'record')[0]?.route, { view: 'record', mode: 'screen' });
  assert.deepEqual(rankSearch(actions, 'paste link')[0]?.route, { view: 'record', mode: 'link' });
  assert.deepEqual(rankSearch(actions, 'import')[0]?.route, { view: 'import' });
  assert.deepEqual(rankSearch(actions, 'cloud endpoint')[0]?.route, { view: 'settings', section: 'engines' });
  for (const term of ['mp4', 'WebM']) assert.deepEqual(rankSearch(actions, term)[0]?.route, { view: 'import' });
  for (const term of ['VTT', 'srt']) assert.deepEqual(rankSearch(actions, term)[0]?.route, { view: 'meetings' });
  assert.deepEqual(actions.flatMap(a => a.route.view === 'settings' ? [a.route.section] : []), SETTINGS_SECTIONS);
});

test('builds exact local destinations, labels drafts and omits dismissed items, history and private recording details', () => {
  const wf = workflow([node('s', 'start'), node('a', 'action', 'Click **Save**'), node('e', 'end')], [], { sources: [
    { recordingId: 'r', title: 'Morning', taskId: 't', start: 0, end: 3, mode: 'shown' },
    { recordingId: 's', title: 'Evening', taskId: 't', start: 0, end: 4, mode: 'shown' },
  ] });
  const question = (id: string, status: OwnerQuestion['status']) => ({ id, status, question: 'Who deploys?' } as OwnerQuestion);
  const fact = (id: string, status: Fact['status']) => ({ id, status, text: 'Two reviews', kind: 'rule', history: [{ text: 'Hidden old text' }] } as Fact);
  const session = { id: 'r', title: 'Morning', project: 'pay', notes: 'Practice', link: { url: 'https://private.example/secret-path' } };
  const notes: MeetingNotes = {
    schema: NOTES_SCHEMA, recordingId: 'r', summary: 'Review handover', topics: ['checks'], createdAt: '2026-11-01', people: [], workflows: [],
    decisions: [{ id:'1', text:'Deploy today', t: 5, quote: null, madeBy:'Élodie', taskId:null }],
    actions: [{ id:'1', text:'Get permission', owner:'Rui', due:'Friday', t: 6, quote:null, taskId:null }],
    facts: [{ id:'1', kind:'risk', text:'Timeouts', speaker:'Yan', t: 7, quote:null, taskId:null }],
    qa: [{ id:'1', question:'Which gate?', answer:'Canary', asker:'Rui', answerer:'Yan', t:9, answerT:10, taskId:null }],
  };
  const entries = buildSearchIndex({
    workflows: [{ workflow: wf, questions: [question('q', 'open'), question('old', 'dismissed')] }],
    projects: [{ project: { slug:'pay', title:'Payments', facts:[fact('f', 'draft'), fact('old', 'rejected')] },
      asks: [{ id:'ask', question:'Who reviews?', answer:'Leads', by:'Rui' }] },
      { project: {slug:'ops', title:'Operations', facts:[]}, asks:[] }],
    recordings: [{ session, notes }, { session: { ...session, id:'s', project:'ops' }, notes:null }],
  });
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  assert.equal(entries.find(e => e.kind === 'workflow')?.project, 'Payments · Operations');
  const step = entries.find(e => e.kind === 'step');
  assert.equal(step?.title, 'Click Save');
  assert.equal(step?.draft, true);
  assert.deepEqual(step?.route, { view:'workflow', slug:wf.slug, tab:'steps', nodeId:'a' });
  assert.deepEqual(rankSearch(entries, 'who deploys')[0]?.route, { view:'workflow', slug:wf.slug, tab:'automation', questionId:'q' });
  assert.deepEqual(rankSearch(entries, 'who reviews')[0]?.route, { view:'project', slug:'pay', tab:'ask', askId:'ask' });
  assert.deepEqual(rankSearch(entries, 'two reviews')[0]?.route, { view:'project', slug:'pay', tab:'knowledge', factId:'f' });
  assert.equal(rankSearch(entries, 'two reviews')[0]?.draft, true);
  for (const [query, noteId] of [['checks','summary'], ['elodie','decision:1'], ['friday','action:1'], ['timeouts','fact:1'], ['canary','qa:1']]) {
    assert.deepEqual(rankSearch(entries, query!)[0]?.route, { view:'recording', id:'r', noteId });
  }
  assert.doesNotMatch(JSON.stringify(entries), /secret-path|Hidden old text|dismissed|"old"/);
});

test('on-disk search reads only named records inside the chosen library and handles malformed notes', async () => {
  const scratch = await tempDir('vl-search-');
  const library = join(scratch, 'library');
  await mkdir(library);
  assert.deepEqual(await readSearchIndex(library), []);
  const p = await createProject(library, 'Operations');
  const r = await createRecording(library, 'Production handover', { project:p.slug, link:{url:'https://private.example/link-token', pageTitle:null} });
  const wf = workflow([node('s0', 'action', 'Check health')], [], { sources:[{ recordingId:r.id, title:r.session.title, taskId:'1', start:0, end:1, mode:'shown' }] });
  await writeWorkflowJson(library, wf);
  const { question } = await askQuestion(library, wf.slug, {question:'Which cluster?', source:'reviewer', by:null, why:null, nodeId:'s0'});
  await writeFile(join(r.dir, 'notes.json'), '{');
  await writeFile(join(r.dir, '.vl', 'transcribe.json'), JSON.stringify({text:'Private transcript'}));
  const outside = join(scratch, 'other-workflow');
  await mkdir(outside);
  await writeFile(join(outside, 'workflow.json'), JSON.stringify({ ...wf, title:'Outside material' }));
  await symlink(outside, join(library, 'workflows', 'linked'), 'dir');
  const rows = await readSearchIndex(library);
  assert.deepEqual(rankSearch(rows, 'which cluster')[0]?.route, {view:'workflow',slug:wf.slug,tab:'automation',questionId:question.id});
  assert.equal(rankSearch(rows, 'production handover')[0]?.project, 'Operations');
  assert.equal(rankSearch(rows, 'check health')[0]?.draft, true);
  assert.doesNotMatch(JSON.stringify(rows), /Outside material|Private transcript|link-token/);
});
