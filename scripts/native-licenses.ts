// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Looks inside compiled files for code that a packaged app may not carry under Lrny's own terms:
//   1. the eSpeak NG speech synthesiser (GPL 3 or later), found by the functions a library defines or by the messages
//      it prints. sherpa-onnx before 2.0.0 had it compiled into the speech library;
//   2. an FFmpeg configured with GPL, version 3 or non-free parts.
// It reads bytes only and never runs what it inspects. The packaging hook (verify-package.mjs) calls it on every
// package. From the command line:
//   node scripts/native-licenses.ts <packaged app or folder>
// Exit 0: nothing found. Exit 1: at least one finding. Exit 2: the path could not be read.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export interface NativeFinding {
  file: string;
  finding: string;
}

// Functions that exist only inside eSpeak NG. A library that defines them carries its code.
const ESPEAK_SYMBOLS = /^_?(espeak_Initialize|espeak_ng_Initialize|espeak_ng_SetVoiceByName|espeak_TextToPhonemes|TranslateClauseWithTerminator|LoadDictionary|LoadPhData)$/;
// Text that eSpeak NG prints. Used where there is no symbol table to read (Windows and Linux libraries).
const ESPEAK_TEXT = ['The espeak-ng library has not been initialized', 'Wrong version of espeak-ng-data'];
const FFMPEG_BAD = /--enable-(?:gpl|nonfree|version3)\b/g;

/** Offsets of the 64-bit Mach-O images in a file (one, or several in a universal binary). */
function machoSlices(buf: Buffer): number[] {
  if (buf.length < 32) return [];
  const magic = buf.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const count = buf.readUInt32BE(4);
    if (count > 16) return []; // a Java class file shares this magic number
    const wide = magic === 0xcafebabf;
    return Array.from({ length: count }, (_, i) => (wide ? Number(buf.readBigUInt64BE(8 + i * 32 + 8)) : buf.readUInt32BE(8 + i * 20 + 8)));
  }
  return buf.readUInt32LE(0) === 0xfeedfacf ? [0] : [];
}

/** Names of the symbols a Mach-O image defines in its own sections. */
function definedSymbols(buf: Buffer, off: number): string[] {
  const names: string[] = [];
  const commands = buf.readUInt32LE(off + 16);
  let p = off + 32;
  for (let i = 0; i < commands; i++) {
    const cmd = buf.readUInt32LE(p);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8) throw new Error('a load command has no size');
    if (cmd === 0x2) {
      const symoff = buf.readUInt32LE(p + 8);
      const count = buf.readUInt32LE(p + 12);
      const stroff = buf.readUInt32LE(p + 16);
      for (let s = 0; s < count; s++) {
        const entry = off + symoff + s * 16;
        const type = buf.readUInt8(entry + 4);
        if (type & 0xe0 || (type & 0x0e) !== 0x0e) continue; // debugging entries, and symbols defined elsewhere
        const start = off + stroff + buf.readUInt32LE(entry);
        let end = start;
        while (end < buf.length && buf.readUInt8(end)) end++;
        names.push(buf.toString('latin1', start, end));
      }
    }
    p += size;
  }
  return names;
}

/** What one file is and what is wrong with it; null when it is not a compiled binary. */
export function inspectBinary(buf: Buffer): { kind: 'Mach-O' | 'Windows' | 'ELF'; findings: string[] } | null {
  const slices = machoSlices(buf);
  const windows = buf.length > 2 && buf.readUInt8(0) === 0x4d && buf.readUInt8(1) === 0x5a;
  const elf = buf.length > 4 && buf.readUInt32BE(0) === 0x7f454c46;
  if (!slices.length && !windows && !elf) return null;
  const findings: string[] = [];
  const espeak = new Set<string>();
  for (const off of slices) for (const name of definedSymbols(buf, off)) if (ESPEAK_SYMBOLS.test(name)) espeak.add(name);
  const text = buf.toString('latin1');
  if (espeak.size) findings.push('contains eSpeak NG (GPL 3 or later): defines ' + [...espeak].slice(0, 4).join(', '));
  else if (ESPEAK_TEXT.some((t) => text.includes(t))) findings.push('contains eSpeak NG (GPL 3 or later): its messages are in the file');
  if (/libavcodec license:/.test(text)) {
    const configure = /--(?:en|dis)able-[a-z0-9-]+(?: --[a-z0-9-]+(?:=[\x21-\x7e]+)?){2,}/.exec(text)?.[0];
    const bad = configure?.match(FFMPEG_BAD);
    if (bad) findings.push('FFmpeg built with ' + [...new Set(bad)].join(' '));
    if (/libavcodec license: (?!LGPL version 2\.1 or later)/.test(text)) findings.push('FFmpeg reports a licence other than LGPL 2.1 or later');
  }
  return { kind: slices.length ? 'Mach-O' : windows ? 'Windows' : 'ELF', findings };
}

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) files(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Inspects one file, or every file under a folder. A binary that cannot be parsed counts as a finding. */
export function inspectTree(target: string): { binaries: number; findings: NativeFinding[] } {
  const root = resolve(target);
  const list = lstatSync(root).isDirectory() ? files(root).sort() : [root];
  let binaries = 0;
  const findings: NativeFinding[] = [];
  for (const path of list) {
    const file = relative(root, path) || path;
    try {
      const result = inspectBinary(readFileSync(path));
      if (!result) continue;
      binaries++;
      for (const finding of result.findings) findings.push({ file, finding });
    } catch (error) {
      binaries++;
      findings.push({ file, finding: 'could not be inspected: ' + (error instanceof Error ? error.message : String(error)) });
    }
  }
  return { binaries, findings };
}

if (import.meta.main) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/native-licenses.ts <packaged app or folder>');
    process.exit(2);
  }
  let result: ReturnType<typeof inspectTree>;
  try {
    result = inspectTree(target);
  } catch (error) {
    console.error('Could not read ' + target + ': ' + (error instanceof Error ? error.message : String(error)));
    process.exit(2);
  }
  for (const f of result.findings) console.log('✗ ' + f.file + '\n    ' + f.finding);
  const n = result.findings.length;
  console.log((n ? n + ' finding' + (n === 1 ? '' : 's') : 'No GPL speech code or GPL/non-free FFmpeg found') + ' in ' + result.binaries + ' compiled files under ' + target + '.');
  process.exit(n ? 1 : 0);
}
