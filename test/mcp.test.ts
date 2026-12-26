// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The MCP server: tools over an in-memory transport and over a spawned stdio process; only library files are served.
import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writePack } from '../src/core/export/pack.ts';
import { applyReconcile, reviewFact } from '../src/core/knowledge.ts';
import { blankSession, writeSession } from '../src/core/library.ts';
import { writeProject } from '../src/core/projects.ts';
import { readQuestions, recordAnswer } from '../src/core/questions.ts';
import { AUTOMATION_SCHEMA, PROJECT_SCHEMA, type Automation } from '../src/core/schemas.ts';
import { inboxForReview, saveIntake } from '../src/core/learning-store.ts';
import { readProject, updateProject } from '../src/core/projects.ts';
import { stepGuidePrompt } from '../src/shared/project-scope.ts';
import { createMcpServer } from '../src/mcp/server.ts';
import { branchEndWorkflow, fakeRecording, tempDir, triageWorkflow } from './export-fixture.test.ts';

type Item = { type: string; text?: string; data?: string; mimeType?: string };
type Result = { content: Item[]; isError?: boolean };

const clients: Client[] = [];
after(async () => {
  for (const c of clients) await c.close().catch(() => {});
});

async function library() {
  const lib = await tempDir('vl-mcp-');
  const rec = await fakeRecording(lib);
  await writePack(lib, triageWorkflow({ status: 'approved', approvedAt: '2026-10-02T00:00:00.000Z' }), { recordings: [rec] });
  await writePack(lib, branchEndWorkflow(), { recordings: [rec] });
  return lib;
}

async function connect(lib: string): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(lib, { log: () => {} });
  await server.connect(serverSide);
  const client = new Client({ name: 'vl-test', version: '1.0.0' });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Result> {
  return (await client.callTool({ name, arguments: args })) as Result;
}

const firstText = (r: Result) => r.content.find((c) => c.type === 'text')?.text ?? '';

const TOOLS = ['check_workflow_access', 'get_automation_brief', 'get_knowledge', 'get_project_knowledge', 'get_step', 'get_workflow', 'list_projects', 'report_gap', 'report_workflow_result', 'search_workflows'];

test('lists the tools: only owner feedback tools can write', async () => {
  const client = await connect(await library());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), TOOLS);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, !['report_gap', 'report_workflow_result'].includes(t.name), t.name);
  assert.equal(tools.find((t) => t.name === 'report_gap')?.annotations?.destructiveHint, false);
  assert.match(client.getInstructions() ?? '', /Only workflows approved/);
  assert.match(client.getInstructions() ?? '', /report_gap/);
});

test('search_workflows ranks by error text, apps and steps; empty query lists all', async () => {
  const client = await connect(await library());
  const oom = JSON.parse(firstText(await call(client, 'search_workflows', { query: 'build failed with OOMKilled' })));
  assert.equal(oom.results[0].slug, 'triage-a-failed-build');
  assert.equal(oom.results[0].status, 'approved');
  assert.ok(oom.results[0].matched.includes('whenToUse'));
  assert.equal(oom.results[0].skill, 'workflows/triage-a-failed-build/SKILL.md');
  const quarantine = JSON.parse(firstText(await call(client, 'search_workflows', { query: 'quarantine flaky test' })));
  assert.ok(quarantine.results.every((r: { status: string }) => r.status === 'approved'));
  const all = JSON.parse(firstText(await call(client, 'search_workflows', { query: '', limit: 10 })));
  assert.equal(all.results.length, 1);
  assert.equal(all.results[0].status, 'approved', 'approved first');
  const none = JSON.parse(firstText(await call(client, 'search_workflows', { query: 'zebra spreadsheet' })));
  assert.deepEqual(none.results, []);
  assert.match(none.note, /No recorded workflow matches/);
});

test('get_workflow returns SKILL.md, workflow.json or steps.md', async () => {
  const client = await connect(await library());
  assert.match(firstText(await call(client, 'get_workflow', { slug: 'triage-a-failed-build' })), /^---\nname: triage-a-failed-build/);
  const json = JSON.parse(firstText(await call(client, 'get_workflow', { slug: 'triage-a-failed-build', format: 'json' })));
  assert.equal(json.schema, 'visuallearner/workflow@1');
  assert.match(firstText(await call(client, 'get_workflow', { slug: 'triage-a-failed-build', format: 'steps' })), /Triage a failed build/);
  for (const [tool, args] of [
    ['check_workflow_access', {}], ['get_workflow', { format: 'steps' }], ['get_step', { stepId: 'n1' }], ['get_knowledge', {}], ['get_automation_brief', {}],
    ['report_gap', { question: 'Is this ready yet?' }],
  ] as const) {
    const draft = await call(client, tool, { slug: 'handle-a-failing-test', ...args });
    assert.equal(draft.isError, true, tool);
    assert.match(firstText(draft), /waiting for review/);
  }
  const missing = await call(client, 'get_workflow', { slug: 'nope' });
  assert.equal(missing.isError, true);
  assert.match(firstText(missing), /search_workflows/);
});

test('service access discovery and comparison use the approved revision and current-session capabilities', async () => {
  const lib = await library();
  const wf = triageWorkflow({ status:'approved', approvedAt:'2026-10-02T00:00:00.000Z' });
  const n = wf.nodes.find(n => n.type === 'action')!;
  n.serviceUse = { service:'Gmail', tool:null, component:'Messages', scope:'Operations', operations:['read','send'] };
  n.surfaces = [{kind:'origin',value:'https://mail.google.com'}];
  await writePack(lib, wf, {recordings:[]});
  const client = await connect(lib);
  const slug = wf.slug;
  const first = JSON.parse(firstText(await call(client,'check_workflow_access',{slug})));
  const r = first.requirements.find((r: {step:string}) => r.step===n.id);
  assert.deepEqual(r.identities,['provider:google/gmail']);
  const args = { slug,version:first.version,stepIds:[n.id],inventoryComplete:true,
    capabilities:[{identity:'origin:https://gmail.googleapis.com',service:'Gmail',component:'Messages',scope:'Operations',operations:['read'],tool:'gmail_search',targetConfirmed:true}] };
  const reply = JSON.parse(firstText(await call(client,'check_workflow_access',args)));
  assert.deepEqual(reply.results.map((x: {status:string})=>x.status),['available','missing']);
  assert.equal(reply.questions.length,1);assert.match(reply.questions[0],/send/);
  const route = { slug, version: first.version, edgeIds: ['e1','e2','e3','e5','e8','e9','e10','e11'] };
  const selected = JSON.parse(firstText(await call(client,'check_workflow_access',route)));
  assert.equal(selected.selection.kind, 'path');
  assert.deepEqual(selected.selection.confirmSteps, [n.id]);
  assert.deepEqual(selected.requirements.map((row: { step: string }) => row.step), ['n1','n2','d1','n5','n6','n8','n9']);
  for (const change of [{ edgeIds: ['e1'] }, { edgeIds: ['e1','e5'] }, { version: first.version + 1 }, { version: undefined }, { stepIds: [n.id] }]) {
    assert.equal((await call(client, 'check_workflow_access', { ...route, ...change })).isError, true);
  }
  const id = 'access-test';
  const now = new Date().toISOString();
  await writeProject(lib,{schema:PROJECT_SCHEMA,slug:id,title:'Access test',description:'',createdAt:now,updatedAt:now,merged:[],facts:[]});
  const rec = wf.sources[0]!.recordingId;
  await writeSession(join(lib,'recordings',rec),blankSession(rec,'Case',{project:id}));
  assert.ok(!(await call(client,'check_workflow_access',{...args,project:id})).isError);
  assert.match(firstText(await call(client,'get_project_knowledge',{project:id,includeServices:true})),/provider:google\/gmail/);
  await writeSession(join(lib,'recordings',rec),blankSession(rec,'Case',{project:'another-team'}));
  assert.equal((await call(client,'check_workflow_access',{...args,project:id})).isError,true);
  assert.doesNotMatch(firstText(await call(client,'get_project_knowledge',{project:id,includeServices:true})),/Services in approved/);
  for(const changes of [{version:first.version+1},{stepIds:['unknown']},{version:undefined}]) {
    assert.equal((await call(client,'check_workflow_access',{...args,...changes})).isError,true);
  }
});

test('get_step returns the step fields and its screenshots as images', async () => {
  const client = await connect(await library());
  const r = await call(client, 'get_step', { slug: 'triage-a-failed-build', stepId: 'n3' });
  assert.ok(!r.isError);
  const text = firstText(r);
  assert.match(text, /^Step 3a\.1 of “Triage a failed build”: Raise the memory limit/);
  assert.match(text, /Type into \*\*Memory limit\*\* \(text field\)/);
  assert.match(text, /Value: `\{\{memory_limit\}\}` \(in the recording: `4096`\)/);
  assert.match(text, /Expect: The field shows 4096\./);
  assert.match(text, /Next: step 3a\.2 \(n4\)/);
  const images = r.content.filter((c) => c.type === 'image');
  assert.equal(images.length, 2, 'frame and zoom crop');
  assert.equal(images[0]?.mimeType, 'image/jpeg');
  assert.equal(Buffer.from(images[0]?.data ?? '', 'base64').toString(), 'JPEG-f004');
  assert.equal(Buffer.from(images[1]?.data ?? '', 'base64').toString(), 'JPEG-f004-zoom');
  // By step number, and the decision lists its branches.
  const d = await call(client, 'get_step', { slug: 'triage-a-failed-build', stepId: '3' });
  assert.match(firstText(d), /If OOMKilled: go to step 3a\.1 \(n3\)/);
  assert.match(firstText(d), /Q&A: What if it's not memory but a timeout\?/);
  const low = await call(client, 'get_step', { slug: 'triage-a-failed-build', stepId: 'step 3b.1' });
  assert.match(firstText(low), /Low confidence \(15%\)/);
  assert.match(firstText(low), /Screenshots: none in the pack/);
  const bad = await call(client, 'get_step', { slug: 'triage-a-failed-build', stepId: 'x9' });
  assert.equal(bad.isError, true);
  assert.match(firstText(bad), /Steps: 1 \(n1\), 2 \(n2\)/);
});

test('get_knowledge returns Q&A with asker and answerer, optionally filtered', async () => {
  const client = await connect(await library());
  const all = firstText(await call(client, 'get_knowledge', { slug: 'triage-a-failed-build' }));
  assert.match(all, /Q&A \(Alex → Maya, 0:58\): What if it's not memory but a timeout\?/);
  assert.match(all, /Warning \(0:41\): Don't restart the runner/);
  assert.match(all, /Applies to step 4\./);
  const filtered = firstText(await call(client, 'get_knowledge', { slug: 'triage-a-failed-build', query: 'runner logs' }));
  assert.match(filtered, /\(1 of 3\)/);
  assert.ok(!filtered.includes('Alex'));
});

test('path traversal and symlinks out of the library are rejected', async () => {
  const lib = await library();
  const outside = await tempDir('vl-outside-');
  // A pack folder that is a symlink to somewhere else.
  await mkdir(join(outside, 'evil'), { recursive: true });
  await writeFile(join(outside, 'evil', 'workflow.json'), JSON.stringify({ ...triageWorkflow(), slug: 'evil', title: 'Evil outside' }));
  await writeFile(join(outside, 'evil', 'SKILL.md'), 'SECRET SKILL');
  await symlink(join(outside, 'evil'), join(lib, 'workflows', 'evil'));
  // A frame inside a real pack that links outside.
  await writeFile(join(outside, 'secret.jpg'), 'SECRET-IMAGE');
  const frame = join(lib, 'workflows', 'triage-a-failed-build', 'frames', 'rec1', 'f001.jpg');
  await import('node:fs/promises').then((fs) => fs.rm(frame));
  await symlink(join(outside, 'secret.jpg'), frame);

  const client = await connect(lib);
  for (const slug of ['../recordings', '..', '/etc', 'workflows/../../x', '.hidden', 'a/b', 'evil']) {
    const r = await call(client, 'get_workflow', { slug });
    assert.equal(r.isError, true, slug);
    assert.ok(!firstText(r).includes('SECRET'), slug);
  }
  assert.match(firstText(await call(client, 'get_workflow', { slug: 'evil' })), /outside the library/);
  const search = JSON.parse(firstText(await call(client, 'search_workflows', { query: 'evil outside' })));
  assert.ok(!search.results.some((h: { slug: string }) => h.slug === 'evil'));
  const step = await call(client, 'get_step', { slug: 'triage-a-failed-build', stepId: 'n1' });
  assert.ok(!step.isError);
  const data = step.content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.data ?? '', 'base64').toString());
  assert.ok(!data.includes('SECRET-IMAGE'), 'symlinked frame not served');
  assert.ok(data.includes('JPEG-f002'), 'the real frame still is');
  assert.equal((await call(client, 'get_knowledge', { slug: '../x' })).isError, true);
  // Evidence that names an unsafe recording id is skipped, not served and not fatal.
  const odd = triageWorkflow({ slug: 'odd-ids', status: 'approved' });
  odd.nodes[1]!.evidence = [{ ...odd.nodes[1]!.evidence[0]!, recordingId: '../../outside' }];
  await writePack(lib, odd, { recordings: [] });
  const r = await call(client, 'get_step', { slug: 'odd-ids', stepId: 'n1' });
  assert.ok(!r.isError);
  assert.equal(r.content.filter((c) => c.type === 'image').length, 0);
});

test('over stdio in a spawned process: stdout carries only protocol messages', async () => {
  const lib = await library();
  const server = new URL('../src/mcp/server.ts', import.meta.url).pathname;
  const code = `import { startMcpServer } from ${JSON.stringify(server)}; const s = await startMcpServer({ library: ${JSON.stringify(lib)} }); console.log('noise that must not reach stdout'); await s.closed;`;
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--input-type=module', '-e', code], stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
  const client = new Client({ name: 'vl-stdio-test', version: '1.0.0' });
  const errors: Error[] = [];
  client.onerror = (e) => errors.push(e);
  await client.connect(transport);
  clients.push(client);
  const { tools } = await client.listTools();
  assert.equal(tools.length, TOOLS.length);
  const r = (await client.callTool({ name: 'search_workflows', arguments: { query: 'OOMKilled' } })) as Result;
  assert.equal(JSON.parse(firstText(r)).results[0].slug, 'triage-a-failed-build');
  const step = (await client.callTool({ name: 'get_step', arguments: { slug: 'triage-a-failed-build', stepId: 'n1' } })) as Result;
  assert.ok(step.content.some((c) => c.type === 'image'));
  await client.close();
  assert.deepEqual(errors, [], 'no unparseable output on stdout');
  assert.match(stderr, /noise that must not reach stdout/);
});

test('report_gap files one question per gap, inside the library only; the private question stays out of the published brief', async () => {
  const lib = await library();
  const client = await connect(lib);
  const none = firstText(await call(client, 'get_automation_brief', { slug: 'triage-a-failed-build' }));
  assert.match(none, /has no automation brief yet/);
  const r = await call(client, 'report_gap', { slug: 'triage-a-failed-build', question: 'Which memory limit is the maximum?', stepId: 'n2', why: 'The value has no source', agent: 'Claude Code' });
  assert.ok(!r.isError);
  assert.match(firstText(r), /Filed for the owner/);
  assert.match(firstText(await call(client, 'report_gap', { slug: 'triage-a-failed-build', question: 'which memory limit is the maximum' })), /already on file/);
  assert.equal((await call(client, 'report_gap', { slug: 'triage-a-failed-build', question: 'Is this right?', stepId: 'n99' })).isError, true);
  assert.equal((await call(client, 'report_gap', { slug: '../evil', question: 'Escape the library?' })).isError, true);
  const qs = await readQuestions(lib, 'triage-a-failed-build');
  assert.deepEqual(qs.map((q) => [q.source, q.by, q.nodeId]), [['agent', 'Claude Code', 'n2']]);
  await recordAnswer(lib, 'triage-a-failed-build', qs[0]!.id, 'Private review answer', 'Owner');
  const repeat = firstText(await call(client, 'report_gap', { slug: 'triage-a-failed-build', question: 'Which memory limit is the maximum?' }));
  assert.match(repeat, /already on file/);
  assert.doesNotMatch(repeat, /Private review answer/);
  // A questions.jsonl that is a symlink is never written through.
  await writePack(lib, triageWorkflow({ slug: 'linked', status: 'approved' }), { recordings: [] });
  const outside = await tempDir('vl-mcp-out-');
  await writeFile(join(outside, 'target.jsonl'), '');
  await symlink(join(outside, 'target.jsonl'), join(lib, 'workflows', 'linked', 'questions.jsonl'));
  assert.equal((await call(client, 'report_gap', { slug: 'linked', question: 'Write through the link?' })).isError, true);
  assert.equal(await readFile(join(outside, 'target.jsonl'), 'utf8'), '');
  // A published brief carries the reviewed workflow guidance; the private question queue stays in the app.
  const wf = triageWorkflow();
  const automation: Automation = {
    schema: AUTOMATION_SCHEMA, slug: wf.slug, workflowVersion: wf.version, createdAt: '2026-11-03T00:00:00.000Z', engine: 'fake',
    brief: { summary: 'Re-run builds that ran out of memory.', trigger: { kind: 'event', description: 'A build fails', signals: ['OOMKilled'] }, inputs: [], outputs: [], systems: [], steps: [], rules: [], exceptions: [], askHuman: [{ when: 'Before saving a limit', why: 'Shared setting', nodeId: null }], gaps: [] },
    dryRun: null,
  };
  await writeFile(join(lib, 'workflows', wf.slug, 'automation.json'), JSON.stringify(automation));
  const brief = firstText(await call(client, 'get_automation_brief', { slug: wf.slug }));
  assert.match(brief, /## Ask a person\n\n- Before saving a limit/);
  assert.doesNotMatch(brief, /Which memory limit is the maximum|Private review answer/);
  await writeFile(join(lib, 'workflows', wf.slug, 'automation.json'), JSON.stringify({ ...automation, workflowVersion: wf.version + 1 }));
  const stale = firstText(await call(client, 'get_automation_brief', { slug: wf.slug }));
  assert.match(stale, /different workflow revision/);
  assert.doesNotMatch(stale, /Before saving a limit/);
});

test('list_projects and get_project_knowledge serve approved facts unless drafts are asked for', async () => {
  const lib = await library();
  const client = await connect(lib);
  assert.match(firstText(await call(client, 'list_projects', {})), /no projects yet/);
  const at = '2026-11-03T10:00:00.000Z';
  const source = { learning: null, recordingId: 'rec1', recordingTitle: 'Build sync', recordedAt: at, t: 72, speaker: 'Maya Chen', quote: 'raise it to 4096' };
  let p = applyReconcile(
    { schema: PROJECT_SCHEMA, slug: 'build-reliability', title: 'Build reliability', description: '', createdAt: at, updatedAt: at, facts: [], merged: [] },
    [
      { id: 'N1', kind: 'decision', text: 'Raise the memory limit to 4096 MB', question: null, owner: null, due: null, source },
      { id: 'N2', kind: 'action', text: 'Quarantine the flaky test', question: null, owner: 'Alex Rivera', due: 'by Friday', source },
    ],
    [],
    at,
  ).project;
  p = reviewFact(p, 'k1', { type: 'approve' }, at);
  await writeProject(lib, p);
  const dir = join(lib, 'recordings', 'rec1');
  await writeSession(dir, blankSession('rec1', 'Build sync', { project: p.slug }));
  const list = JSON.parse(firstText(await call(client, 'list_projects', {})));
  assert.deepEqual(list.projects[0].facts, { total: 2, approved: 1, needsReview: 1, flagged: 0, stale: 0 });
  const approved = firstText(await call(client, 'get_project_knowledge', { project: 'build-reliability' }));
  assert.match(approved, /Decision \(k1\): Raise the memory limit to 4096 MB — Maya Chen, “Build sync” \(2026-11-03 at 1:12\)/);
  assert.doesNotMatch(approved, /Quarantine/);
  assert.match(approved, /1 more fact\(s\) wait for a person's review/);
  // Unreviewed facts never reach agents, whatever they ask for.
  const asked = firstText(await call(client, 'get_project_knowledge', { project: 'build-reliability', query: 'alex', includeDrafts: true } as Record<string, unknown>));
  assert.doesNotMatch(asked, /Quarantine/);
  await writeSession(dir, blankSession('rec1', 'Build sync', { project: 'another-team' }));
  const moved = firstText(await call(client, 'get_project_knowledge', { project: p.slug }));
  assert.match(moved, /Raise the memory limit/);
  assert.doesNotMatch(moved, /Maya Chen|Build sync|raise it to 4096/);
  assert.match(firstText(await call(client, 'get_project_knowledge', { project: p.slug, query: 'Maya' })), /Nothing matches/);
  assert.equal((await call(client, 'get_project_knowledge', { project: '../x' })).isError, true);
  assert.equal((await call(client, 'get_project_knowledge', { project: 'nope' })).isError, true);
});

test('runMcpServer serves the given streams and resolves when stdin ends', async () => {
  const { PassThrough } = await import('node:stream');
  const { runMcpServer } = await import('../src/mcp/server.ts');
  const lib = await library();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = '';
  stdout.on('data', (d: Buffer) => (out += d.toString()));
  const done = runMcpServer({ library: lib, stdin, stdout });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  stdin.write(JSON.stringify(init) + '\n');
  for (let i = 0; i < 100 && !out.includes('\n'); i++) await new Promise((r) => setTimeout(r, 10));
  const reply = JSON.parse(out.split('\n')[0] ?? '{}');
  assert.equal(reply.id, 1);
  assert.equal(reply.result.serverInfo.name, 'visuallearner');
  assert.ok(out.split('\n').filter(Boolean).every((l) => JSON.parse(l).jsonrpc === '2.0'), 'only JSON-RPC on stdout');
  stdin.end();
  await done;
});

test('MCP guidance resolves through tools and uses only the workflow’s identified source for a screenshot', async () => {
  const lib = await library();
  const client = await connect(lib);
  const slug = 'triage-a-failed-build';
  const skill = firstText(await call(client, 'get_workflow', { slug }));
  assert.match(skill, /call get_step/);
  assert.doesNotMatch(skill, /\]\(references\/|\]\(frames\//);
  const path = join(lib, 'workflows', slug, 'workflow.json');
  const wf = JSON.parse(await readFile(path, 'utf8')) as ReturnType<typeof triageWorkflow>;
  const node = wf.nodes.find(n => n.id === 'n1')!;
  const ev = node.evidence[0]!;
  node.evidence = [{...ev, recordingId: null}];
  wf.sources.push({...wf.sources[0]!, recordingId: 'rec2'});
  const second = join(lib, 'workflows', slug, 'frames', 'rec2');
  await mkdir(second);
  await writeFile(join(second, ev.frameId + '.jpg'), 'second source');
  await writeFile(path, JSON.stringify(wf));
  const ambiguous = await call(client, 'get_step', { slug, stepId: 'n1' });
  assert.equal(ambiguous.content.filter(c => c.type === 'image').length, 0);
  wf.sources.pop();
  await writeFile(path, JSON.stringify(wf));
  const unique = await call(client, 'get_step', { slug, stepId: 'n1' });
  assert.ok(unique.content.some(c => c.type === 'image'), 'a legacy reference still works when unambiguous');
  node.evidence[0]!.recordingId = 'rec2';
  await writeFile(path, JSON.stringify(wf));
  const outsideScope = await call(client, 'get_step', { slug, stepId: 'n1' });
  assert.equal(outsideScope.content.filter(c => c.type === 'image').length, 0);
});

test('agent result is scoped, idempotent and private until both review steps, then indexed against the right control', async () => {
  const lib = await library();
  const client = await connect(lib);
  const at = new Date().toISOString();
  const project = 'build-team';
  await writeProject(lib, { schema: PROJECT_SCHEMA, slug: project, title: 'Build team', description: '', createdAt: at, updatedAt: at, facts: [], merged: [] });
  const session = join(lib, 'recordings', 'rec1');
  await writeSession(session, blankSession('rec1', 'Build demo', {project}));
  const input = {project, slug:'triage-a-failed-build', version:1, stepId:'n2', outcome:'success',
    lesson:'Use the job ID to locate the original failure.', observation:'Private check found the matching job ID.'};
  const skill = firstText(await call(client, 'get_workflow', { slug: input.slug }));
  assert.match(skill, /guideStep/);
  assert.match(skill, /report_workflow_result/);
  const ref = { workflow: input.slug, version: input.version, node: input.stepId };
  const prompt = stepGuidePrompt(project, ref, [], []);
  const actions = [...prompt.matchAll(/(get_project_knowledge|check_workflow_access) (\{\S+\})/g)];
  assert.deepEqual(actions.map(a => a[1]), ['get_project_knowledge', 'check_workflow_access']);
  for (const [, tool, payload] of actions) {
    const result = await call(client, tool!, JSON.parse(payload!));
    assert.ok(!result.isError);
    assert.match(firstText(result), /n2/);
    assert.doesNotMatch(firstText(result), /n3|Memory limit/);
  }
  const submit = (extra: Record<string, unknown> = {}) => call(client, 'report_workflow_result', { ...input, ...extra });
  const guide = async () => firstText(await call(client,'get_project_knowledge',{ project, includeGuide:true }));
  for (const bad of [{version:2}, {stepId:'unknown'}, {outcome:'failed'}, {project:'missing'}, {stepId:'start'}])
    assert.equal((await submit(bad)).isError, true);
  const both = await Promise.all([submit(),submit()]);
  assert.ok(both.every(r => !r.isError));
  const reports = await inboxForReview(lib, project);
  assert.equal(reports?.length,1);
  const report = reports![0]!;
  assert.equal((await readProject(lib,project)).facts.length,0);
  assert.doesNotMatch(await guide(), /original failure|Private check/);
  const accept = () => saveIntake(lib,project,at,{type:'report',action:'accept',report});
  await assert.rejects(saveIntake(lib,project,at,{type:'report',action:'accept',report:{...report,lesson:'This was never reported.'}}));
  await writeSession(session, blankSession('rec1', 'Other', {project:'other'}));
  await assert.rejects(accept());
  assert.equal((await submit()).isError,true);
  await writeSession(session, blankSession('rec1', 'Build demo', {project}));
  assert.deepEqual(await accept(), ['k1']);
  await assert.rejects(accept());
  assert.deepEqual(await inboxForReview(lib,project),[]);
  assert.doesNotMatch(await guide(), /original failure|Private check/);
  await updateProject(lib,project,p=>reviewFact(p,'k1',{type:'approve'}));
  const answer = await guide();
  assert.match(answer,/original failure/);
  assert.match(answer,/n2.*BuildBoard.*Logs.*Project facts: k1/);
  assert.doesNotMatch(answer,/Private check/);
  const exact = (node: string, version = 1) => call(client,'get_project_knowledge',{ project, guideStep:{ workflow: input.slug, version, node } });
  const focused = firstText(await exact('n2'));
  assert.match(focused,/original failure/);
  assert.doesNotMatch(focused,/Private check|Memory limit/);
  assert.doesNotMatch(firstText(await exact('n1')),/original failure/);
  assert.equal((await exact('n2',2)).isError,true);
  await writeSession(session, blankSession('rec1','Moved',{project:'other'}));
  assert.equal((await exact('n2')).isError,true);
  assert.doesNotMatch(await guide(), /Project facts: k1|Open the Logs tab/);
});

test('agent inbox cannot write through linked files and a broken inbox leaves project knowledge intact', async () => {
  const lib = await library();
  const at = new Date().toISOString();
  const project = 'team';
  await writeProject(lib,{schema:PROJECT_SCHEMA,slug:project,title:'Team',description:'',createdAt:at,updatedAt:at,facts:[],merged:[]});
  await writeSession(join(lib,'recordings','rec1'),blankSession('rec1','Build demo',{project}));
  const destination = join(lib,'existing.json');
  await writeFile(destination,'[]');
  await symlink(destination,join(lib,'projects',project,'learning-inbox.json'));
  const result = await call(await connect(lib),'report_workflow_result',{project,slug:'triage-a-failed-build',version:1,stepId:'n2',outcome:'success',lesson:'Check the correct job.',observation:'The selected job matched.'});
  assert.equal(result.isError,true);
  assert.equal(await inboxForReview(lib,project),null);
  assert.equal(await readFile(destination,'utf8'),'[]');
  assert.equal((await readProject(lib,project)).facts.length,0);
});
