// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Whisperian's byte-shuffle-gzip-v1. A fixed 1 MiB block is stored as four byte planes.
// Keep memory bounded even for the 2B model, and never load a partially restored graph.
import { createReadStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { createGunzip } from 'node:zlib';
import { createHash } from 'node:crypto';
import { throwIfAborted } from '../util/abort.ts';

export async function restoreWeights(source: string, target: string, expected: { size: number; sha256: string }, signal?: AbortSignal) {
  const tmp = target + '.unpacking';
  const file = await open(tmp, 'w', 0o600);
  const digest = createHash('sha256');
  const block = Buffer.allocUnsafe(1024 * 1024);
  const unpacked = Buffer.allocUnsafe(block.length);
  let used = 0, total = 0;
  const flush = async () => {
    const n = Math.floor(used / 4);
    for (let i = 0; i < n; i++) {
      unpacked[4*i] = block[i]!;
      unpacked[4*i+1] = block[n+i]!;
      unpacked[4*i+2] = block[2*n+i]!;
      unpacked[4*i+3] = block[3*n+i]!;
    }
    block.copy(unpacked, 4*n, 4*n, used);
    const bytes = unpacked.subarray(0, used);
    digest.update(bytes);
    await file.writeFile(bytes);
    used = 0;
  };
  const input = createReadStream(source, { signal });
  const gzip = createGunzip({ chunkSize: 128 * 1024 });
  input.on('error', err => gzip.destroy(err));
  try {
    for await (const chunk of input.pipe(gzip)) {
      throwIfAborted(signal);
      total += chunk.length;
      if (total > expected.size) throw new Error('The expanded model is larger than expected.');
      for (let i = 0; i < chunk.length;) {
        const n = chunk.copy(block, used, i, i + block.length - used);
        i += n;
        used += n;
        if (used === block.length) await flush();
      }
    }
    if (used) await flush();
    throwIfAborted(signal);
    if (total !== expected.size || digest.digest('hex') !== expected.sha256) throw new Error('The expanded speech model failed verification.');
    await file.close();
    await rename(tmp, target);
  } finally {
    input.destroy();
    gzip.destroy();
    await file.close();
    await rm(tmp, { force: true });
  }
}
