#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stand-in binary for discovery tests: `--version` prints `codex-cli <VERSION file next to it>`, fails for "broken", hangs for "hang".
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === '--version') {
  const here = dirname(fileURLToPath(import.meta.url));
  const v = readFileSync(join(here, 'VERSION'), 'utf8').trim();
  if (v === 'broken') {
    console.error('Error: spawn vendor/codex ENOENT');
    process.exit(1);
  }
  if (v === 'hang') setInterval(() => {}, 1000);
  else console.log(`codex-cli ${v}`);
} else {
  process.exit(2);
}
