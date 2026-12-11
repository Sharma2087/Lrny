// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Resumable, verified downloads of speech models. A `.part` file grows across attempts (HTTP Range), the content is
// checked against the SHA-256 (or git blob SHA-1) from the Hugging Face tree API, and a model folder gets its
// `.complete` marker only after every file passed. Cancelling keeps the `.part` so the next run resumes.
import { withWriteLock } from '../util/write-lock.ts';
import { restoreWeights } from './restore.ts';
import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { open, rename, rm, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { CancelledError, isCancelled, sleep, throwIfAborted } from '../util/abort.ts';
import { ensureDir, writeJson } from '../util/fs.ts';
import { COMPLETE_MARKER, SPEECH_MODELS, isInstalled, modelDir, withDependencies, type SpeechModelDef } from './models.ts';

export interface DownloadProgress {
  received: number;
  /** null when neither the caller nor the server said how big the file is. */
  total: number | null;
}

export interface DownloadOptions {
  sha256?: string | null;
  gitSha1?: string | null;
  size?: number | null;
  signal?: AbortSignal;
  onProgress?: (p: DownloadProgress) => void;
  /** Consecutive failed attempts (without new bytes) before giving up. */
  retries?: number;
  retryDelayMs?: number;
  /** Abort and retry an attempt that receives nothing for this long. */
  stallTimeoutMs?: number;
  /** Minimum time between progress callbacks (the final one always fires). */
  progressIntervalMs?: number;
}

export class ChecksumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChecksumError';
  }
}

class PermanentError extends Error {}
class TransientError extends Error {}

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

function sizeOf(p: string): number {
  try {
    return statSync(p).size;
  } catch {
    return -1;
  }
}

/** SHA-256 of a file, or its git blob SHA-1 (`blob <size>\0` + content) when algo is 'git-sha1'. */
export function hashFile(file: string, algo: 'sha256' | 'git-sha1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash(algo === 'sha256' ? 'sha256' : 'sha1');
    if (algo === 'git-sha1') h.update(`blob ${statSync(file).size}\0`);
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

async function verify(file: string, opts: DownloadOptions, label: string): Promise<void> {
  const size = sizeOf(file);
  if (opts.size != null && size !== opts.size) throw new ChecksumError(`${label} has the wrong size (${size} bytes instead of ${opts.size}). Download it again.`);
  if (opts.sha256) {
    const got = await hashFile(file, 'sha256');
    if (got !== opts.sha256.toLowerCase()) throw new ChecksumError(`${label} failed its SHA-256 check (the download was damaged or changed). Download it again; if this keeps happening, check for a proxy that rewrites downloads.`);
  }
  if (opts.gitSha1) {
    const got = await hashFile(file, 'git-sha1');
    if (got !== opts.gitSha1.toLowerCase()) throw new ChecksumError(`${label} failed its checksum check (the download was damaged or changed). Download it again.`);
  }
}

function friendly(err: unknown, label: string): Error {
  const e = err as Error & { cause?: { code?: string; message?: string } };
  const reason = e.cause?.code ?? e.cause?.message ?? e.message ?? String(err);
  return new Error(`Could not download ${label}: ${reason}. Check your internet connection and try again — the download resumes where it stopped.`);
}

/**
 * Downloads url to dest through `dest.part`, resuming with an HTTP Range request and retrying transient failures.
 * The finished file is verified before it is renamed into place. Cancel throws CancelledError and keeps the `.part`.
 */
export async function downloadFile(url: string, dest: string, opts: DownloadOptions = {}): Promise<void> {
  const { signal } = opts;
  throwIfAborted(signal);
  const label = basename(dest);
  await ensureDir(dirname(dest));
  if (sizeOf(dest) >= 0 && (opts.size == null || sizeOf(dest) === opts.size)) {
    try {
      await verify(dest, opts, label);
      opts.onProgress?.({ received: sizeOf(dest), total: sizeOf(dest) });
      return;
    } catch (err) {
      if (!(err instanceof ChecksumError)) throw err;
      await rm(dest, { force: true });
    }
  }
  const part = `${dest}.part`;
  const retries = opts.retries ?? 6;
  const baseDelay = opts.retryDelayMs ?? 1000;
  let failures = 0;
  for (;;) {
    throwIfAborted(signal);
    const before = Math.max(0, sizeOf(part));
    try {
      await attempt(url, part, opts, label);
      break;
    } catch (err) {
      if (signal?.aborted) throw new CancelledError();
      if (err instanceof PermanentError || err instanceof ChecksumError) throw err;
      if (isCancelled(err)) throw err;
      failures = Math.max(0, sizeOf(part)) > before ? 1 : failures + 1;
      if (failures > retries) throw friendly(err, label);
      await sleep(Math.min(30_000, baseDelay * 2 ** (failures - 1)), signal);
    }
  }
  try {
    await verify(part, opts, label);
  } catch (err) {
    if (err instanceof ChecksumError) await rm(part, { force: true });
    throw err;
  }
  await rename(part, dest);
}

async function attempt(url: string, part: string, opts: DownloadOptions, label: string): Promise<void> {
  let have = Math.max(0, sizeOf(part));
  if (opts.size != null && have > opts.size) {
    await rm(part, { force: true });
    have = 0;
  }
  if (opts.size != null && have === opts.size) return;

  const ctl = new AbortController();
  const onAbort = () => ctl.abort(new CancelledError());
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const stallMs = opts.stallTimeoutMs ?? 60_000;
  let stall: NodeJS.Timeout | undefined;
  const armStall = () => {
    clearTimeout(stall);
    stall = setTimeout(() => ctl.abort(new TransientError(`no data for ${Math.round(stallMs / 1000)} s`)), stallMs);
  };
  const headers: Record<string, string> = { 'accept-encoding': 'identity', 'user-agent': 'Lrny' };
  if (have > 0) headers.range = `bytes=${have}-`;
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    armStall();
    let res: Response;
    try {
      res = await fetch(url, { headers, signal: ctl.signal, redirect: 'follow' });
    } catch (err) {
      throw ctl.signal.reason instanceof Error ? ctl.signal.reason : err;
    }
    if (res.status === 416) {
      await res.body?.cancel();
      if (opts.size != null && have === opts.size) return;
      await rm(part, { force: true });
      throw new TransientError('the server rejected the resume point');
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (RETRY_STATUS.has(res.status)) throw new TransientError(`HTTP ${res.status}`);
      throw new PermanentError(`Could not download ${label}: the server answered HTTP ${res.status}. Check your internet connection (or proxy) and try again later.`);
    }
    let append = false;
    let total: number | null = opts.size ?? null;
    if (res.status === 206) {
      const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers.get('content-range') ?? '');
      if (!m || Number(m[1]) !== have) {
        await res.body?.cancel();
        await rm(part, { force: true });
        throw new TransientError('the server resumed at the wrong place');
      }
      append = true;
      if (total == null && m[3] !== '*') total = Number(m[3]);
    } else {
      have = 0;
      const len = Number(res.headers.get('content-length'));
      if (total == null && Number.isFinite(len) && len > 0) total = len;
    }
    fh = await open(part, append ? 'a' : 'w');
    let received = have;
    const interval = opts.progressIntervalMs ?? 200;
    let lastReport = 0;
    opts.onProgress?.({ received, total });
    if (!res.body) throw new TransientError('empty response');
    try {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
        armStall();
        await fh.write(chunk);
        received += chunk.byteLength;
        if (total != null && received > total) throw new ChecksumError(`${label} is larger than expected. Download it again.`);
        const now = Date.now();
        if (opts.onProgress && now - lastReport >= interval) {
          lastReport = now;
          opts.onProgress({ received, total });
        }
      }
    } catch (err) {
      if (err instanceof ChecksumError) throw err;
      throw ctl.signal.reason instanceof Error ? ctl.signal.reason : err;
    }
    opts.onProgress?.({ received, total });
    if (total != null && received < total) throw new TransientError(`the connection closed after ${received} of ${total} bytes`);
  } finally {
    clearTimeout(stall);
    opts.signal?.removeEventListener('abort', onAbort);
    await fh?.close();
  }
}

export interface ModelDownloadProgress {
  /** The model being downloaded right now (may be a dependency such as the VAD). */
  modelId: string;
  file: string;
  fileReceived: number;
  fileTotal: number;
  /** Bytes for everything this call installs. */
  received: number;
  total: number;
}

export interface EnsureModelOptions {
  signal?: AbortSignal;
  onProgress?: (p: ModelDownloadProgress) => void;
  /** For tests: a catalog other than the built-in one. */
  catalog?: readonly SpeechModelDef[];
  download?: Pick<DownloadOptions, 'retries' | 'retryDelayMs' | 'stallTimeoutMs' | 'progressIntervalMs'>;
}

const inFlight = new Map<string, Promise<string>>();

/**
 * Downloads and verifies a model and everything it requires, then writes each folder's `.complete` marker.
 * Returns the model folder. Concurrent calls for the same model share one download.
 */
export function ensureModel(modelsDir: string, id: string, opts: EnsureModelOptions = {}): Promise<string> {
  const key = `${modelsDir}\0${id}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = ensureDir(modelsDir).then(() => withWriteLock(modelsDir, 'speech', () => install(modelsDir, id, opts))).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function install(modelsDir: string, id: string, opts: EnsureModelOptions): Promise<string> {
  const catalog = opts.catalog ?? SPEECH_MODELS;
  const todo = withDependencies(id, catalog).filter((m) => !isInstalled(modelsDir, m.id, catalog));
  const total = todo.reduce((n, m) => n + m.files.reduce((k, f) => k + f.size, 0), 0);
  throwIfAborted(opts.signal);
  const { bavail, bsize } = await statfs(modelsDir);
  let extra = 0, peak = 0;
  for (const m of todo) for (const f of m.files) {
    const base = modelDir(modelsDir, m.id);
    const saved = f.restore ?? f;
    if (sizeOf(join(base, saved.name)) === saved.size) continue;
    const partial = Math.max(0, sizeOf(join(base, f.name + '.part')), sizeOf(join(base, f.name)));
    extra += Math.max(0, f.size - partial);
    peak = Math.max(peak, extra + (f.restore?.size ?? 0));
    if (f.restore) extra += f.restore.size - f.size;
  }
  if (peak && bavail * bsize < peak + 128_000_000) {
    throw new Error('Free up space before downloading. This installation needs about ' + Math.ceil((peak + 128_000_000) / 1e6) + ' MB available, including temporary files.');
  }
  let doneBefore = 0;
  for (const m of todo) {
    const dir = await ensureDir(modelDir(modelsDir, m.id));
    for (const f of m.files) {
      throwIfAborted(opts.signal);
      const dest = join(dir, f.name);
      const report = (fileReceived: number) =>
        opts.onProgress?.({ modelId: m.id, file: f.name, fileReceived, fileTotal: f.size, received: doneBefore + fileReceived, total });
      const target = f.restore && join(dir, f.restore.name);
      if (target && f.restore && sizeOf(target) === f.restore.size && await hashFile(target, 'sha256') === f.restore.sha256) {
        report(f.size);
        doneBefore += f.size;
        continue;
      }
      const dl = () =>
        downloadFile(f.url, dest, { ...opts.download, sha256: f.sha256, gitSha1: f.gitSha1, size: f.size, signal: opts.signal, onProgress: (p) => report(p.received) });
      // A file already there (an earlier, interrupted install) is checked against its hash too; a damaged one is
      // deleted and fetched again.
      try {
        await dl();
      } catch (err) {
        // One fresh retry after a damaged download; the damaged .part is already gone.
        if (!(err instanceof ChecksumError)) throw err;
        await dl();
      }
      if (target && f.restore) {
        await restoreWeights(dest, target, f.restore, opts.signal);
        await rm(dest, { force: true });
      }
      doneBefore += f.size;
    }
    throwIfAborted(opts.signal);
    await writeJson(join(dir, COMPLETE_MARKER), { id: m.id, completedAt: new Date().toISOString(), files: m.files.map((f) => f.restore ?? { name: f.name, size: f.size, sha256: f.sha256, gitSha1: f.gitSha1 }) });
  }
  return modelDir(modelsDir, id);
}
