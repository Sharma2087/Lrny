// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Loads native modules from both the CJS bundles (where `require` exists) and ESM (tests, scripts).
import { createRequire } from 'node:module';

export const nativeRequire: NodeJS.Require = typeof require === 'function' ? require : createRequire(import.meta.url);

/** Inside a packaged app, binaries live in app.asar.unpacked rather than app.asar. */
export function unpackedPath(p: string): string {
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}
