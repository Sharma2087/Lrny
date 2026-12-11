// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { cliLauncher } from '../src/core/cli-launcher.ts';
import { installCliLauncher } from '../src/main/cli-launcher.ts';

async function scratch(t: TestContext) {
  const parent = join(process.cwd(), 'runs');
  await mkdir(parent, {recursive:true});
  const root = await mkdtemp(join(parent, 'test-cli-tool-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  return root;
}

test('the executable launcher forwards each terminal argument verbatim, including empty arguments, and returns its exit code', {skip:process.platform === 'win32'}, async t => {
  const root = await scratch(t);
  const executable = join(root, "Maya's App");
  await writeFile(executable, '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n', {mode:0o755});
  const [path, again] = await Promise.all([installCliLauncher(root, 'darwin', executable), installCliLauncher(root, 'darwin', executable)]);
  assert.equal(again, path);
  const args = ['project', 'create', "Design & QA's review", '', '--mcp-stdio'];
  const result = spawnSync(path, args, {encoding:'utf8'});
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stdout, ['--cli',...args].join('\n') + '\n');
  assert.deepEqual((await readdir(root)).sort(), ["Maya's App",'visuallearner']);
});

test('the installer preserves existing commands and linked files', async t => {
  const root = await scratch(t);
  const path = join(root, 'visuallearner');
  const target = join(root, 'another-file');
  await writeFile(path, 'user command');
  await assert.rejects(installCliLauncher(root, 'darwin', '/Applications/Test App'), /different visuallearner/);
  assert.equal(await readFile(path,'utf8'), 'user command');
  if (process.platform === 'win32') return;
  await rm(path);
  await writeFile(target, 'owned elsewhere');
  await symlink(target, path);
  await assert.rejects(installCliLauncher(root, 'darwin', '/Applications/Test App'), /different visuallearner/);
  assert.equal(await readFile(target,'utf8'), 'owned elsewhere');
});

test('development launchers target their checkout and Windows commands quote executable paths', () => {
  assert.match(cliLauncher('darwin', '/My App/Electron', '/My Source').text, /'\/My App\/Electron' '\/My Source' --cli/);
  const windows = cliLauncher('win32', 'C:\\Apps & Tools\\%mine%\\Lrny.exe');
  assert.equal(windows.name, 'visuallearner.cmd');
  assert.match(windows.text, /DisableDelayedExpansion/);
  assert.ok(windows.text.includes('"C:\\Apps & Tools\\%%mine%%\\Lrny.exe" --cli %*'));
  assert.throws(() => cliLauncher('darwin', 'relative'), /path/);
  assert.throws(() => cliLauncher('win32', 'C:\\Apps\\bad\nline'), /path/);
});
