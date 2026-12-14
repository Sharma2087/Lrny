// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Publish from a sibling staging directory so skill scanners see complete bundles.
// A digest covers every path and regular file except this app's own receipt.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { withWriteLock } from '../util/write-lock.ts';
import { ExportError } from './errors.ts';

export const MARKER_FILE = '.visuallearner.json';
interface Receipt {
  tool: 'visuallearner';
  kind: string;
  slug: string;
  project?: string;
  library?: string;
}

const changed = (dir: string) => new ExportError('conflict',
  `The existing skill at ${dir} has edits or its original contents cannot be verified. Its files were preserved.`,
  'Move that skill folder aside if you want Lrny to publish a fresh copy.');

async function digest(dir: string): Promise<string | null> {
  const hash = createHash('sha256');
  const visit = async (parent: string, relative: string): Promise<boolean> => {
    for (const name of (await readdir(parent)).sort()) {
      if (!relative && name === MARKER_FILE) continue;
      const path = join(parent, name);
      const rel = relative ? relative + '/' + name : name;
      const st = await lstat(path);
      if (st.isDirectory()) {
        hash.update(JSON.stringify(['dir', rel]));
        if (!await visit(path, rel)) return false;
      } else if (st.isFile()) {
        const content = createHash('sha256');
        for await (const chunk of createReadStream(path)) content.update(chunk);
        hash.update(JSON.stringify(['file', rel, content.digest('hex')]));
      } else return false;
    }
    return true;
  };
  return await visit(dir, '') ? hash.digest('hex') : null;
}

async function existingReceipt(dir: string): Promise<Record<string, unknown> | null> {
  const st = await lstat(dir).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
  if (!st) return null;
  if (!st.isDirectory()) throw changed(dir);
  const file = join(dir, MARKER_FILE);
  if (!(await lstat(file).catch(() => null))?.isFile()) throw changed(dir);
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw changed(dir);
  return raw as Record<string, unknown>;
}

function matches(marker: Record<string, unknown>, expected: Receipt): boolean {
  return ['tool', 'kind', 'slug', 'project', 'library'].every(key => marker[key] === expected[key as keyof Receipt]);
}

const lockName = (dir: string) => 'skill-' + createHash('sha256').update(basename(dir).normalize('NFC').toLowerCase()).digest('hex').slice(0, 24);

/** A read-only freshness check for a previously published copy. */
export async function verifyManagedSkill(dir: string, expected: Receipt, version: number): Promise<void> {
  const marker = await existingReceipt(dir);
  if (!marker || !matches(marker, expected) || marker.version !== version || marker.status !== 'approved'
    || typeof marker.checksum !== 'string' || await digest(dir) !== marker.checksum) throw changed(dir);
}

export async function publishSkill<T extends Receipt>(dest: string, marker: T, fill: (dir: string) => Promise<void>, validate?: () => Promise<void>): Promise<void> {
  const root = dirname(dest);
  await mkdir(root, { recursive: true });
  await withWriteLock(root, lockName(dest), async () => {
    const work = await mkdtemp(join(dirname(root), '.visuallearner-stage-'));
    const next = join(work, 'next');
    const old = join(work, 'previous');
    let moved = false;
    try {
      await mkdir(next);
      await fill(next);
      const checksum = await digest(next);
      if (!checksum) throw new Error('The staged skill must contain only regular files and directories.');
      await writeFile(join(next, MARKER_FILE), JSON.stringify({ ...marker, checksum }, null, 2) + '\n', { flag: 'wx' });
      const previous = await existingReceipt(dest);
      if (previous) {
        if (!matches(previous, marker)) throw changed(dest);
        const actual = await digest(dest);
        if (!actual || actual !== (previous.checksum ?? checksum)) throw changed(dest);
      }
      await validate?.();
      if (previous) { await rename(dest, old); moved = true; }
      await rename(next, dest);
      moved = false;
    } finally {
      if (moved) await rename(old, dest);
      await rm(work, { recursive: true, force: true });
    }
  });
}

export async function removeManagedSkill(dir: string, expected: Receipt): Promise<void> {
  await withWriteLock(dirname(dir), lockName(dir), async () => {
    const marker = await existingReceipt(dir);
    if (!marker) return;
    if (!matches(marker, expected) || typeof marker.checksum !== 'string' || await digest(dir) !== marker.checksum) throw changed(dir);
    await rm(dir, { recursive: true });
  });
}
