// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafeSegment } from './export/common.ts';
import { lib } from './paths.ts';
import { withWriteLock } from './util/write-lock.ts';
import { sha256 } from './util/fs.ts';

/** Serialize workflow publication and approved pack copies across the desktop and processing CLIs. */
export async function withWorkflowWrite<T>(library: string, slug: string, apply: () => Promise<T>): Promise<T> {
  if (!isSafeSegment(slug)) throw new Error('The workflow name is invalid.');
  const root = lib.workflows(library);
  await mkdir(root, { recursive: true });
  if (!(await lstat(root)).isDirectory()) throw new Error('The workflow library must be a regular directory.');
  return withWriteLock(root, 'workflow-' + sha256(slug.normalize('NFC').toLowerCase()).slice(0, 32), async () => {
    const pack = await lstat(join(root, slug)).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (pack && !pack.isDirectory()) throw new Error('The workflow folder must be a regular directory inside the library.');
    if (pack) {
      const file = await lstat(join(root, slug, 'workflow.json')).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (file && !file.isFile()) throw new Error('The saved workflow must be a regular file.');
    }
    return apply();
  });
}
