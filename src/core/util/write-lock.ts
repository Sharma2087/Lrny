// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Each candidate directory already contains its unique owner file when rename publishes it as the lock.
// A regular nonempty directory cannot be replaced by another rename, including during crash recovery.
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

async function removeEmpty(dir: string): Promise<void> {
  try { await rmdir(dir); }
  catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(code(e) ?? '')) throw e; }
}

async function recoverOwner(lock: string): Promise<void> {
  const status = await lstat(lock).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  if (!status) return;
  if (!status.isDirectory()) throw new Error('The write lock must be a regular directory. Check its folder and try again.');
  const files = await readdir(lock).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return []; throw e; });
  if (!files.length) return removeEmpty(lock);
  const name = files[0]!;
  const pid = /^owner-(\d+)-[0-9a-f-]+$/.exec(name)?.[1];
  if (!pid || files.length !== 1) return;
  try { process.kill(Number(pid), 0); return; }
  catch (e) { if (code(e) !== 'ESRCH') return; }
  // A second writer may already have recovered it. Only remove the exact deceased owner's file.
  await unlink(join(lock, name)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
  await removeEmpty(lock);
}

export async function withWriteLock<T>(dir: string, name: string, apply: () => Promise<T>): Promise<T> {
  const lock = join(dir, '.vl-' + name + '-write');
  const owner = 'owner-' + process.pid + '-' + randomUUID();
  const staging = await mkdtemp(join(dir, '.vl-' + name + '-'));
  let location = staging;
  try {
    await writeFile(join(staging, owner), '', { flag: 'wx' });
    const until = Date.now() + 10_000;
    for (;;) {
      try { await rename(staging, lock); location = lock; break; }
      catch (e) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(code(e) ?? '')) throw e;
        if (Date.now() >= until) throw new Error('Another process is updating this item. Try again when it finishes.');
        await recoverOwner(lock);
        await delay(8);
      }
    }
    return await apply();
  } finally {
    await unlink(join(location, owner)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
    await removeEmpty(location);
  }
}
