// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// CoreAudio process taps (macOS 14.2+): one app's sound on its own, optionally kept off the speakers, published as an
// aggregate input device that getUserMedia can open. No compiler is needed: CoreAudio's C API goes through koffi, and
// CATapDescription through the Objective-C runtime (objc_msgSend declared once per call signature, as arm64 requires).
//
// The tap and aggregate are public (visible to every process): Chromium opens audio devices in its audio-service
// utility process, which sees neither a private aggregate nor a private tap's stream, and it drops private aggregates
// from its device list even with --disable-features=AudioServiceOutOfProcess. In the renderer the device is listed as
// "<deviceName> (Aggregate)"; getUserMedia on it needs Microphone access, and its samples are silent until the app has
// System Audio Recording access (see systemAudioAccess()). Public taps and aggregates outlive a crash of this process,
// so run `sweepLeftoverTaps()` at startup; taps mute only while being read (CATapMutedWhenTapped), so a leftover never
// silences the user's app.
import { randomUUID } from 'node:crypto';
import { release } from 'node:os';
import { nativeRequire } from '../../core/util/native.ts';

export interface AudioProcess {
  /** CoreAudio process object (what CATapDescription takes). */
  objectId: number;
  pid: number;
  bundleId: string | null;
}

/** 'speakers': the app is silent on the output device while the tap is being read (and audible again after). */
export type TapMute = 'none' | 'speakers';

export interface AppTapOptions {
  /** PIDs of the chosen window's app; helper processes it is responsible for are added. */
  pids: number[];
  mute?: TapMute;
  /** Shown in device lists; the renderer finds the device by this label. */
  label?: string;
  /**
   * Private tap and aggregate, visible only to this process. Chromium cannot use them (its audio service is another
   * process, and it filters private aggregates out), so this is for native readers only.
   */
  privateDevice?: boolean;
  /** Also make the default output device the aggregate's main (clock) sub-device. Off: the tap alone drives it. */
  clockFromOutput?: boolean;
  native?: TapNative;
}

export interface AppTap {
  /** kAudioDevicePropertyDeviceUID of the aggregate. */
  deviceUid: string;
  /** Its name: match `MediaDeviceInfo.label` against this in the renderer, as deviceIds are hashed per origin. */
  deviceName: string;
  tapUid: string;
  processes: AudioProcess[];
  format: TapFormat | null;
  /** Destroys the aggregate, then the tap. Safe to call more than once. */
  close(): void;
}

export interface TapFormat {
  sampleRate: number;
  channels: number;
  bitsPerChannel: number;
  float: boolean;
}

export class AudioTapError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(status === null ? message : `${message} (OSStatus ${osStatusText(status)})`);
    this.name = 'AudioTapError';
    this.status = status;
  }
}

/** CATapMuteBehavior values. */
export const TAP_UNMUTED = 0;
export const TAP_MUTED = 1;
export const TAP_MUTED_WHEN_TAPPED = 2;

export const DEVICE_UID_PREFIX = 'com.visuallearner.apptap.';
export const TAP_NAME_PREFIX = 'VisualLearner tap ';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export const fourCC = (s: string): number => [...s].reduce((n, c) => (n << 8) | c.charCodeAt(0), 0) >>> 0;

/** 'who?' for printable four-char codes, else the number. */
export function osStatusText(status: number): string {
  const u = status >>> 0;
  const chars = [u >>> 24, (u >>> 16) & 255, (u >>> 8) & 255, u & 255];
  return chars.every((c) => c >= 32 && c < 127) ? `'${String.fromCharCode(...chars)}' ${status}` : String(status);
}

/** Process taps need macOS 14.2 (Darwin 23.2). */
export function tapsSupportedOn(platform: NodeJS.Platform, darwinRelease: string): boolean {
  if (platform !== 'darwin') return false;
  const [major = 0, minor = 0] = darwinRelease.split('.').map(Number);
  return major > 23 || (major === 23 && minor >= 2);
}

export function tapsSupported(): boolean {
  return tapsSupportedOn(process.platform, release());
}

export function muteBehavior(mute: TapMute): number {
  return mute === 'speakers' ? TAP_MUTED_WHEN_TAPPED : TAP_UNMUTED;
}

export interface ProcessCandidate extends AudioProcess {
  /** The app macOS holds responsible for it (e.g. Safari for its com.apple.WebKit.GPU); null when unknown. */
  responsiblePid: number | null;
}

export interface AppIdentity {
  pid: number;
  bundleId: string | null;
  /** Who macOS holds responsible for the app itself: the app, or e.g. Terminal when started from a shell. */
  responsiblePid: number | null;
}

/**
 * The audio processes of an app: the app itself, processes it is responsible for (Chromium/Electron helpers, WebKit
 * GPU processes) and processes whose bundle id is the app's or starts with it plus a dot (com.microsoft.teams2.helper)
 * — the latter only when they share the app's responsible process (or it is unknown), so Chrome never picks up
 * Chrome Canary (com.google.Chrome.canary).
 */
export function pickAppProcesses(all: ProcessCandidate[], app: AppIdentity): AudioProcess[] {
  const ownBundle = (id: string | null) => !!app.bundleId && !!id && (id === app.bundleId || id.startsWith(`${app.bundleId}.`));
  return all
    .filter((p) => {
      if (p.pid === app.pid || p.responsiblePid === app.pid) return true;
      return ownBundle(p.bundleId) && (p.responsiblePid === null || p.responsiblePid === app.responsiblePid);
    })
    .map(({ objectId, pid, bundleId }) => ({ objectId, pid, bundleId }));
}

export interface AggregateSpec {
  uid: string;
  name: string;
  tapUid: string;
  privateDevice: boolean;
  /** Main (clock) sub-device UID, or null for a tap-only aggregate. */
  mainUid: string | null;
}

/** The CFDictionary for AudioHardwareCreateAggregateDevice (kAudioAggregateDevice…Key / kAudioSubTap…Key strings). */
export function aggregateDescription(spec: AggregateSpec): NSValue {
  const d: { [key: string]: NSValue } = {
    uid: spec.uid,
    name: spec.name,
    private: spec.privateDevice,
    stacked: false,
    tapautostart: true,
    taps: [{ uid: spec.tapUid, drift: true }],
  };
  if (spec.mainUid) {
    d['master'] = spec.mainUid;
    d['subdevices'] = [{ uid: spec.mainUid }];
  }
  return d;
}

/**
 * The process that made a tap or device, from its name (`VisualLearner tap <pid> <id>`, `…apptap.<pid>.<uuid>`); null
 * for names made before owners were recorded.
 */
export function ownerPid(name: string, prefix: string): number | null {
  const m = /^(\d+)[ .]/.exec(name.slice(prefix.length));
  return m ? Number(m[1]) : null;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Devices and taps a crashed run left behind: ours, minus the ones this run still has open and the ones another copy
 * of the app that is still running owns (the dev build beside the installed one, say).
 */
export function leftovers(
  devices: DeviceInfo[],
  taps: TapInfo[],
  keep: { deviceUids: Set<string>; tapNames: Set<string> } = { deviceUids: new Set(), tapNames: new Set() },
  alive: (pid: number) => boolean = processAlive,
): { devices: DeviceInfo[]; taps: TapInfo[] } {
  const ours = (name: string | null, prefix: string, kept: Set<string>): name is string => {
    if (!name?.startsWith(prefix) || kept.has(name)) return false;
    const owner = ownerPid(name, prefix);
    return owner === null || owner === process.pid || !alive(owner);
  };
  return {
    devices: devices.filter((d) => ours(d.uid, DEVICE_UID_PREFIX, keep.deviceUids)),
    taps: taps.filter((t) => ours(t.name, TAP_NAME_PREFIX, keep.tapNames)),
  };
}

// ---------------------------------------------------------------------------
// Native seam
// ---------------------------------------------------------------------------

/** Plain values that become Foundation objects (NSString, NSNumber, NSArray, NSDictionary). Integers become UInt32. */
export type NSValue = string | number | boolean | NSValue[] | { [key: string]: NSValue };

export interface DeviceInfo {
  id: number;
  uid: string | null;
  name: string | null;
}

export interface TapInfo {
  id: number;
  name: string | null;
}

export interface TapSpec {
  processes: number[];
  mute: number;
  privateTap: boolean;
  name: string;
}

export interface TapNative {
  /** kAudioHardwarePropertyProcessObjectList. */
  processObjects(): number[];
  processPid(objectId: number): number | null;
  processBundleId(objectId: number): string | null;
  /** kAudioHardwarePropertyTranslatePIDToProcessObject; null when the PID has no audio object. */
  processObjectOf(pid: number): number | null;
  responsiblePid(pid: number): number | null;
  /** Throws AudioTapError. */
  createTap(spec: TapSpec): { tapId: number; uid: string };
  tapFormat(tapId: number): TapFormat | null;
  destroyTap(tapId: number): number;
  /** Throws AudioTapError. */
  createAggregate(description: NSValue): number;
  destroyAggregate(deviceId: number): number;
  inputChannels(deviceId: number): number;
  defaultOutputUid(): string | null;
  /** kAudioHardwarePropertyDevices. */
  deviceIds(): number[];
  devices(): DeviceInfo[];
  taps(): TapInfo[];
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/** Audio processes of the app that owns `pid` (a window's process, e.g. from get-windows). */
export function audioProcessesOf(pid: number, native: TapNative = macTapNative()): AudioProcess[] {
  const own = native.processObjectOf(pid);
  const app: AppIdentity = { pid, bundleId: own === null ? null : native.processBundleId(own), responsiblePid: native.responsiblePid(pid) };
  const all: ProcessCandidate[] = [];
  for (const objectId of native.processObjects()) {
    const p = native.processPid(objectId);
    if (p === null || p <= 0) continue;
    all.push({ objectId, pid: p, bundleId: native.processBundleId(objectId), responsiblePid: native.responsiblePid(p) });
  }
  return pickAppProcesses(all, app);
}

const open = new Set<AppTap>();
/** Tap names of the open taps, so a sweep leaves them alone. */
const openTapNames = new Map<AppTap, string>();
let exitHook = false;

/** A tap on the given apps' processes inside a new aggregate input device. */
export async function createAppTap(options: AppTapOptions): Promise<AppTap> {
  if (!options.native && !tapsSupported()) throw new AudioTapError('Recording one app’s sound needs macOS 14.2 or later.');
  const native = options.native ?? macTapNative();
  const seen = new Map<number, AudioProcess>();
  for (const pid of options.pids) for (const p of audioProcessesOf(pid, native)) seen.set(p.objectId, p);
  const processes = [...seen.values()];
  if (!processes.length) throw new AudioTapError('That app has not used sound yet. Start its audio, then try again.');

  const id = randomUUID();
  const short = id.slice(0, 8);
  // The owner PID in both names lets a sweep by another copy of the app leave this one's alone.
  const tapName = `${TAP_NAME_PREFIX}${process.pid} ${short}`;
  const deviceUid = `${DEVICE_UID_PREFIX}${process.pid}.${id}`;
  const privateDevice = options.privateDevice ?? false;
  const deviceName = `Lrny ${options.label ?? 'app audio'} ${short}`;
  const tap = native.createTap({
    processes: processes.map((p) => p.objectId),
    mute: muteBehavior(options.mute ?? 'none'),
    privateTap: privateDevice,
    name: tapName,
  });
  let deviceId: number;
  try {
    const mainUid = options.clockFromOutput ? native.defaultOutputUid() : null;
    deviceId = native.createAggregate(aggregateDescription({ uid: deviceUid, name: deviceName, tapUid: tap.uid, privateDevice, mainUid }));
  } catch (err) {
    native.destroyTap(tap.tapId);
    throw err;
  }
  let closed = false;
  const result: AppTap = {
    deviceUid,
    deviceName,
    tapUid: tap.uid,
    processes,
    format: native.tapFormat(tap.tapId),
    close() {
      if (closed) return;
      closed = true;
      open.delete(result);
      openTapNames.delete(result);
      native.destroyAggregate(deviceId);
      native.destroyTap(tap.tapId);
    },
  };
  open.add(result);
  openTapNames.set(result, tapName);
  if (!exitHook) {
    exitHook = true;
    process.once('exit', closeAllTaps);
  }
  // The HAL lists the new device a moment later (kAudioHardwarePropertyDevices); wait so enumerateDevices finds it.
  const ready = () => native.deviceIds().includes(deviceId) && native.inputChannels(deviceId) > 0;
  for (let i = 0; i < 40 && !ready(); i++) await new Promise((r) => setTimeout(r, 50));
  if (!ready()) {
    result.close();
    throw new AudioTapError('The app-audio device came up without an input.');
  }
  return result;
}

export function closeAllTaps(): void {
  for (const t of [...open]) {
    try {
      t.close();
    } catch {
      // keep closing the rest
    }
  }
}

/**
 * Destroys aggregates and taps left by a run that crashed (public ones outlive the process). Run it before creating
 * any: this process's own device list lags behind destroys. Returns how many were destroyed.
 */
export function sweepLeftoverTaps(native: TapNative = macTapNative()): number {
  const found = leftovers(native.devices(), native.taps(), { deviceUids: new Set([...open].map((t) => t.deviceUid)), tapNames: new Set(openTapNames.values()) });
  let destroyed = 0;
  for (const d of found.devices) if (native.destroyAggregate(d.id) === 0) destroyed++;
  for (const t of found.taps) if (native.destroyTap(t.id) === 0) destroyed++;
  return destroyed;
}

/**
 * The "System Audio Recording" permission of this app (or of whoever macOS holds responsible for it, e.g. the terminal
 * that started it). Without it a tap delivers silence, with no error. Reads only — never prompts — through the TCC
 * framework's TCCAccessPreflight (not public API; null when it is missing). macOS asks the first time an aggregate with
 * a tap starts recording, if the responsible app's Info.plist has NSAudioCaptureUsageDescription.
 */
export function systemAudioAccess(): 'granted' | 'denied' | 'not-determined' | null {
  if (process.platform !== 'darwin') return null;
  try {
    const koffi = nativeRequire('koffi') as typeof import('koffi');
    const tcc = koffi.load('/System/Library/PrivateFrameworks/TCC.framework/TCC');
    const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    const create: Fn = cf.func('CFStringCreateWithCString', 'void *', ['void *', 'str', 'uint32_t']);
    const cfRelease: Fn = cf.func('CFRelease', 'void', ['void *']);
    const preflight: Fn = tcc.func('TCCAccessPreflight', 'int64_t', ['void *', 'void *']);
    const service = create(null, 'kTCCServiceAudioCapture', UTF8);
    try {
      const r = Number(preflight(service, null));
      return r === 0 ? 'granted' : r === 1 ? 'denied' : 'not-determined';
    } finally {
      cfRelease(service);
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// macOS implementation (koffi)
// ---------------------------------------------------------------------------

interface Address {
  sel: number;
  scope: number;
  el: number;
}

type Fn = (...args: any[]) => any;

const SYSTEM_OBJECT = 1;
const UTF8 = 0x08000100;
const at = (selector: string, scope = 'glob'): Address => ({ sel: fourCC(selector), scope: fourCC(scope), el: 0 });

let mac: TapNative | null = null;

export function macTapNative(): TapNative {
  if (mac) return mac;
  if (process.platform !== 'darwin') throw new AudioTapError('App audio taps are macOS only.');
  const koffi = nativeRequire('koffi') as typeof import('koffi');
  const address = koffi.struct({ sel: 'uint32_t', scope: 'uint32_t', el: 'uint32_t' });
  const ca = koffi.load('/System/Library/Frameworks/CoreAudio.framework/CoreAudio');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  koffi.load('/System/Library/Frameworks/Foundation.framework/Foundation');
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const system = koffi.load('/usr/lib/libSystem.B.dylib');

  const getSize: Fn = ca.func('AudioObjectGetPropertyDataSize', 'int32_t', ['uint32_t', koffi.pointer(address), 'uint32_t', 'void *', koffi.out(koffi.pointer('uint32_t'))]);
  const getData: Fn = ca.func('AudioObjectGetPropertyData', 'int32_t', ['uint32_t', koffi.pointer(address), 'uint32_t', 'void *', koffi.inout(koffi.pointer('uint32_t')), 'void *']);
  const createProcessTap: Fn = ca.func('AudioHardwareCreateProcessTap', 'int32_t', ['void *', koffi.out(koffi.pointer('uint32_t'))]);
  const destroyProcessTap: Fn = ca.func('AudioHardwareDestroyProcessTap', 'int32_t', ['uint32_t']);
  const createAggregateDevice: Fn = ca.func('AudioHardwareCreateAggregateDevice', 'int32_t', ['void *', koffi.out(koffi.pointer('uint32_t'))]);
  const destroyAggregateDevice: Fn = ca.func('AudioHardwareDestroyAggregateDevice', 'int32_t', ['uint32_t']);
  const cfStringGetCString: Fn = cf.func('CFStringGetCString', 'bool', ['void *', 'void *', 'int64_t', 'uint32_t']);
  const cfRelease: Fn = cf.func('CFRelease', 'void', ['void *']);
  let responsible: Fn | null = null;
  try {
    // Not in the public headers, but exported by libSystem since macOS 10.14; maps helpers to their app.
    responsible = system.func('responsibility_get_pid_responsible_for_pid', 'int32_t', ['int32_t']);
  } catch {
    responsible = null;
  }

  const getClass: Fn = objc.func('objc_getClass', 'void *', ['str']);
  const selector: Fn = objc.func('sel_registerName', 'void *', ['str']);
  const poolPush: Fn = objc.func('objc_autoreleasePoolPush', 'void *', []);
  const poolPop: Fn = objc.func('objc_autoreleasePoolPop', 'void', ['void *']);
  const msg = (result: string, args: string[]): Fn => objc.func('objc_msgSend', result, ['void *', 'void *', ...args]);
  const send = {
    id: msg('void *', []),
    idWithId: msg('void *', ['void *']),
    cString: msg('str', []),
    withCString: msg('void *', ['str']),
    withU32: msg('void *', ['uint32_t']),
    withBool: msg('void *', ['bool']),
    setBool: msg('void', ['bool']),
    setI64: msg('void', ['int64_t']),
    objectsCount: msg('void *', ['void *', 'uint64_t']),
    objectsKeysCount: msg('void *', ['void *', 'void *', 'uint64_t']),
  };
  const sels = new Map<string, unknown>();
  const sel = (name: string) => {
    let s = sels.get(name);
    if (!s) sels.set(name, (s = selector(name)));
    return s;
  };
  const cls = (name: string) => {
    const c = getClass(name);
    if (!c) throw new AudioTapError(`${name} is not available on this Mac.`);
    return c;
  };

  /** Autoreleased Foundation object for a plain value; call inside a pool. */
  const ns = (v: NSValue): unknown => {
    if (typeof v === 'string') return send.withCString(cls('NSString'), sel('stringWithUTF8String:'), v);
    if (typeof v === 'boolean') return send.withBool(cls('NSNumber'), sel('numberWithBool:'), v);
    if (typeof v === 'number') return send.withU32(cls('NSNumber'), sel('numberWithUnsignedInt:'), v);
    if (Array.isArray(v)) {
      const items = v.map((x) => ns(x) as bigint);
      return send.objectsCount(cls('NSArray'), sel('arrayWithObjects:count:'), items.length ? new BigUint64Array(items) : null, BigInt(items.length));
    }
    const keys = Object.keys(v);
    const values = keys.map((k) => ns(v[k] as NSValue) as bigint);
    return send.objectsKeysCount(cls('NSDictionary'), sel('dictionaryWithObjects:forKeys:count:'), new BigUint64Array(values), new BigUint64Array(keys.map((k) => ns(k) as bigint)), BigInt(keys.length));
  };
  const pooled = <T>(fn: () => T): T => {
    const pool = poolPush();
    try {
      return fn();
    } finally {
      poolPop(pool);
    }
  };

  const read = (object: number, address: Address, bytes: number, qualifier: Buffer | null = null): Buffer | null => {
    const data = Buffer.alloc(bytes);
    const size = [bytes];
    return getData(object, address, qualifier ? qualifier.length : 0, qualifier, size, data) === 0 ? data.subarray(0, size[0]) : null;
  };
  const u32 = (object: number, selectorName: string): number | null => read(object, at(selectorName), 4)?.readUInt32LE(0) ?? null;
  const list = (object: number, address: Address): number[] => {
    const size = [0];
    if (getSize(object, address, 0, null, size) !== 0 || !size[0]) return [];
    const data = read(object, address, size[0] ?? 0);
    if (!data) return [];
    const out: number[] = [];
    for (let i = 0; i + 4 <= data.length; i += 4) out.push(data.readUInt32LE(i));
    return out;
  };
  const cfToString = (ref: unknown): string | null => {
    const buf = Buffer.alloc(1024);
    return cfStringGetCString(ref, buf, buf.length, UTF8) ? buf.toString('utf8', 0, buf.indexOf(0)) : null;
  };
  /** A CFStringRef property (returned +1, so released here). */
  const str = (object: number, selectorName: string): string | null => {
    const data = read(object, at(selectorName), 8);
    const ref = data?.readBigUInt64LE(0);
    if (!ref) return null;
    try {
      return cfToString(ref);
    } finally {
      cfRelease(ref);
    }
  };

  mac = {
    processObjects: () => list(SYSTEM_OBJECT, at('prs#')),
    processPid: (objectId) => {
      const v = read(objectId, at('ppid'), 4);
      return v ? v.readInt32LE(0) : null;
    },
    processBundleId: (objectId) => str(objectId, 'pbid') || null,
    processObjectOf(pid) {
      const q = Buffer.alloc(4);
      q.writeInt32LE(pid);
      const id = read(SYSTEM_OBJECT, at('id2p'), 4, q)?.readUInt32LE(0) ?? 0;
      return id || null;
    },
    responsiblePid(pid) {
      const r = responsible ? (responsible(pid) as number) : -1;
      return r > 0 ? r : null;
    },
    createTap: (spec) =>
      pooled(() => {
        const desc = send.idWithId(send.id(cls('CATapDescription'), sel('alloc')), sel('initStereoMixdownOfProcesses:'), ns(spec.processes));
        if (!desc) throw new AudioTapError('CATapDescription could not be created.');
        try {
          send.setI64(desc, sel('setMuteBehavior:'), BigInt(spec.mute));
          send.setBool(desc, sel('setPrivate:'), spec.privateTap);
          send.idWithId(desc, sel('setName:'), ns(spec.name));
          const uid = send.cString(send.id(send.id(desc, sel('UUID')), sel('UUIDString')), sel('UTF8String')) as string;
          const out = [0];
          const status = createProcessTap(desc, out) as number;
          const tapId = out[0] ?? 0;
          if (status !== 0 || !tapId) throw new AudioTapError('Could not tap the app’s sound.', status);
          return { tapId, uid };
        } finally {
          send.id(desc, sel('release'));
        }
      }),
    tapFormat(tapId) {
      const d = read(tapId, at('tfmt'), 40);
      if (!d || d.length < 40) return null;
      return { sampleRate: d.readDoubleLE(0), channels: d.readUInt32LE(28), bitsPerChannel: d.readUInt32LE(32), float: (d.readUInt32LE(12) & 1) === 1 };
    },
    destroyTap: (tapId) => destroyProcessTap(tapId) as number,
    createAggregate: (description) =>
      pooled(() => {
        const out = [0];
        const status = createAggregateDevice(ns(description), out) as number;
        const deviceId = out[0] ?? 0;
        if (status !== 0 || !deviceId) throw new AudioTapError('Could not create the app-audio device.', status);
        return deviceId;
      }),
    destroyAggregate: (deviceId) => destroyAggregateDevice(deviceId) as number,
    inputChannels(deviceId) {
      const address = at('slay', 'inpt');
      const size = [0];
      if (getSize(deviceId, address, 0, null, size) !== 0 || !size[0]) return 0;
      const d = read(deviceId, address, size[0] ?? 0);
      if (!d) return 0;
      // AudioBufferList: UInt32 count, then 16-byte AudioBuffers (channels, byte size, data pointer) from offset 8.
      let channels = 0;
      for (let i = 0, n = d.readUInt32LE(0); i < n && 8 + i * 16 + 4 <= d.length; i++) channels += d.readUInt32LE(8 + i * 16);
      return channels;
    },
    defaultOutputUid() {
      const device = u32(SYSTEM_OBJECT, 'dOut');
      return device ? str(device, 'uid ') : null;
    },
    deviceIds: () => list(SYSTEM_OBJECT, at('dev#')),
    devices: () => list(SYSTEM_OBJECT, at('dev#')).map((id) => ({ id, uid: str(id, 'uid '), name: str(id, 'lnam') })),
    taps: () => list(SYSTEM_OBJECT, at('tps#')).map((id) => ({ id, name: str(id, 'lnam') })),
  };
  return mac;
}
