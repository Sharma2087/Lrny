// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// `npm run preview`: the renderer in a plain browser against the in-memory mock API (no Electron).
// Builds src/renderer/preview.tsx as main.js next to copies of index.html and styles.css, serves them, and rebuilds
// on change (the page reloads itself). Usage: node scripts/preview.ts [--port 5180]
import { context } from 'esbuild';
import { watch } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src/renderer');
const out = join(root, 'dist/preview');
const portArg = process.argv.indexOf('--port');
const port = Number(portArg > 0 ? process.argv[portArg + 1] : (process.env.PORT ?? 5180));
const STATIC = ['index.html', 'styles.css', 'teleprompter.html', 'teleprompter.css'];

const copyStatic = async () => {
  await mkdir(join(out, 'assets'), { recursive: true });
  await copyFile(join(root, 'assets/lrny.svg'), join(out, 'assets/lrny.svg'));
  await Promise.all(STATIC.map((f) => copyFile(join(src, f), join(out, f))));
  await copyFile(join(root, 'docs/Lrny-User-Guide.pdf'), join(out, 'Lrny-User-Guide.pdf'));
};

await rm(out, { recursive: true, force: true });
await copyStatic();

const ctx = await context({
  entryPoints: { main: join(src, 'preview.tsx'), reader: join(src, 'reader.ts') },
  outdir: out,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome140',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.svg': 'text' },
  sourcemap: 'linked',
  logLevel: 'info',
  absWorkingDir: root,
});
await ctx.watch();
const served = await ctx.serve({ servedir: out, port, host: '127.0.0.1' });

// Watch the folder, not the files: editors (and atomic writes) replace a file by renaming a new one over it, after
// which a watcher on the old file never fires again.
let pending: ReturnType<typeof setTimeout> | null = null;
watch(src, (_event, name) => {
  if (!name || !STATIC.includes(String(name))) return;
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => void copyStatic().then(() => ctx.rebuild()).catch(() => {}), 50);
});

watch(join(root, 'assets'), (_event, name) => {
  if (name === 'lrny.svg') void copyStatic().then(() => ctx.rebuild()).catch(err => console.error(err));
});

console.log(`\nLrny preview (mock data): http://127.0.0.1:${served.port}/`);
console.log('Add ?platform=win32 to preview Windows labels. Press Ctrl+C to stop.\n');

const stop = async () => {
  await ctx.dispose();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
