// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Queues a live check for the running test runner, waits for it, and prints its report.
// Usage: node scripts/live/submit.ts <scenario> [--name n] [--no-mic] [--no-system-audio] [--no-clicks] [--electron-arg a]…
//        node scripts/live/submit.ts quit
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { LiveJob } from '../../src/main/livecheck/protocol.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    'no-mic': { type: 'boolean' },
    'no-system-audio': { type: 'boolean' },
    'no-clicks': { type: 'boolean' },
    'electron-arg': { type: 'string', multiple: true },
  },
});

const scenario = positionals[0];
if (!scenario) throw new Error('Name a scenario, or quit.');

const LIVE = resolve('runs', 'live');
const QUEUE = join(LIVE, 'queue');
const HEARTBEAT_FRESH_MS = 15_000;

function runnerIsAlive(): boolean {
  const file = join(LIVE, 'runner.json');
  if (!existsSync(file)) return false;
  return Date.now() - (JSON.parse(readFileSync(file, 'utf8')) as { at: number }).at < HEARTBEAT_FRESH_MS;
}

if (!runnerIsAlive()) {
  console.error('The test runner is not running. Start it with:\n  open -a "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD/dist/live-runner.cjs"');
  process.exit(2);
}

mkdirSync(QUEUE, { recursive: true });
if (scenario === 'quit') {
  writeFileSync(join(QUEUE, 'quit.json'), '{}\n');
  process.exit(0);
}

const name = values.name ?? `${scenario}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
const job: LiveJob = {
  scenario,
  electronArgs: values['electron-arg'] ?? [],
  options: {
    ...(values['no-mic'] ? { microphone: false } : {}),
    ...(values['no-system-audio'] ? { systemAudio: false } : {}),
    ...(values['no-clicks'] ? { clicks: false } : {}),
  },
};
writeFileSync(join(QUEUE, `${name}.json`), `${JSON.stringify(job, null, 2)}\n`);

const done = join(LIVE, name, 'done.json');
while (!existsSync(done)) await new Promise((r) => setTimeout(r, 1000));

const dir = join(LIVE, name);
console.log(`Job folder: ${dir}`);
console.log(readFileSync(done, 'utf8').trim());
const report = join(dir, 'report.json');
if (existsSync(report)) {
  const { ok, findings } = JSON.parse(readFileSync(report, 'utf8')) as { ok: boolean; findings: { name: string; status: string; detail: unknown }[] };
  for (const f of findings) console.log(`${{ pass: '✓', fail: '✗', note: '·' }[f.status]} ${f.name}: ${JSON.stringify(f.detail)}`);
  process.exit(ok ? 0 : 1);
}
console.log(existsSync(join(dir, 'log.txt')) ? readFileSync(join(dir, 'log.txt'), 'utf8') : 'No report and no log.');
process.exit(1);
