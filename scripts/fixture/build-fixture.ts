// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Builds only the fixture driver (dist/fixture.cjs) with the same options scripts/build.ts uses for it,
// so the fixture can be generated while other bundles are still in progress.
// Usage: node scripts/fixture/build-fixture.ts && electron dist/fixture.cjs
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const IMPORT_META_BANNER = 'var __vl_import_meta_url = require("node:url").pathToFileURL(__filename).href;';

await build({
  entryPoints: [join(root, 'scripts/fixture/run.ts')],
  outfile: join(root, 'dist/fixture.cjs'),
  bundle: true,
  sourcemap: 'linked',
  logLevel: 'info',
  legalComments: 'none',
  absWorkingDir: root,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'uiohook-napi', 'get-windows', 'koffi', 'sherpa-onnx-node', 'ffmpeg-static'],
  define: { 'import.meta.url': '__vl_import_meta_url' },
  banner: { js: IMPORT_META_BANNER },
});
