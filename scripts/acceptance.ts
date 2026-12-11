// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Acceptance runs against the ground-truth fixture: for each engine, process the live recording (with click log) and
// a plain import (video + VTT, no click log), then score both packs.
// Usage: node scripts/acceptance.ts [--provider codex,claude-code] [--modes live,import] [--fresh]
import { existsSync } from 'node:fs';
import { cp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { importVideo } from '../src/core/import.ts';
import { ProviderId, type RunConfig } from '../src/core/schemas.ts';
import { modelsDir } from '../src/core/paths.ts';
import { runPipeline } from '../src/core/pipeline/run.ts';
import { engine } from '../src/core/settings.ts';
import { formatTime } from '../src/core/util/fs.ts';
import { scorePack } from './fixture/score-lib.ts';

const { values } = parseArgs({ options: { provider: { type: 'string' }, modes: { type: 'string' }, fresh: { type: 'boolean' } } });
const providers = (values.provider ?? 'codex').split(',').map((p) => ProviderId.parse(p.trim()));
const modes = (values.modes ?? 'live,import').split(',').map((m) => m.trim());
const fixture = resolve('fixtures/out/teamspace');
if (!existsSync(join(fixture, 'ground-truth.json'))) throw new Error('No fixture yet. Run `npm run fixture` first.');
const truth = JSON.parse(await readFile(join(fixture, 'ground-truth.json'), 'utf8'));

const rows: string[] = [];
for (const provider of providers) {
  for (const mode of modes) {
    const lib = resolve('runs', `${provider}-${mode}`, 'lib');
    if (values.fresh) await rm(resolve('runs', `${provider}-${mode}`), { recursive: true, force: true });
    let dir: string;
    if (mode === 'live') {
      dir = join(lib, 'recordings', 'teamspace-live');
      if (!existsSync(dir)) await cp(join(fixture, 'live'), dir, { recursive: true });
    } else {
      const recs = existsSync(join(lib, 'recordings')) ? await readdir(join(lib, 'recordings')) : [];
      dir = recs[0]
        ? join(lib, 'recordings', recs[0])
        : (await importVideo(lib, { video: join(fixture, 'meeting.webm'), transcript: join(fixture, 'meeting.vtt'), title: 'Triage a failed build', notes: 'Showing Alex how I triage a failed CI build before his on-call week.', meetingConsent: true })).dir;
    }
    const cfg: RunConfig = {
      recordingDir: dir,
      library: lib,
      engines: { perception: engine(provider), reasoning: engine(provider) },
      maxFrames: 160,
      install: [],
      mergeInto: [],
      speechModel: 'parakeet-tdt-0.6b-v3-int8',
      modelsDir: modelsDir(),
      fresh: [],
    };
    process.stderr.write(`\n== ${provider} / ${mode} ==\n`);
    const started = Date.now();
    try {
      const out = await runPipeline(cfg, {
        emit: (e) => {
          if (e.type === 'stage' && e.status !== 'start') process.stderr.write(`  ${e.stage} ${e.status}${e.seconds !== undefined ? ` ${e.seconds.toFixed(1)} s` : ''}\n`);
          if (e.type === 'warning') process.stderr.write(`  warning: ${e.message}\n`);
        },
      });
      for (const slug of out.workflows) {
        const pack = join(lib, 'workflows', slug);
        const workflow = JSON.parse(await readFile(join(pack, 'workflow.json'), 'utf8'));
        const frameFiles = (await readdir(join(pack, 'frames'), { recursive: true })).map((f) => String(f).split(/[\\/]/).pop() as string).filter((f) => /\.jpe?g$/i.test(f));
        const report = scorePack({ workflow, skillMd: await readFile(join(pack, 'SKILL.md'), 'utf8'), frameFiles }, truth);
        rows.push(`${provider.padEnd(12)} ${mode.padEnd(7)} ${String(report.total).padStart(5)}/100  ${formatTime((Date.now() - started) / 1000).padStart(6)}  ${out.summary.calls} calls  ${out.summary.inputTokens + out.summary.outputTokens} tokens  ${slug}`);
      }
    } catch (e) {
      rows.push(`${provider.padEnd(12)} ${mode.padEnd(7)}  FAILED  ${(e as Error).message}`);
    }
  }
}
console.log('\nengine       mode     score     time  usage');
for (const r of rows) console.log(r);
