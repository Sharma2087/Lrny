// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// `--live-check <job dir>` (development builds only): runs one scenario from the job's job.json against the real app,
// writes report.json next to it, and exits. Started by the test runner, never by hand. See scripts/live/runner.ts.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { VLApi } from '../../shared/api.ts';
import { RPC_PREFIX, type LiveJob, type RpcCall, type RpcReply, type TargetApi } from './protocol.ts';
import { SCENARIOS } from './scenarios.ts';

interface Finding {
  name: string;
  status: 'pass' | 'fail' | 'note';
  detail: unknown;
}

function connectTarget(): TargetApi {
  let nextId = 1;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  createInterface({ input: process.stdin }).on('line', (line) => {
    const reply = JSON.parse(line) as RpcReply;
    const call = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error) call?.reject(new Error(reply.error));
    else call?.resolve(reply.result);
  });
  return new Proxy({} as TargetApi, {
    get: (_t, method) => (...args: unknown[]) =>
      new Promise((resolve, reject) => {
        const call: RpcCall = { id: nextId++, method: method as RpcCall['method'], args };
        waiting.set(call.id, { resolve, reject });
        process.stdout.write(`${RPC_PREFIX}${JSON.stringify(call)}\n`);
      }),
  });
}

export async function runLiveCheck(opts: { api: Omit<VLApi, 'platform' | 'on' | 'pathForFile'>; jobDir: string; library: string }): Promise<number> {
  let job: LiveJob;
  try {
    job = JSON.parse(await readFile(join(opts.jobDir, 'job.json'), 'utf8')) as LiveJob;
    if (typeof job?.scenario !== 'string') throw new Error();
  } catch {
    console.error('Live check needs a readable job.json with a scenario. Check the job directory.');
    return 1;
  }
  const findings: Finding[] = [];
  const add = (f: Finding) => {
    findings.push(f);
    console.log(`${{ pass: '✓', fail: '✗', note: '·' }[f.status]} ${f.name}: ${JSON.stringify(f.detail)}`);
  };
  const scenario = SCENARIOS[job.scenario];
  try {
    if (!scenario) throw new Error(`Unknown scenario "${job.scenario}".`);
    await scenario({
      api: opts.api,
      target: connectTarget(),
      jobDir: opts.jobDir,
      library: opts.library,
      options: job.options ?? {},
      check: (name, ok, detail) => add({ name, status: ok ? 'pass' : 'fail', detail: detail ?? null }),
      note: (name, detail) => add({ name, status: 'note', detail }),
    });
  } catch (e) {
    add({ name: 'the scenario ran to the end', status: 'fail', detail: (e as Error).message });
  }
  const ok = findings.every((f) => f.status !== 'fail');
  try {
    await writeFile(join(opts.jobDir, 'report.json'), `${JSON.stringify({ ok, job, findings }, null, 2)}\n`);
  } catch {
    console.error('Could not save the live check report. Check the job directory and disk space.');
    return 1;
  }
  return ok ? 0 : 1;
}
