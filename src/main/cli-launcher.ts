// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { cliLauncher } from '../core/cli-launcher.ts';

/** Only the folder chosen in the native dialog reaches this function. Never replace an existing command. */
export async function installCliLauncher(folder: string, platform: NodeJS.Platform, executable: string, devApp?: string): Promise<string> {
  const { name, text } = cliLauncher(platform, executable, devApp);
  const path = join(folder, name);
  const temp = join(folder, '.visuallearner-' + randomUUID());
  const file = await open(temp, 'wx', 0o755);
  try {
    try {
      await file.writeFile(text);
      if (platform !== 'win32') await file.chmod(0o755);
    } finally {
      await file.close();
    }
    try {
      await link(temp, path);
      return path;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const existing = await lstat(path);
    if (existing.isFile() && existing.size === Buffer.byteLength(text) && (platform === 'win32' || (existing.mode & 0o111) !== 0)) {
      const saved = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        if ((await saved.stat()).isFile() && await saved.readFile('utf8') === text) return path;
      } finally { await saved.close(); }
    }
    throw new Error('This folder already contains a different ' + name + '. Choose another folder.');
  } finally {
    await unlink(temp);
  }
}
