// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyAsset, verifyLicense, tarMember } from '../scripts/prepare-media.ts';
import { runFfmpeg, ffmpegPath } from '../src/core/media/ffmpeg.ts';

test('unreviewed or nonredistributable media artifacts fail release checks', () => {
  const v = 'ffmpeg version 8.1.2 Copyright (c) the FFmpeg developers\nconfiguration: --disable-autodetect';
  const l = 'GNU Lesser General Public License version 2.1';
  verifyLicense(v, l);
  for (const flag of ['--enable-nonfree', '--enable-gpl', '--enable-version3']) assert.throws(() => verifyLicense(v + ' ' + flag, l));
  assert.throws(() => verifyLicense(v, 'not legally redistributable'));
  assert.throws(() => verifyLicense(v.replace('8.1.2', '6.0'), l));
  assert.throws(() => verifyAsset('ffmpeg-darwin-arm64.gz', Buffer.from('tampered')));
  assert.throws(() => verifyAsset('unknown', Buffer.alloc(0)));
});

test('the fixture encoder is outside production dependencies and the app uses the release tool', async t => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.dependencies['ffmpeg-static'], undefined);
  assert.ok(manifest.devDependencies['ffmpeg-static']);
  if (!['darwin','win32'].includes(process.platform) || process.env.VL_FFMPEG) return t.skip('uses a custom media tool');
  assert.doesNotMatch(ffmpegPath(), /ffmpeg-static/);
  const version = await runFfmpeg(['-version']);
  const license = await runFfmpeg(['-L']);
  verifyLicense(version.stdout.toString(), license.stdout.toString());
});

test('Windows loader accepts only the named regular archive member', () => {
  const tar = Buffer.alloc(2048);
  tar.write('mingw64/bin/zlib1.dll');
  tar.write('00000000003', 124);
  tar[156] = 48;
  tar.write('DLL', 512);
  assert.equal(tarMember(tar, 'mingw64/bin/zlib1.dll').toString(), 'DLL');
  assert.throws(() => tarMember(tar, '../zlib1.dll'));
  tar[156] = 50;
  assert.throws(() => tarMember(tar, 'mingw64/bin/zlib1.dll'));
});
