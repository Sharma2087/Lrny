// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


import { app, dialog, powerMonitor } from 'electron';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { statfs, writeFile } from 'node:fs/promises';
import { cpus, freemem, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { Diagnostics, failureCategory, type DiagnosticEvent } from '../core/diagnostics.ts';
import { dataDir } from '../core/paths.ts';
import type { ProcessingState, RecordingState } from '../shared/api.ts';

const MiB = 1024 ** 2;
const journal = new Diagnostics(join(dataDir(), 'diagnostics'));
export const recordHealth = (event: DiagnosticEvent) => journal.record(event);
const jobs = new Map<string, number>();
let number = 0;
export function jobFor(id: string) {
  if (jobs.size > 500) jobs.delete(jobs.keys().next().value!);
  if (!jobs.has(id)) jobs.set(id, ++number);
  return jobs.get(id)!;
}
const stages = new Map<number, string>();
let lastCapture = '';
let capturing = false;
let stopping = false;
let library: () => string;
let sampling = false;

function cpuTicks() {
  let idle = 0, total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a,b) => a + b, 0);
  }
  return { idle, total };
}
let previous = cpuTicks();

async function sample() {
  if (sampling || stopping) return;
  sampling = true;
  try {
    const metrics: NonNullable<DiagnosticEvent['processes']> = [];
    for (const p of app.getAppMetrics()) {
      const role = p.type === 'Browser' ? 'main' : p.type === 'Tab' ? 'renderer' : p.type === 'GPU' ? 'gpu' :
        p.name === 'Lrny processing' ? 'processing' : p.type === 'Utility' ? 'utility' : 'other';
      const group = metrics.find(m => m.role === role) ?? { role, count: 0, cpuPercent: 0, workingSetMiB: 0, peakMiB: 0 };
      if (!group.count) metrics.push(group);
      group.count++;
      group.cpuPercent += Math.max(0, Math.round(p.cpu.percentCPUUsage || 0));
      group.workingSetMiB += Math.round(p.memory.workingSetSize / 1024);
      group.peakMiB += Math.round((p.memory.peakWorkingSetSize || 0) / 1024);
    }
    const now = cpuTicks();
    const cpuPercent = Math.max(0, Math.min(100, Math.round(100 * (1 - (now.idle - previous.idle) / Math.max(1, now.total - previous.total)))));
    previous = now;
    const memory = process.getSystemMemoryInfo();
    const disk = await statfs(library()).catch(() => null);
    if (!stopping) recordHealth({ event:'sample', cpuPercent, freeMiB: Math.round(freemem()/MiB), processes: metrics,
      ...(process.platform === 'darwin' ? { purgeableMiB: Math.round(memory.purgeable/1024), fileBackedMiB: Math.round(memory.fileBacked/1024) } :
        { swapFreeMiB: Math.round(memory.swapFree/1024) }),
      ...(disk ? { diskFreeMiB: Math.max(0, Math.floor(disk.bavail * disk.bsize / MiB)) } : {}) });
  } catch { /* sampling is best effort */ }
  finally { sampling = false; }
}

export function trackCapture(s: RecordingState) {
  capturing = s.active;
  if (!s.id) { lastCapture = ''; return; }
  const key = [s.phase, s.audioSignal, s.silent, s.warnings.length, Math.floor(s.elapsedSec / 15)].join('-');
  if (key === lastCapture) return;
  if (!lastCapture) void sample();
  lastCapture = key;
  recordHealth({event:'capture', job:jobFor(s.id), phase:s.phase, audio:s.audioSignal, chunks:s.chunks,
    source:s.surface ?? undefined, seconds:Math.max(0, Math.round(s.elapsedSec)), silent:s.silent ?? undefined});
}

export function trackProcessing(s: ProcessingState) {
  const job = jobFor(s.recordingId);
  const stage = s.stages.find(x => x.status === 'running' || x.status === 'failed')?.stage ??
    s.stages.findLast(x => x.status !== 'pending')?.stage;
  const cancelled = !s.running && s.error && failureCategory(s.error.message) === 'cancelled';
  const phase = cancelled ? 'cancelled' : s.running ? s.queued ? 'queued' : 'running' : s.error ? 'failed' : 'done';
  const key = [phase,stage,s.warnings.length,!!s.error].join('-');
  if (stages.get(job) === key) return;
  if (!stages.has(job) || !s.running) void sample();
  if (s.running) stages.set(job,key); else stages.delete(job);
  const problem = s.error ?? s.warnings.at(-1);
  recordHealth({event:'process', job, stage, phase, reason:problem ? failureCategory(problem.message) : undefined});
}

function numeric(v: string) { return v.match(/^\d+(?:\.\d+){0,3}/)?.[0] ?? '0'; }

export function startHealth(getLibrary: () => string, bundle: string) {
  library = getLibrary;
  let fingerprint = '0000000000000000';
  try { fingerprint = createHash('sha256').update(readFileSync(bundle)).digest('hex').slice(0,16); } catch { /* development */ }
  journal.launch({
    version: numeric(app.getVersion()), os: numeric(release()), node: numeric(process.versions.node),
    electron: numeric(process.versions.electron), packaged: app.isPackaged, fingerprint,
    arch: process.arch === 'arm64' || process.arch === 'x64' || process.arch === 'ia32' ? process.arch : 'other',
    platform: process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'other',
    ramMiB: Math.round(totalmem()/MiB), cores: cpus().length,
  });
  void sample();
  const interval = setInterval(() => { if (capturing || stages.size) void sample(); }, 10_000);
  interval.unref();
  app.on('child-process-gone', (_e, d) => recordHealth({ event:'process-gone', exitCode:d.exitCode, reason:d.reason,
    role:d.name === 'Lrny processing' ? 'processing' : d.type === 'GPU' ? 'gpu' : 'utility' }));
  app.on('render-process-gone', (_e, _wc, d) => recordHealth({event:'process-gone', role:'renderer', reason:d.reason, exitCode:d.exitCode}));
  powerMonitor.on('suspend', () => recordHealth({event:'suspend'}));
  powerMonitor.on('resume', () => recordHealth({event:'resume'}));
  if (process.platform === 'darwin') powerMonitor.on('thermal-state-change', state => recordHealth({event:'thermal', reason:state.state}));
  process.on('uncaughtExceptionMonitor', () => recordHealth({event:'failure', reason:'uncaught'}));
  app.once('quit', () => { stopping = true; clearInterval(interval); recordHealth({event:'quit'}); });
}

export async function previewDiagnostics(detail: 'sanitized' | 'detailed' = 'sanitized') {
  await sample();
  return journal.preview(detail);
}

export async function saveDiagnostics(expected: string) {
  const content = journal.snapshot(expected);
  const name = JSON.parse(content).detail === 'detailed' ? 'Lrny-detailed.json' : 'Lrny-sanitized.json';
  const result = await dialog.showSaveDialog({title:'Save diagnostics', defaultPath:name,
    filters:[{name:'JSON report', extensions:['json']}]});
  if (result.canceled || !result.filePath) return false;
  if (!result.filePath.toLowerCase().endsWith('.json')) throw new Error('Choose a file ending in .json.');
  await writeFile(result.filePath, content, {mode:0o600, flag:'wx'});
  return true;
}
