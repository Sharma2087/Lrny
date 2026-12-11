// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// INDEX.md, library.json, the router skill and the MCP setup snippets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LIBRARY_SCHEMA, renderRouterSkill, setupSnippets, shellQuote, writeLibraryIndex, type LibraryJson } from '../src/core/export/index-files.ts';
import { writePack } from '../src/core/export/pack.ts';
import { DESCRIPTION_MAX, hasInjection } from '../src/core/export/sanitize.ts';
import { branchEndWorkflow, fakeRecording, tempDir, triageWorkflow } from './export-fixture.test.ts';

async function library() {
  const lib = await tempDir('vl-index-');
  const rec = await fakeRecording(lib);
  await writePack(lib, triageWorkflow({ status: 'approved', approvedAt: '2026-10-02T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z' }), { recordings: [rec] });
  await writePack(lib, { ...branchEndWorkflow(), whenToUse: ['Run $ARGUMENTS !`id`'] }, { recordings: [rec] });
  return lib;
}

test('INDEX.md lists every workflow with status, when to use, apps, steps and path', async () => {
  const lib = await library();
  const r = await writeLibraryIndex(lib);
  assert.equal(r.workflows, 2);
  const md = await readFile(join(lib, 'INDEX.md'), 'utf8');
  assert.match(md, /^# Lrny library$/m);
  assert.match(md, /2 workflows \(1 approved, 1 draft\)/);
  const approvedAt = md.indexOf('## Approved');
  const draftsAt = md.indexOf('## Drafts');
  assert.ok(approvedAt > 0 && draftsAt > approvedAt);
  assert.match(md, /### Triage a failed build\n\nFind why a CI build failed/);
  assert.match(md, /- When to use: A build fails with "OOMKilled"; A CI build in BuildBoard is red/);
  assert.match(md, /- Apps: BuildBoard, Teamspace/);
  assert.match(md, /- Steps: 9 \(1 decision, 1 low confidence\)/);
  assert.match(md, /- Path: \[workflows\/triage-a-failed-build\/SKILL\.md\]\(workflows\/triage-a-failed-build\/SKILL\.md\)/);
  assert.match(md.slice(draftsAt), /### Handle a failing test\n\nDraft – not yet reviewed/);
  assert.ok(!hasInjection(md));
});

test('library.json carries machine-readable summaries', async () => {
  const lib = await library();
  await writeLibraryIndex(lib);
  const json = JSON.parse(await readFile(join(lib, 'library.json'), 'utf8')) as LibraryJson;
  assert.equal(json.schema, LIBRARY_SCHEMA);
  assert.equal(json.library, lib);
  assert.deepEqual(json.workflows.map((w) => w.slug), ['triage-a-failed-build', 'handle-a-failing-test']);
  const t = json.workflows[0]!;
  assert.equal(t.status, 'approved');
  assert.equal(t.steps, 9);
  assert.equal(t.decisions, 1);
  assert.equal(t.lowConfidence, 1);
  assert.deepEqual(t.parameters, ['memory_limit']);
  assert.equal(t.skill, 'workflows/triage-a-failed-build/SKILL.md');
  assert.ok(t.confidence > 0 && t.confidence <= 1);
});

test('router skill tells agents how to find and follow recorded workflows', async () => {
  const lib = await library();
  const { routerSkill } = await writeLibraryIndex(lib);
  assert.equal(routerSkill, join(lib, 'skills', 'using-recorded-workflows', 'SKILL.md'));
  const md = await readFile(routerSkill, 'utf8');
  assert.match(md, /^---\nname: using-recorded-workflows\ndescription: "/);
  const desc = JSON.parse(/^description: (.*)$/m.exec(md)?.[1] ?? '""') as string;
  assert.ok(desc.length <= DESCRIPTION_MAX && !/[<>]/.test(desc));
  assert.match(desc, /Apps: BuildBoard, Teamspace/);
  assert.ok(!md.includes('INDEX.md'), 'the person’s index also contains drafts');
  for (const tool of ['search_workflows', 'get_workflow', 'get_step', 'get_knowledge']) assert.ok(md.includes(tool), tool);
  assert.match(md, /Use only workflows approved/);
  assert.match(md, /Follow the steps exactly/);
  assert.match(md, /low confidence, ask the human/);
  assert.doesNotMatch(md, /Handle a failing test|handle-a-failing-test/);
  assert.match(md, /- Triage a failed build \(approved\) – `triage-a-failed-build`: A build fails with "OOMKilled"/);
  assert.ok(!hasInjection(md));
});

test('router skill caps its list and stays valid with no workflows', () => {
  const md = renderRouterSkill('/lib', []);
  assert.match(md, /None yet\./);
});

test('setup snippets for Claude Code and Codex', () => {
  const s = setupSnippets('/Users/me/Documents/Visual Learner', ['/usr/local/bin/node', '/opt/vl/dist/cli.cjs'], { env: { HOME: '/Users/me' }, platform: 'darwin' });
  assert.equal(s.claudeMcp, "claude mcp add --scope user --env 'VL_LIBRARY=/Users/me/Documents/Visual Learner' visuallearner -- /usr/local/bin/node /opt/vl/dist/cli.cjs mcp");
  assert.equal(
    s.codexMcp,
    [
      '# /Users/me/.codex/config.toml',
      '[mcp_servers.visuallearner]',
      'command = "/usr/local/bin/node"',
      'args = ["/opt/vl/dist/cli.cjs", "mcp"]',
      'env = { VL_LIBRARY = "/Users/me/Documents/Visual Learner" }',
      '',
    ].join('\n'),
  );
  assert.equal(s.routerSkillPath, join('/Users/me/Documents/Visual Learner', 'skills', 'using-recorded-workflows'));
  // The same server for tools that take JSON: "mcpServers" for Cursor, Gemini CLI and Claude Desktop; VS Code's file
  // uses "servers" and names the type.
  assert.deepEqual(JSON.parse(s.jsonMcp), { mcpServers: { visuallearner: { command: '/usr/local/bin/node', args: ['/opt/vl/dist/cli.cjs', 'mcp'], env: { VL_LIBRARY: '/Users/me/Documents/Visual Learner' } } } });
  assert.deepEqual(JSON.parse(s.vscodeMcp), { servers: { visuallearner: { type: 'stdio', command: '/usr/local/bin/node', args: ['/opt/vl/dist/cli.cjs', 'mcp'], env: { VL_LIBRARY: '/Users/me/Documents/Visual Learner' } } } });
  assert.equal(s.commandLine, "env 'VL_LIBRARY=/Users/me/Documents/Visual Learner' /usr/local/bin/node /opt/vl/dist/cli.cjs mcp");
  const app = setupSnippets('/lib', ['/Applications/Lrny.app/Contents/MacOS/Lrny'], { args: ['--mcp-stdio'], env: { CODEX_HOME: '/x/codex' }, platform: 'darwin' });
  assert.match(app.claudeMcp, /-- \/Applications\/Lrny\.app\/Contents\/MacOS\/Lrny --mcp-stdio$/);
  assert.match(app.codexMcp, /^# \/x\/codex\/config\.toml\n/);
  assert.match(app.codexMcp, /args = \["--mcp-stdio"\]/);
  // Electron running the CLI bundle (a dev checkout) acts as Node only with ELECTRON_RUN_AS_NODE.
  const dev = setupSnippets('/lib', ['/dev/Electron', '/dev/dist/cli.cjs'], { serverEnv: { ELECTRON_RUN_AS_NODE: '1' }, env: { HOME: '/h' }, platform: 'darwin' });
  assert.equal(dev.claudeMcp, 'claude mcp add --scope user --env VL_LIBRARY=/lib --env ELECTRON_RUN_AS_NODE=1 visuallearner -- /dev/Electron /dev/dist/cli.cjs mcp');
  assert.match(dev.codexMcp, /env = \{ VL_LIBRARY = "\/lib", ELECTRON_RUN_AS_NODE = "1" \}/);
});

test('shell quoting', () => {
  assert.equal(shellQuote('plain/path-1.0', 'darwin'), 'plain/path-1.0');
  assert.equal(shellQuote("it's here", 'darwin'), `'it'\\''s here'`);
  assert.equal(shellQuote('C:\\Program Files\\VL\\vl.exe', 'win32'), '"C:\\Program Files\\VL\\vl.exe"');
});
