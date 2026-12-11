// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Scores a workflow pack against the fixture's ground truth and prints the breakdown (out of 100).
// Usage: npm run score <pack-dir | workflows-dir | workflow.json> [--truth <ground-truth.json>] [--json] [--min <points>]
// A folder of packs scores every pack and reports the best; --min makes the exit code 1 below that score.
import { existsSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGroundTruth, GROUND_TRUTH_SCHEMA, type GroundTruth } from './fixture/ground-truth.ts';
import { formatReport, scorePack, type ScoreReport } from './fixture/score-lib.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TRUTH = join(ROOT, 'fixtures', 'out', 'teamspace', 'ground-truth.json');

function usage(msg: string): never {
  process.stderr.write(`${msg}\nUsage: npm run score <pack-dir> [--truth fixtures/out/teamspace/ground-truth.json] [--json] [--min <points>]\n`);
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const out = { target: null as string | null, truth: null as string | null, json: false, min: null as number | null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--json') out.json = true;
    else if (a === '--truth') out.truth = argv[++i] ?? usage('--truth needs a file');
    else if (a === '--min') out.min = Number(argv[++i] ?? usage('--min needs a number'));
    else if (a.startsWith('--')) usage(`Unknown option ${a}`);
    else if (!out.target) out.target = a;
    else usage(`Unexpected argument ${a}`);
  }
  return out;
}

async function loadTruth(file: string | null): Promise<GroundTruth> {
  const path = file ?? DEFAULT_TRUTH;
  if (!existsSync(path)) {
    if (file) usage(`Ground truth not found: ${file}`);
    process.stderr.write(`note: ${DEFAULT_TRUTH} is missing (run \`npm run fixture\`); scoring without timings, click ids or screen texts\n`);
    return buildGroundTruth(null);
  }
  const t = JSON.parse(await readFile(path, 'utf8')) as GroundTruth;
  if (t.schema !== GROUND_TRUTH_SCHEMA) usage(`${path} is not a ${GROUND_TRUTH_SCHEMA} file`);
  return t;
}

async function packDirs(target: string): Promise<string[]> {
  if (!existsSync(target)) usage(`Not found: ${target}`);
  if (statSync(target).isFile()) return [dirname(target)];
  if (existsSync(join(target, 'workflow.json'))) return [target];
  const dirs: string[] = [];
  for (const d of await readdir(target, { withFileTypes: true })) if (d.isDirectory() && existsSync(join(target, d.name, 'workflow.json'))) dirs.push(join(target, d.name));
  if (!dirs.length) usage(`No workflow.json in ${target} or its sub-folders`);
  return dirs.sort();
}

async function scoreDir(dir: string, truth: GroundTruth): Promise<ScoreReport> {
  let workflow: unknown;
  try {
    workflow = JSON.parse(await readFile(join(dir, 'workflow.json'), 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read ${join(dir, 'workflow.json')}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const skill = join(dir, 'SKILL.md');
  const frames = join(dir, 'frames');
  return scorePack(
    {
      workflow,
      skillMd: existsSync(skill) ? await readFile(skill, 'utf8') : null,
      // Packs keep frames per source recording (frames/<recordingId>/<frameId>.jpg); match on the file name.
      frameFiles: existsSync(frames) ? (await readdir(frames, { recursive: true })).map((f) => String(f).split(/[\\/]/).pop() as string).filter((f) => f && !f.startsWith('.') && /\.(jpe?g|png)$/i.test(f)) : null,
    },
    truth,
  );
}

const args = parseArgs(process.argv.slice(2));
if (!args.target) usage('Which pack? Pass the folder that holds workflow.json and SKILL.md.');
const truth = await loadTruth(args.truth);
const dirs = await packDirs(resolve(args.target));
const results: { dir: string; report: ScoreReport }[] = [];
for (const dir of dirs) results.push({ dir, report: await scoreDir(dir, truth) });
results.sort((a, b) => b.report.total - a.report.total);
const best = results[0] as { dir: string; report: ScoreReport };

if (args.json) {
  process.stdout.write(JSON.stringify(results.length === 1 ? { dir: best.dir, ...best.report } : { best: best.dir, packs: results.map((r) => ({ dir: r.dir, ...r.report })) }, null, 2) + '\n');
} else {
  for (const r of [...results].reverse()) process.stdout.write(formatReport(r.report, r.dir) + '\n\n');
  if (results.length > 1) {
    process.stdout.write(`${results.length} packs scored; best ${best.report.total}/${best.report.max}: ${basename(best.dir)}\n`);
    for (const r of results) process.stdout.write(`  ${String(r.report.total).padStart(5)}  ${basename(r.dir)}\n`);
  }
}
if (args.min !== null && best.report.total < args.min) process.exit(1);
