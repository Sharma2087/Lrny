// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// App-audio taps (src/main/capture/audio-tap-mac.ts): pure helpers and the create/close flow against a fake native
// layer. Nothing here touches CoreAudio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appAudioPlan, openAppAudio, validateAudioScope } from '../src/main/app-audio.ts';
import {
  aggregateDescription,
  AudioTapError,
  audioProcessesOf,
  createAppTap,
  DEVICE_UID_PREFIX,
  fourCC,
  leftovers,
  muteBehavior,
  osStatusText,
  ownerPid,
  pickAppProcesses,
  sweepLeftoverTaps,
  TAP_MUTED_WHEN_TAPPED,
  TAP_NAME_PREFIX,
  TAP_UNMUTED,
  tapsSupportedOn,
  type DeviceInfo,
  type NSValue,
  type ProcessCandidate,
  type TapInfo,
  type TapNative,
  type TapSpec,
} from '../src/main/capture/audio-tap-mac.ts';

test('four-char codes and OSStatus text', () => {
  assert.equal(fourCC('glob'), 0x676c6f62);
  assert.equal(fourCC('id2p'), 0x69643270);
  assert.equal(osStatusText(2003332927), "'who?' 2003332927");
  assert.equal(osStatusText(-50), '-50');
});

test('taps need macOS 14.2 (Darwin 23.2) or later', () => {
  assert.equal(tapsSupportedOn('darwin', '23.1.0'), false);
  assert.equal(tapsSupportedOn('darwin', '23.2.0'), true);
  assert.equal(tapsSupportedOn('darwin', '24.6.0'), true);
  assert.equal(tapsSupportedOn('darwin', '22.6.0'), false);
  assert.equal(tapsSupportedOn('win32', '10.0.22631'), false);
});

test('mute maps to CATapMutedWhenTapped, so a leftover tap never silences the app', () => {
  assert.equal(muteBehavior('speakers'), TAP_MUTED_WHEN_TAPPED);
  assert.equal(muteBehavior('none'), TAP_UNMUTED);
});

const proc = (objectId: number, pid: number, bundleId: string | null, responsiblePid: number | null): ProcessCandidate => ({ objectId, pid, bundleId, responsiblePid });

test('an app’s audio processes: itself, what it is responsible for, and same-family bundle ids', () => {
  const all = [
    proc(1, 100, 'com.google.Chrome', 100),
    proc(2, 101, 'com.google.Chrome.helper', 100),
    proc(3, 200, 'com.google.Chrome.canary', 200),
    proc(4, 201, 'com.google.Chrome.canary.helper', 200),
    proc(5, 300, 'com.apple.WebKit.GPU', 400),
    proc(6, 500, 'com.apple.Music', 500),
  ];
  assert.deepEqual(pickAppProcesses(all, { pid: 100, bundleId: 'com.google.Chrome', responsiblePid: 100 }).map((p) => p.objectId), [1, 2]);
  assert.deepEqual(pickAppProcesses(all, { pid: 400, bundleId: 'com.apple.Safari', responsiblePid: 400 }).map((p) => p.objectId), [5]);
  // Started from a terminal: helpers share the terminal as responsible process, so the bundle id decides.
  const fromShell = [proc(1, 100, 'com.github.Electron', 9), proc(2, 101, 'com.github.Electron.helper', 9), proc(3, 102, 'com.other.app', 9)];
  assert.deepEqual(pickAppProcesses(fromShell, { pid: 100, bundleId: 'com.github.Electron', responsiblePid: 9 }).map((p) => p.objectId), [1, 2]);
  // Responsibility unknown: bundle id only.
  assert.deepEqual(pickAppProcesses([proc(7, 700, 'us.zoom.xos.helper', null)], { pid: 1, bundleId: 'us.zoom.xos', responsiblePid: null }).map((p) => p.objectId), [7]);
});

test('aggregate description uses CoreAudio’s dictionary keys', () => {
  assert.deepEqual(aggregateDescription({ uid: 'u', name: 'n', tapUid: 'T', privateDevice: false, mainUid: null }), {
    uid: 'u',
    name: 'n',
    private: false,
    stacked: false,
    tapautostart: true,
    taps: [{ uid: 'T', drift: true }],
  });
  const clocked = aggregateDescription({ uid: 'u', name: 'n', tapUid: 'T', privateDevice: true, mainUid: 'BuiltInSpeakerDevice' }) as Record<string, NSValue>;
  assert.equal(clocked['master'], 'BuiltInSpeakerDevice');
  assert.deepEqual(clocked['subdevices'], [{ uid: 'BuiltInSpeakerDevice' }]);
  assert.equal(clocked['private'], true);
});

test('leftovers are found by our UID prefix and tap name prefix only', () => {
  const devices: DeviceInfo[] = [
    { id: 1, uid: 'BuiltInSpeakerDevice', name: 'MacBook Pro Speakers' },
    { id: 2, uid: `${DEVICE_UID_PREFIX}x`, name: 'Lrny app audio x' },
    { id: 3, uid: null, name: null },
  ];
  const taps: TapInfo[] = [{ id: 9, name: `${TAP_NAME_PREFIX}abc` }, { id: 10, name: 'Someone else' }];
  assert.deepEqual(leftovers(devices, taps), { devices: [devices[1]], taps: [taps[0]] });
});

test('leftovers spare what another running copy of the app owns, and sweep what a dead one left', () => {
  const devices: DeviceInfo[] = [
    { id: 1, uid: `${DEVICE_UID_PREFIX}111.aaaa-bbbb`, name: 'live copy' },
    { id: 2, uid: `${DEVICE_UID_PREFIX}222.cccc-dddd`, name: 'crashed copy' },
    { id: 3, uid: `${DEVICE_UID_PREFIX}${process.pid}.eeee`, name: 'this run, not open any more' },
  ];
  const taps: TapInfo[] = [{ id: 9, name: `${TAP_NAME_PREFIX}111 abcd1234` }, { id: 10, name: `${TAP_NAME_PREFIX}222 abcd1234` }, { id: 11, name: `${TAP_NAME_PREFIX}1234abcd` }];
  const alive = (pid: number) => pid === 111 || pid === process.pid;
  const found = leftovers(devices, taps, undefined, alive);
  assert.deepEqual(found.devices.map((d) => d.id), [2, 3]);
  assert.deepEqual(found.taps.map((t) => t.id), [10, 11]); // 11 is from before owners were recorded
  assert.equal(ownerPid(`${TAP_NAME_PREFIX}1234abcd`, TAP_NAME_PREFIX), null);
  assert.equal(ownerPid(`${DEVICE_UID_PREFIX}12345678-1234-4abc-8def-123456789abc`, DEVICE_UID_PREFIX), null);
});

class FakeNative implements TapNative {
  devicesList: DeviceInfo[] = [{ id: 81, uid: 'BuiltInSpeakerDevice', name: 'MacBook Pro Speakers' }];
  tapList: TapInfo[] = [];
  created: { tap?: TapSpec; aggregate?: NSValue } = {};
  destroyed: string[] = [];
  failAggregate = false;
  next = 200;
  processes = new Map<number, { pid: number; bundleId: string | null }>([
    [10, { pid: 100, bundleId: 'com.microsoft.teams2' }],
    [11, { pid: 101, bundleId: 'com.microsoft.teams2.helper' }],
    [12, { pid: 900, bundleId: 'com.spotify.client' }],
  ]);
  processObjects() {
    return [...this.processes.keys()];
  }
  processPid(o: number) {
    return this.processes.get(o)?.pid ?? null;
  }
  processBundleId(o: number) {
    return this.processes.get(o)?.bundleId ?? null;
  }
  processObjectOf(pid: number) {
    for (const [o, p] of this.processes) if (p.pid === pid) return o;
    return null;
  }
  responsiblePid(pid: number) {
    return pid === 101 ? 100 : pid;
  }
  createTap(spec: TapSpec) {
    this.created.tap = spec;
    const tapId = this.next++;
    this.tapList.push({ id: tapId, name: spec.name });
    return { tapId, uid: 'TAP-UUID' };
  }
  tapFormat() {
    return { sampleRate: 48000, channels: 2, bitsPerChannel: 32, float: true };
  }
  destroyTap(id: number) {
    this.destroyed.push(`tap ${id}`);
    this.tapList = this.tapList.filter((t) => t.id !== id);
    return 0;
  }
  createAggregate(description: NSValue) {
    if (this.failAggregate) throw new AudioTapError('Could not create the app-audio device.', -50);
    this.created.aggregate = description;
    const d = description as Record<string, string>;
    const id = this.next++;
    this.devicesList.push({ id, uid: d['uid'] ?? null, name: d['name'] ?? null });
    return id;
  }
  destroyAggregate(id: number) {
    this.destroyed.push(`device ${id}`);
    this.devicesList = this.devicesList.filter((d) => d.id !== id);
    return 0;
  }
  inputChannels(id: number) {
    return this.devicesList.some((d) => d.id === id) ? 2 : 0;
  }
  defaultOutputUid() {
    return 'BuiltInSpeakerDevice';
  }
  deviceIds() {
    return this.devicesList.map((d) => d.id);
  }
  devices() {
    return this.devicesList;
  }
  taps() {
    return this.tapList;
  }
}

test('audioProcessesOf picks the window app and its helpers, not other apps', () => {
  const native = new FakeNative();
  assert.deepEqual(audioProcessesOf(100, native).map((p) => p.pid), [100, 101]);
});

test('createAppTap makes a muted public tap-only aggregate and close() destroys device then tap once', async () => {
  const native = new FakeNative();
  const tap = await createAppTap({ pids: [100], mute: 'speakers', label: 'Teams', native });
  assert.match(tap.deviceName, /^Lrny Teams [0-9a-f]{8}$/);
  assert.ok(tap.deviceUid.startsWith(DEVICE_UID_PREFIX));
  assert.deepEqual(native.created.tap?.processes, [10, 11]);
  assert.equal(native.created.tap?.mute, TAP_MUTED_WHEN_TAPPED);
  assert.equal(native.created.tap?.privateTap, false);
  const agg = native.created.aggregate as Record<string, NSValue>;
  assert.equal(agg['private'], false);
  assert.equal(agg['name'], tap.deviceName);
  assert.equal(agg['master'], undefined);
  assert.deepEqual(agg['taps'], [{ uid: 'TAP-UUID', drift: true }]);
  tap.close();
  tap.close();
  assert.deepEqual(native.destroyed, ['device 201', 'tap 200']);
  assert.equal(native.devicesList.length, 1);
});

test('createAppTap destroys the tap when the aggregate fails, and refuses apps without sound', async () => {
  const native = new FakeNative();
  native.failAggregate = true;
  await assert.rejects(createAppTap({ pids: [100], native }), (e: unknown) => e instanceof AudioTapError && e.status === -50);
  assert.deepEqual(native.destroyed, ['tap 200']);
  await assert.rejects(createAppTap({ pids: [4242], native }), /has not used sound yet/);
});

test('sweepLeftoverTaps removes only our devices and taps', () => {
  const native = new FakeNative();
  native.devicesList.push({ id: 5, uid: `${DEVICE_UID_PREFIX}old`, name: 'Lrny app audio old' });
  native.tapList.push({ id: 6, name: `${TAP_NAME_PREFIX}old` }, { id: 7, name: 'other app tap' });
  assert.equal(sweepLeftoverTaps(native), 2);
  assert.deepEqual(native.destroyed, ['device 5', 'tap 6']);
  assert.deepEqual(native.tapList.map((t) => t.id), [7]);
});

test('sweepLeftoverTaps leaves the taps this run still has open', async () => {
  const native = new FakeNative();
  const live = await createAppTap({ pids: [100], label: 'Teams', native });
  native.devicesList.push({ id: 5, uid: `${DEVICE_UID_PREFIX}old`, name: 'Lrny app audio old' });
  native.tapList.push({ id: 6, name: `${TAP_NAME_PREFIX}old` });
  assert.equal(sweepLeftoverTaps(native), 2);
  assert.deepEqual(native.destroyed, ['device 5', 'tap 6']);
  live.close();
  assert.deepEqual(native.destroyed.slice(2), ['device 201', 'tap 200']);
});

test('window recordings take only their app’s sound on macOS 14.2+, otherwise stop without capturing other apps', async () => {
  const mac = { platform: 'darwin' as const, tapsSupported: true, access: 'granted' as const };
  assert.deepEqual(appAudioPlan('window:4711:0', mac), { kind: 'app', windowId: 4711 });
  assert.deepEqual(appAudioPlan('window:4711:0', { ...mac, access: 'not-determined' }), { kind: 'app', windowId: 4711 }, 'macOS asks at the first tap');
  assert.deepEqual(appAudioPlan('screen:1:0', mac), { kind: 'system', note: null }, 'a screen records everything');
  assert.equal(appAudioPlan('window:4711:0', { ...mac, tapsSupported: false }).kind, 'blocked');
  assert.equal(appAudioPlan('window:4711:0', { ...mac, platform: 'win32' }).kind, 'blocked');
  const safe = { sourceId: 'window:4711:0', microphone: false, systemAudio: true, silentApp: true };
  validateAudioScope(safe);
  for (const option of [{ microphone: true }, { clicks: true }, { systemAudio: false }, { wholeComputerAudio: true }, { sourceId: 'screen:1:0' }])
    assert.throws(() => validateAudioScope({ ...safe, ...option }));
  assert.throws(() => validateAudioScope({ ...safe, silentApp: false, sourceId: 'screen:1:0' }));
  validateAudioScope({ ...safe, silentApp: false, wholeComputerAudio: true, sourceId: 'screen:1:0' });
  const denied = appAudioPlan('window:4711:0', { ...mac, access: 'denied' });
  assert.equal(denied.kind, 'blocked');
  assert.match(denied.kind === 'blocked' ? (denied.note ?? '') : '', /System Audio Recording/);

  const native = new FakeNative();
  const audio = await openAppAudio(4711, { owner: async (id) => (id === 4711 ? { pid: 100, name: 'Microsoft Teams' } : null), createTap: (o) => createAppTap({ ...o, native }) });
  assert.equal(audio.app, 'Microsoft Teams');
  assert.match(audio.label, /^Lrny Microsoft Teams [0-9a-f]{8}$/);
  assert.equal(native.created.tap?.mute, 0, 'a live meeting stays audible');
  audio.close();
  const quiet = new FakeNative();
  const silent = await openAppAudio(4711, { owner: async () => ({ pid: 100, name: 'Microsoft Teams' }), createTap: (o) => createAppTap({ ...o, native: quiet }) }, 'speakers');
  assert.equal(quiet.created.tap?.mute, TAP_MUTED_WHEN_TAPPED, 'kept off the speakers only while the tap is read');
  silent.close();
  assert.deepEqual(native.destroyed, ['device 201', 'tap 200']);
  await assert.rejects(openAppAudio(1, { owner: async () => null, createTap: (o) => createAppTap({ ...o, native }) }), /not listed/);
});
