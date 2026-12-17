// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { STAGES } from './constants.ts';

const n = z.number().int().nonnegative();
const version = z.string().regex(/^\d+(?:\.\d+){0,3}$/);
const metric = z.strictObject({
  role: z.enum(['main', 'renderer', 'gpu', 'processing', 'utility', 'other']),
  count: n, cpuPercent: n, workingSetMiB: n, peakMiB: n,
});

// Never accept free text (including exception messages), paths, titles, model names or command lines.
// Validate again on read. A broken line or a file from another version must not enter an export.
const event = z.strictObject({
  at: n,
  event: z.enum(['launch', 'unclean-exit', 'quit', 'suspend', 'resume', 'thermal', 'sample',
    'capture', 'media', 'recovery', 'process', 'worker-exit', 'process-gone', 'failure', 'deferred', 'warning']),
  job: z.number().int().positive().optional(),
  phase: z.enum(['starting', 'recording', 'saving', 'queued', 'running', 'done', 'failed', 'cancelled']).optional(),
  stage: z.enum(STAGES).optional(),
  reason: z.enum(['backlog', 'write', 'track', 'encoder', 'timeout', 'renderer', 'incomplete', 'start', 'verify',
    'oom', 'crashed', 'killed', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'memory-eviction',
    'clean-exit', 'other', 'storage', 'model', 'configuration', 'input', 'uncaught', 'fatal', 'library',
    'memory', 'network', 'decoder', 'engine', 'cancelled', 'navigation', 'nominal', 'fair', 'serious', 'critical', 'unknown', 'permission', 'no-space', 'isolation']).optional(),
  source: z.enum(['page', 'window', 'screen']).optional(),
  audio: z.enum(['off', 'waiting', 'detected', 'quiet', 'signal', 'unverified', 'missing']).optional(),
  scope: z.enum(['app', 'computer', 'page', 'mic', 'none']).optional(),
  microphone: z.boolean().optional(), silent: z.boolean().optional(),
  channels: n.optional(), sourceSignal: z.boolean().optional(), micSignal: z.boolean().optional(),
  maxWriteMs: n.optional(),
  chunks: n.optional(), seconds: n.optional(), videoKiB: n.optional(), track: z.boolean().optional(),
  exitCode: z.number().int().optional(), role: metric.shape.role.optional(),
  purgeableMiB: n.optional(), fileBackedMiB: n.optional(), swapFreeMiB: n.optional(),
  cpuPercent: n.optional(), freeMiB: n.optional(), diskFreeMiB: n.optional(),
  processes: z.array(metric).max(6).optional(),
  build: z.strictObject({
    version, electron: version, node: version, os: version, arch: z.enum(['arm64', 'x64', 'ia32', 'other']),
    platform: z.enum(['darwin', 'win32', 'linux', 'other']), packaged: z.boolean(),
    fingerprint: z.string().regex(/^[0-9a-f]{16}$/), ramMiB: n, cores: n,
  }).optional(),
});
type Row = z.infer<typeof event>;
export type DiagnosticEvent = Omit<Row, 'at'>;
export const LOG_LIMIT = 512 * 1024;
// Only a fixed category can leave this function.
export function failureCategory(message: string): DiagnosticEvent['reason'] {
  if (/ENOSPC|disk full|no space left/i.test(message)) return 'no-space';
  if (/EPERM|EACCES|permission denied/i.test(message)) return 'permission';
  if (/out of memory|bad_alloc|ENOMEM|allocation failed/i.test(message)) return 'memory';
  if (/cancelled/i.test(message)) return 'cancelled';
  if (/timed out|timeout|did not answer within|sent no progress for/i.test(message)) return 'timeout';
  if (/ECONN|ENOTFOUND|fetch failed/i.test(message)) return 'network';
  if (/ffmpeg|decod|remux|media file/i.test(message)) return 'decoder';
  if (/speech model|transcri|diari[sz]/i.test(message)) return 'model';
  if (/provider|engine|sign in|authentication/i.test(message)) return 'engine';
  return 'other';
}

// A sanitised report is a separate allowlist. Never spread a stored event or its nested build
// and process objects into it. New log fields stay local until explicitly reviewed here.
const sharedFields = event.pick({
  event: true, job: true, phase: true, stage: true, reason: true, source: true,
  audio: true, scope: true, microphone: true, silent: true, channels: true,
  sourceSignal: true, micSignal: true, track: true, exitCode: true, role: true,
}).strip();

function cpuBand(percent: number | undefined) {
  return percent == null ? undefined : percent < 50 ? '<50%' : percent < 90 ? '50–89%' : '90%+';
}
function sizeBand(mib: number | undefined) {
  return mib == null ? undefined : mib < 512 ? '<512 MiB' : mib < 2048 ? '512 MiB–<2 GiB'
    : mib < 8192 ? '2–<8 GiB' : '8 GiB+';
}

function sharedBuild(build: Row['build']) {
  if (!build) return undefined;
  const { version, packaged, electron, node } = build;
  return { version, packaged, electron, node };
}

function sharedEvent(row: Row) {
  return {
    ...sharedFields.parse(row),
    build: sharedBuild(row.build),
    cpu: cpuBand(row.cpuPercent),
    freeMemory: sizeBand(row.freeMiB),
    freeDisk: sizeBand(row.diskFreeMiB),
    processes: row.processes?.map(p => ({
      role: p.role, cpu: cpuBand(p.cpuPercent), workingSet: sizeBand(p.workingSetMiB),
    })),
  };
}

const RUN_DAYS = 7 * 24 * 3600 * 1000;

export class Diagnostics {
  private file: string;
  private previous: string;
  private dir: string;
  private pending: string | null = null;
  private unavailable = false;
  private build: Row['build'];
  private first = true;
  constructor(dir: string) {
    this.dir = dir;
    this.file = join(dir, 'events.jsonl');
    this.previous = join(dir, 'previous.jsonl');
  }

  // Occasional short synchronous appends keep the last stage available even after abrupt termination.
  record(item: DiagnosticEvent): void {
    try {
      const parsed = event.safeParse({ ...item, at: Date.now() });
      if (!parsed.success) return;
      const line = (this.first ? '\n' : '') + JSON.stringify(parsed.data) + '\n';
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      if (lstatSync(this.dir).isSymbolicLink()) throw new Error();
      if (existsSync(this.file)) {
        const file = lstatSync(this.file);
        if (!file.isFile() || file.nlink !== 1) throw new Error();
        if (file.size + Buffer.byteLength(line) > LOG_LIMIT) renameSync(this.file, this.previous);
      }
      appendFileSync(this.file, line, { mode: 0o600 });
      this.first = false;
    } catch { this.unavailable = true; }
  }

  private rows(): Row[] {
    const rows: Row[] = [];
    for (const file of [this.previous, this.file]) {
      try {
        if (!existsSync(file)) continue;
        const st = lstatSync(file);
        if (!st.isFile() || st.size > LOG_LIMIT || st.nlink !== 1) continue;
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          if (!line) continue;
          try {
            const row = event.safeParse(JSON.parse(line));
            if (row.success && row.data.at <= Date.now() && row.data.at >= Date.now() - RUN_DAYS) rows.push(row.data);
          } catch { /* torn final line */ }
        }
      } catch { this.unavailable = true; }
    }
    return rows;
  }

  launch(build: NonNullable<Row['build']>): void {
    this.build = event.shape.build.parse(build);
    const last = this.rows().at(-1);
    if (last && last.event !== 'quit') this.record({ event: 'unclean-exit' });
    this.record({ event: 'launch', build });
  }

  preview(detail: 'sanitized' | 'detailed' = 'sanitized'): string {
    this.pending = null;
    if (detail !== 'sanitized' && detail !== 'detailed') throw new Error('Choose a valid report type.');
    const rows = this.rows();
    const build = this.build ?? rows.findLast(r => r.build)?.build;
    const recent = rows.slice(-300);
    const full = detail === 'detailed';
    this.pending = JSON.stringify({
      format: full ? 'lrny-diagnostics-1' : 'lrny-sanitized-1',
      detail,
      build: full ? build : sharedBuild(build),
      loggingIncomplete: this.unavailable,
      events: full ? recent.map(row => ({ ...row, at: new Date(row.at).toISOString() })) : recent.map(sharedEvent),
    }, null, 2) + '\n';
    return this.pending;
  }

  snapshot(expected: string): string {
    if (!this.pending || expected !== this.pending) throw new Error('The preview changed. Refresh the report before saving.');
    return this.pending;
  }
}
