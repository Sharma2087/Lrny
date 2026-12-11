// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Whether this app is sending sound to an output device right now (macOS 14.2+ CoreAudio process objects), so a check
// can prove a silent recording kept the speakers silent. Reading these needs no permission.
import { app } from 'electron';
import { nativeRequire } from '../../core/util/native.ts';

/** AudioObjectGetPropertyDataSize / AudioObjectGetPropertyData, with no qualifier. */
interface CoreAudio {
  size(object: number, address: Address, qualifierSize: 0, qualifier: null, out: number[]): number;
  read(object: number, address: Address, qualifierSize: 0, qualifier: null, size: number[], data: Buffer): number;
}

interface Address {
  sel: number;
  scope: number;
  el: number;
}

const SYSTEM_OBJECT = 1;
const code = (s: string) => [...s].reduce((n, c) => (n << 8) | c.charCodeAt(0), 0) >>> 0;
const at = (selector: string): Address => ({ sel: code(selector), scope: code('glob'), el: 0 });

let loaded: CoreAudio | null = null;

function coreAudio(): CoreAudio {
  if (loaded) return loaded;
  const koffi = nativeRequire('koffi') as typeof import('koffi');
  const address = koffi.struct({ sel: 'uint32_t', scope: 'uint32_t', el: 'uint32_t' });
  const ca = koffi.load('/System/Library/Frameworks/CoreAudio.framework/CoreAudio');
  loaded = {
    size: ca.func('AudioObjectGetPropertyDataSize', 'int32_t', ['uint32_t', koffi.pointer(address), 'uint32_t', 'void *', koffi.out(koffi.pointer('uint32_t'))]),
    read: ca.func('AudioObjectGetPropertyData', 'int32_t', ['uint32_t', koffi.pointer(address), 'uint32_t', 'void *', koffi.inout(koffi.pointer('uint32_t')), 'void *']),
  };
  return loaded;
}

function u32(object: number, selector: string): number | null {
  const data = Buffer.alloc(4);
  return coreAudio().read(object, at(selector), 0, null, [4], data) === 0 ? data.readUInt32LE(0) : null;
}

/** This app's processes that are sending sound to an output device ("audio.mojom.AudioService", …); null where it can't be told. */
export function soundingProcesses(): string[] | null {
  if (process.platform !== 'darwin') return null;
  const ca = coreAudio();
  const size = [0];
  if (ca.size(SYSTEM_OBJECT, at('prs#'), 0, null, size) !== 0 || !size[0]) return null;
  const list = Buffer.alloc(size[0]);
  if (ca.read(SYSTEM_OBJECT, at('prs#'), 0, null, [size[0]], list) !== 0) return null;
  const ours = new Map(app.getAppMetrics().map((m) => [m.pid, m.serviceName ?? m.name ?? m.type] as const));
  const out: string[] = [];
  for (let i = 0; i < list.length / 4; i++) {
    const object = list.readUInt32LE(i * 4);
    const name = ours.get(u32(object, 'ppid') ?? -1);
    if (name && u32(object, 'piro') === 1) out.push(name);
  }
  return out;
}

export function appIsPlayingSound(): boolean | null {
  const p = soundingProcesses();
  return p === null ? null : p.length > 0;
}
