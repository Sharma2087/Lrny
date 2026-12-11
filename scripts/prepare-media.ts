// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Build-time only. The desktop app never downloads or selects a codec from PATH.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile, rename, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';

const version = '8.1.2';
const source = 'ffmpeg-' + version + '.tar.xz';
const release = 'https://github.com/mt-mograph/ffmpeg-lgpl/releases/download/' + version + '/';
const winZlib = 'mingw-w64-x86_64-zlib-1.3.2-3-any.pkg.tar.zst';
const hashes: Readonly<Record<string, string>> = {
  [winZlib]: 'ffde6f4ed2d879477c93b37ff14c319baf480a2aeafc065edeceafba26b71e90',
  [source]: '464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c',
  'ffmpeg-darwin-arm64.gz': '0c6dd6d1d0197048be12263ad34afc7f99464ea18679abca7aa111a94107b3c4',
  'ffmpeg-darwin-x64.gz': '6e03487ac953e64a39d9372fbfa883cbdf756be14dd88aeb85a37b6562e25196',
  'ffmpeg-win32-x64.gz': '3b54a9c2107cc1e4044c48ff3ea534b59e44869650a9326835c36fde5e8444cd',
};

export function verifyAsset(name: string, data: Buffer) {
  if (createHash('sha256').update(data).digest('hex') !== hashes[name]) {
    throw new Error('Unexpected SHA-256 for ' + name + '. Refusing to use this file.');
  }
}

export function verifyLicense(info: string, license: string) {
  if (!info.startsWith('ffmpeg version ' + version + ' ') ||
      /--enable-(?:nonfree|gpl|version3)\b/i.test(info) ||
      !/GNU Lesser General Public\s+License/i.test(license) || !/version 2\.1/i.test(license) ||
      /not (?:legally )?redistributable/i.test(license)) {
    throw new Error('Expected the reviewed LGPL 2.1 FFmpeg ' + version + ' build.');
  }
}

async function asset(name: string, cache: string) {
  const file = join(cache, name);
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    console.log('Fetching ' + name + ' for Lrny…');
    const url = name === winZlib ? 'https://repo.msys2.org/mingw/mingw64/' + name : release + name;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok || !response.url.startsWith('https://')) throw new Error('Could not fetch ' + name + ' (' + response.status + ')');
    bytes = Buffer.from(await response.arrayBuffer());
    verifyAsset(name, bytes);
    const temp = file + '.' + process.pid + '.tmp';
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, file);
  }
  verifyAsset(name, bytes);
  return bytes;
}

// Read named regular files from a digest-verified MSYS2 tar. Never extract archive paths.
export function tarMember(tar: Buffer, member: string) {
  for (let offset = 0; offset + 512 <= tar.length && tar[offset];) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const size = parseInt(header.toString('ascii', 124, 136).trim(), 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('Invalid tar header.');
    if (name === member && (header[156] === 48 || header[156] === 0)) return tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + 512 * Math.ceil(size / 512);
  }
  throw new Error('Missing file in the zlib package: ' + member);
}

export async function prepareMedia(production = false) {
  const target = process.platform + '-' + process.arch;
  const archive = 'ffmpeg-' + target + '.gz';
  if (!hashes[archive]) {
    if (production) throw new Error('No reviewed FFmpeg package for ' + target);
    // Other development hosts can use an explicitly supplied local executable.
    if (!process.env.VL_FFMPEG) console.warn('Set VL_FFMPEG to a local FFmpeg executable for media processing on ' + target + '.');
    return;
  }
  const root = join(import.meta.dirname, '..');
  const cache = join(root, 'runs', 'media-cache', version);
  const out = join(root, 'dist', 'media');
  await mkdir(cache, { recursive: true });
  await mkdir(out, { recursive: true });
  const compressed = await asset(archive, cache);
  if (process.platform === 'win32') {
    const tar = zstdDecompressSync(await asset(winZlib, cache), { maxOutputLength: 10_000_000 });
    await writeFile(join(out, 'zlib1.dll'), tarMember(tar, 'mingw64/bin/zlib1.dll'));
    await writeFile(join(out, 'zlib-LICENSE.txt'), tarMember(tar, 'mingw64/share/licenses/zlib/LICENSE'));
  }
  const executable = join(out, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const temp = executable + '.' + process.pid + (process.platform === 'win32' ? '.tmp.exe' : '.tmp');
  await writeFile(temp, gunzipSync(compressed, { maxOutputLength: 100_000_000 }), { flag: 'wx' });
  await chmod(temp, 0o755);
  const inspect = (arg: string) => execFileSync(temp, ['-hide_banner', arg], { encoding: 'utf8' });
  verifyLicense(inspect('-version'), inspect('-L'));
  await rename(temp, executable);
  if (production) {
    await writeFile(join(out, source), await asset(source, cache));
    await copyFile(join(root, 'build/licenses/LGPLv2.1.txt'), join(out, 'COPYING.LGPLv2.1'));
    await copyFile(join(root, 'build/FFmpeg.md'), join(out, 'README.md'));
  }
}

if (import.meta.main) await prepareMedia();
