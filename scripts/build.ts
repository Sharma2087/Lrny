// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Bundles the app with esbuild: CJS for main, preload, cli (and the fixture driver); ESM for the renderer.
// Usage: node scripts/build.ts [--watch] [--production]
import { context, type BuildOptions, type Plugin } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareMedia } from './prepare-media.ts';
import { stageNotices } from './stage-notices.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

/** Native or binary-carrying packages stay outside the bundle and load at runtime. */
const NATIVE = ['electron', 'uiohook-napi', 'get-windows', 'koffi', 'sherpa-onnx-node', 'ffmpeg-static'];

// In CJS bundles import.meta.url is empty: replace it with a variable the banner sets.
const IMPORT_META_BANNER = 'var __vl_import_meta_url = require("node:url").pathToFileURL(__filename).href;';

const common: BuildOptions = {
  bundle: true,
  sourcemap: production ? false : 'linked',
  minify: production,
  logLevel: 'info',
  legalComments: 'eof',
  metafile: production,
  absWorkingDir: root,
};

const nodeCjs = (entry: string, outfile: string, extra: Partial<BuildOptions> = {}): BuildOptions => ({
  ...common,
  entryPoints: [join(root, entry)],
  outfile: join(dist, outfile),
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: NATIVE,
  define: { 'import.meta.url': '__vl_import_meta_url', 'import.meta.main': 'false' },
  banner: { js: IMPORT_META_BANNER },
  ...extra,
});

const copyStatic: Plugin = {
  name: 'copy-static',
  setup(build) {
    build.onEnd(async () => {
      await mkdir(join(dist, 'renderer'), { recursive: true });
      await cp(join(root, 'src/renderer/index.html'), join(dist, 'renderer/index.html'));
      for (const file of ['styles.css', 'teleprompter.html', 'teleprompter.css']) {
        await cp(join(root, 'src/renderer', file), join(dist, 'renderer', file));
      }
      await cp(join(root, 'assets'), join(dist, 'assets'), { recursive: true });
    });
  },
};

const builds: BuildOptions[] = [
  // __DEV__ keeps the live-check mode out of production bundles.
  nodeCjs('src/main/index.ts', 'main.cjs', { define: { 'import.meta.url': '__vl_import_meta_url', 'import.meta.main': 'false', __DEV__: String(!production) } }),
  nodeCjs('src/cli/main.ts', 'cli.cjs', { define: { 'import.meta.url': '__vl_import_meta_url', 'import.meta.main': 'true' }, banner: { js: '#!/usr/bin/env node\n' + IMPORT_META_BANNER } }),
  // The preload runs sandboxed: no Node built-ins beyond electron's renderer API, and no import.meta banner.
  {
    ...common,
    entryPoints: [join(root, 'src/preload/index.ts')],
    outfile: join(dist, 'preload.cjs'),
    platform: 'node',
    format: 'cjs',
    target: 'chrome140',
    external: ['electron'],
  },
  { ...common, entryPoints: [join(root, 'src/preload/teleprompter.ts')], outfile: join(dist, 'preload-prompter.cjs'), platform: 'node', format: 'cjs', external: ['electron'] },
  {
    ...common,
    entryPoints: { main: join(root, 'src/renderer/main.tsx'), reader: join(root, 'src/renderer/reader.ts') },
    outdir: join(dist, 'renderer'),
    platform: 'browser',
    format: 'esm',
    target: 'chrome140',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.svg': 'text' },
    plugins: [copyStatic],
  },
  {
    ...common,
    entryPoints: [join(root, 'src/preload/recorder.ts')],
    outfile: join(dist, 'preload-recorder.cjs'),
    platform: 'node',
    format: 'cjs',
    target: 'chrome140',
    external: ['electron'],
  },
  {
    ...common,
    entryPoints: [join(root, 'src/recorder/recorder.ts')],
    outdir: join(dist, 'recorder'),
    platform: 'browser',
    format: 'esm',
    target: 'chrome140',
    plugins: [
      {
        name: 'copy-recorder-html',
        setup(build) {
          build.onEnd(async () => {
            await mkdir(join(dist, 'recorder'), { recursive: true });
            await cp(join(root, 'src/recorder/index.html'), join(dist, 'recorder/index.html'));
          });
        },
      },
    ],
  },
  {
    ...common,
    entryPoints: [join(root, 'src/preload/hud.ts')],
    outfile: join(dist, 'preload-hud.cjs'),
    platform: 'node',
    format: 'cjs',
    target: 'chrome140',
    external: ['electron'],
  },
  {
    ...common,
    entryPoints: [join(root, 'src/hud/hud.ts')],
    outdir: join(dist, 'hud'),
    platform: 'browser',
    format: 'esm',
    target: 'chrome140',
    plugins: [
      {
        name: 'copy-hud-static',
        setup(build) {
          build.onEnd(async () => {
            await mkdir(join(dist, 'hud'), { recursive: true });
            await cp(join(root, 'src/hud/index.html'), join(dist, 'hud/index.html'));
            await cp(join(root, 'src/hud/hud.css'), join(dist, 'hud/hud.css'));
          });
        },
      },
    ],
  },
  nodeCjs('scripts/fixture/run.ts', 'fixture.cjs'),
  nodeCjs('scripts/live/runner.ts', 'live-runner.cjs', {
    plugins: [
      {
        name: 'copy-live-target',
        setup(build) {
          build.onEnd(async () => {
            await mkdir(join(dist, 'live'), { recursive: true });
            await cp(join(root, 'scripts/live/target.html'), join(dist, 'live/target.html'));
          });
        },
      },
    ],
  }),
];

if (!watch) await rm(dist, { recursive: true, force: true });
await prepareMedia(production);
const contexts = await Promise.all(builds.map((b) => context(b)));
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
  console.log('watching…');
} else {
  const results = await Promise.allSettled(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length) process.exit(1);
  if (production) await stageNotices(root, results.flatMap(r => r.status === 'fulfilled' ? Object.keys(r.value.metafile?.inputs ?? {}) : []));
}
