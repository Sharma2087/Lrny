// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectBinary, inspectTree } from '../scripts/native-licenses.ts';

/** A minimal 64-bit Mach-O image whose symbol table holds the given names. */
function macho(symbols: { name: string; defined: boolean }[], extraText = ''): Buffer {
  const strings = Buffer.from('\0' + symbols.map((s) => s.name + '\0').join(''), 'latin1');
  const symoff = 32 + 24;
  const stroff = symoff + symbols.length * 16;
  const buf = Buffer.alloc(stroff + strings.length + extraText.length + 1);
  buf.writeUInt32LE(0xfeedfacf, 0);
  buf.writeUInt32LE(1, 16); // one load command
  buf.writeUInt32LE(24, 20);
  buf.writeUInt32LE(0x2, 32); // LC_SYMTAB
  buf.writeUInt32LE(24, 36);
  buf.writeUInt32LE(symoff, 40);
  buf.writeUInt32LE(symbols.length, 44);
  buf.writeUInt32LE(stroff, 48);
  buf.writeUInt32LE(strings.length, 52);
  let strx = 1;
  symbols.forEach((s, i) => {
    buf.writeUInt32LE(strx, symoff + i * 16);
    buf.writeUInt8(s.defined ? 0x0f : 0x01, symoff + i * 16 + 4);
    strx += s.name.length + 1;
  });
  strings.copy(buf, stroff);
  buf.write(extraText, stroff + strings.length, 'latin1');
  return buf;
}

const FFMPEG_OK = 'libavcodec license: LGPL version 2.1 or later\0--disable-autodetect --enable-shared --disable-doc --enable-videotoolbox';

test('a library that defines eSpeak NG functions is reported; one that only refers to them, or names speakers, is not', () => {
  const carries = inspectBinary(macho([{ name: '_espeak_Initialize', defined: true }, { name: '_LoadPhData', defined: true }, { name: '_malloc', defined: false }]));
  assert.equal(carries?.kind, 'Mach-O');
  assert.match(carries!.findings.join('\n'), /eSpeak NG \(GPL 3 or later\): defines _espeak_Initialize, _LoadPhData/);

  const refersOnly = inspectBinary(macho([{ name: '_espeak_Initialize', defined: false }, { name: '_SherpaOnnxCreateOfflineSpeakerDiarization', defined: true }], 'espeak-ng is no longer used. has_espeak use_espeak'));
  assert.deepEqual(refersOnly, { kind: 'Mach-O', findings: [] });
});

test('Windows and Linux libraries are judged by the messages eSpeak NG prints', () => {
  const dll = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64), Buffer.from('The espeak-ng library has not been initialized')]);
  assert.match(inspectBinary(dll)!.findings[0]!, /its messages are in the file/);
  const so = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(64), Buffer.from('OfflineSpeakerDiarization')]);
  assert.deepEqual(inspectBinary(so), { kind: 'ELF', findings: [] });
});

test('an FFmpeg built with GPL, version 3 or non-free parts is reported; the LGPL build is not', () => {
  assert.deepEqual(inspectBinary(macho([], FFMPEG_OK))!.findings, []);
  const gpl = inspectBinary(macho([], 'libavcodec license: GPL version 3 or later\0--enable-gpl --enable-version3 --enable-libx264 --enable-nonfree'))!.findings;
  assert.match(gpl[0]!, /FFmpeg built with --enable-gpl --enable-version3 --enable-nonfree/);
  assert.match(gpl[1]!, /licence other than LGPL 2\.1 or later/);
});

test('text, scripts and Java class files are not compiled binaries', () => {
  assert.equal(inspectBinary(Buffer.from('espeak_Initialize is mentioned in a README')), null);
  const javaClass = Buffer.alloc(64);
  javaClass.writeUInt32BE(0xcafebabe, 0);
  javaClass.writeUInt32BE(52, 4);
  assert.equal(inspectBinary(javaClass), null);
});

test('a folder is walked, findings name the file, and a damaged binary fails closed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vl-native-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'app', 'lib'), { recursive: true });
  await writeFile(join(dir, 'app', 'lib', 'clean.dylib'), macho([{ name: '_SherpaOnnxCreateVoiceActivityDetector', defined: true }]));
  await writeFile(join(dir, 'app', 'notes.txt'), 'The espeak-ng library has not been initialized');
  assert.deepEqual(inspectTree(dir), { binaries: 1, findings: [] });

  await writeFile(join(dir, 'app', 'lib', 'speech.dylib'), macho([{ name: '_espeak_ng_Initialize', defined: true }]));
  const damaged = macho([{ name: '_x', defined: true }]);
  damaged.writeUInt32LE(9, 16); // claims more load commands than the file holds
  await writeFile(join(dir, 'app', 'lib', 'damaged.dylib'), damaged);
  const found = inspectTree(dir);
  assert.equal(found.binaries, 3);
  assert.deepEqual(found.findings.map((f) => f.file).sort(), [join('app', 'lib', 'damaged.dylib'), join('app', 'lib', 'speech.dylib')]);
  assert.match(found.findings.find((f) => f.file.endsWith('damaged.dylib'))!.finding, /could not be inspected/);
});
