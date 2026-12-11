// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Shared helpers for the llm-* tests: temp folders, fake CLI installs, tiny images, call logs.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = dirname(fileURLToPath(import.meta.url));

export function tempDir(prefix = 'vl-llm-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Copies a fixture script to `<dir>/<name>` and makes it executable (fixtures may lose the bit when copied around). */
export function installFake(dir: string, fixture: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, name);
  copyFileSync(join(FIXTURES, fixture), dest);
  chmodSync(dest, 0o755);
  return dest;
}

/** A fake versioned binary in its own folder (fake-version.mjs reads VERSION next to itself). */
export function installVersioned(dir: string, name: string, version: string): string {
  const bin = installFake(dir, 'fake-version.mjs', name);
  writeFileSync(join(dir, 'VERSION'), version);
  return bin;
}

/** process.env with this Node first on PATH (fake CLIs start with `#!/usr/bin/env node`) plus extras. */
export function testEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? ''), ...extra };
}

/** A valid 1×1 PNG; `variant` changes one pixel so the content (and hash) differs. */
export function writePng(file: string, variant = 0): string {
  const base = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, variant ? Buffer.concat([base, Buffer.from([variant])]) : base);
  return file;
}

export function readLog(file: string): Record<string, any>[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export function blankEngine(provider: 'claude-code' | 'codex' | 'anthropic' | 'openai' | 'handoff' | 'fake', extra: Record<string, unknown> = {}) {
  return { provider, model: null, baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null, ...extra } as {
    provider: typeof provider;
    model: string | null;
    baseUrl: string | null;
    apiKeyEnv: string | null;
    handoffDir: string | null;
    binary: string | null;
  };
}
