// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { launchMode } from '../src/main/launch-mode.ts';
import { tempDir } from './export-fixture.test.ts';

test('packaged and development CLI keep their entire argv, including desktop-looking title values', () => {
  const payload = ['project', 'create', '--description', 'A path with spaces', '--', '--self-check','--mcp-stdio'];
  assert.deepEqual(launchMode(['/Applications/Lrny', '--cli', ...payload], false, false), { kind:'cli', args:payload });
  assert.deepEqual(launchMode(['/Electron', '/dev/path with spaces', '--cli', ...payload], true, true), { kind:'cli', args:payload });
  assert.deepEqual(launchMode(['/App','--cli'], false, false), {kind:'cli',args:[]});
  assert.deepEqual(launchMode(['/App','--mcp-stdio', '--cli'],false,false), {kind:'mcp'});
  assert.deepEqual(launchMode(['/App', '--self-check', '--out','--cli'],false,false), {kind:'self-check'});
  assert.deepEqual(launchMode(['/App'],false,false), {kind:'app'});
  assert.deepEqual(launchMode(['/Electron','.','--live-check','example'],true,true), {kind:'live-check'});
  assert.deepEqual(launchMode(['/App','--live-check','example'],false,false), {kind:'app'});
});

test('standalone and imported CLI agree on help, command errors, JSON output, quoted argv and exit codes', async () => {
  const scratch = await tempDir('vl cli ');
  const cli = join(import.meta.dirname,'..','src','cli','main.ts');
  const env = { ...process.env, VL_DATA: join(scratch,'data'), VL_LIBRARY: join(scratch,'my library') };
  const direct = (...args: string[]) => spawnSync(process.execPath, [cli,...args], {env,encoding:'utf8',timeout:10_000});
  const imported = (...args: string[]) => spawnSync(process.execPath, ['--input-type=module','--eval',
    `const {runCli}=await import(${JSON.stringify(new URL('../src/cli/main.ts',import.meta.url).href)}); process.exitCode=await runCli(process.argv.slice(1));`,
    '--', ...args], {env,encoding:'utf8',timeout:10_000});
  for (const call of [direct,imported]) {
    const help = call('--help');
    assert.equal(help.status,0,help.stderr);
    assert.match(help.stdout,/Usage: visuallearner/);
    assert.equal(call().status,1);
    const error = call('unknown-command','--json');
    assert.equal(error.status,1);
    assert.equal(error.stderr,'');
    assert.match(JSON.parse(error.stdout).message,/unknown command/i);
    const empty = call('list','--json');
    assert.deepEqual(JSON.parse(empty.stdout),{library:env.VL_LIBRARY,recordings:[],workflows:[]});
    assert.equal(empty.status,0);
  }
  const result = imported('project','create','--','--self-check');
  assert.equal(result.status,0,result.stderr);
  assert.match(direct('project','list').stdout,/--self-check/);
});
