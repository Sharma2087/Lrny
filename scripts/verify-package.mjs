// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// electron-builder afterPack, before code signing changes executable bytes.
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { listPackage } from '@electron/asar';
import { Arch } from 'builder-util';
import { inspectTree } from './native-licenses.ts';

const binaries = {
  'darwin-arm64': '6213cab45ea996b2ffbdfde43c6976d00301f16cc5c15ddaf726f3f32b49c8b6',
  'darwin-x64': '7ccb878de9c2b1bc3504f75dc70fd957a1cd9f1badb5c1b4851f560c0d1a9e23',
  'win32-x64': 'bcae5acc89127af78a14714a2c18027e9d3315de6770d0a9dfe9b5fad40b703d',
};
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');

export default async function verifyPackage({ appOutDir, electronPlatformName, arch, packager }) {
  const key = electronPlatformName + '-' + Arch[arch];
  if (!binaries[key]) throw new Error('No verified media bundle for ' + key);
  const mac = electronPlatformName === 'darwin';
  const resources = mac ? join(appOutDir, packager.appInfo.productFilename + '.app/Contents/Resources') : join(appOutDir, 'resources');
  const media = join(resources, 'media');
  const expected = [mac ? 'ffmpeg' : 'ffmpeg.exe', 'ffmpeg-8.1.2.tar.xz', 'README.md', 'COPYING.LGPLv2.1'];
  if (!mac) expected.push('zlib1.dll', 'zlib-LICENSE.txt');
  const files = await readdir(media);
  if (files.sort().join() !== expected.slice().sort().join()) throw new Error('Unexpected packaged media files: ' + files.join(', '));
  if (await digest(join(media, expected[0])) !== binaries[key]) throw new Error('Unapproved packaged FFmpeg for ' + key);
  if (await digest(join(media, expected[1])) !== '464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c') throw new Error('Incorrect FFmpeg source.');
  if (!mac && await digest(join(media, 'zlib1.dll')) !== 'a2efc7d0985a82364e79e0fdde3570f7ad66cb8cf5d60d54355a80c2504325fe') throw new Error('Incorrect Windows zlib.');
  if (listPackage(join(resources, 'app.asar')).some(p => /(?:^|[\\/])(?:ffmpeg-static|fixture\.cjs)(?:[\\/]|$)/.test(p))) throw new Error('A test-only encoder or driver is in app.asar.');
  for (const file of ['Lrny-LICENSE.txt','Lrny-User-Guide.pdf','Lrny-THIRD-PARTY.md','licenses/licenses/LGPLv3.txt','licenses/licenses/feather.txt','licenses/licenses/uiohook-napi.txt','licenses/licenses/sherpa-onnx.txt','licenses/licenses/sherpa-onnx-components.txt','licenses/licenses/onnxruntime-notices.txt','licenses/dagre-bundled-notices.txt','licenses/Electron-LICENSES.chromium.html','licenses/uiohook-napi-source/binding.gyp']) {
    if (!(await lstat(join(resources, file))).isFile()) throw new Error('Missing ' + file);
  }
  // No compiled file may carry GPL speech code (sherpa-onnx before 2.0.0 had eSpeak NG inside it) or a GPL or
  // non-free FFmpeg. The check reads every binary in the package and never runs one.
  const native = inspectTree(appOutDir);
  if (native.findings.length) throw new Error('The package contains code it may not ship under these terms:\n' + native.findings.map(f => '  ' + f.file + ': ' + f.finding).join('\n'));
  if (native.binaries < 5) throw new Error('The native licence check found only ' + native.binaries + ' compiled files in ' + appOutDir + '.');
  console.log('Verified ' + key + ' media package, corresponding source and notices. No GPL speech code or GPL/non-free FFmpeg in ' + native.binaries + ' compiled files.');
}
