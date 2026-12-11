// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Assemble distribution materials from the exact installed dependencies and build inputs.
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export async function stageNotices(root: string, inputs: string[]) {
  const out = join(root, 'dist/notices');
  const modules = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')).packages as Record<string, {dev?: boolean; version: string; license?: string}>;
  await mkdir(out, { recursive: true });
  const inventory: string[] = [];
  for (const [path, meta] of Object.entries(modules)) {
    if (!path || (meta.dev && !inputs.some(p => p.startsWith(path + '/')))) continue;
    const dir = join(root, path);
    if (!existsSync(dir)) continue;
    const label = path.replaceAll('node_modules/', '').replaceAll('/', '_');
    const files = await readdir(dir, { withFileTypes: true });
    let notices = files.filter(f => f.isFile() && /^(?:licen[cs]e|copying|notice|copyright)(?:[.-]|$)/i.test(f.name));
    if (!notices.length) notices = files.filter(f => f.isFile() && /^readme(?:\.|$)/i.test(f.name));
    for (const f of notices) await cp(join(dir, f.name), join(out, label + '-' + f.name));
    inventory.push(path + ' ' + meta.version + ' · ' + (meta.license || 'See accompanying notice'));
  }
  await writeFile(join(out, 'packages.txt'), inventory.sort().join('\n') + '\n');
  // The Dagre distribution keeps its bundled code attribution beside the compiled JS.
  await cp(join(root, 'node_modules/@dagrejs/dagre/dist/dagre.esm.js.LEGAL.txt'), join(out, 'dagre-bundled-notices.txt'));
  await cp(join(root, 'build/licenses'), join(out, 'licenses'), { recursive: true });
  for (const file of ['LICENSE', 'LICENSES.chromium.html']) await cp(join(root, 'node_modules/electron/dist', file), join(out, 'Electron-' + file));
  // libuiohook is statically linked into a replaceable N-API module. Include the
  // matching wrapper and library sources, build recipe and licenses for rebuilding it.
  const dir = join(root, 'node_modules/uiohook-napi');
  const target = join(out, 'uiohook-napi-source');
  await mkdir(target, {recursive: true});
  for (const file of ['src', 'libuiohook', 'binding.gyp', 'package.json', 'LICENSE', 'README.md']) {
    await cp(join(dir, file), join(target, file), { recursive: true });
  }
}
