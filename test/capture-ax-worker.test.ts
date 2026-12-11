// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The AX worker body, run in-process against a fake koffi that simulates an accessibility tree: the walk to the real
// control, which attributes are read at all (no field text unless enabled, nothing from password fields), the
// AXManualAccessibility hint, and that every CF object the worker owns is released.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { axWorkerMain, type AxHitResult, type AxWorkerData } from '../src/main/capture/ax-mac-worker.ts';
import { controlFromAxChain } from '../src/main/capture/roles.ts';

interface FakeNode {
  role: string;
  subrole?: string;
  title?: string;
  description?: string;
  value?: string;
  placeholder?: string;
  label?: string; // id of the label node (AXTitleUIElement)
  parent?: string;
  pid?: number;
}

type Obj = { kind: 'string'; s: string } | { kind: 'element'; node: string } | { kind: 'boolean'; b: boolean };

function fakeAx(tree: Record<string, FakeNode>, options: { trusted?: boolean; apiDisabled?: boolean } = {}) {
  let next = 1000n;
  const live = new Map<bigint, Obj>();
  const reads: string[] = []; // "node.attr" for every attribute copied
  const manual: number[] = [];
  let hits: string[] = [];
  const TRUE = 7n;
  const own = (o: Obj) => {
    const h = next++;
    live.set(h, o);
    return h;
  };
  const str = (h: bigint) => {
    const o = live.get(h);
    if (!o || o.kind !== 'string') throw new Error(`not a live string: ${h}`);
    return o.s;
  };
  const nodeOf = (h: bigint) => {
    const o = live.get(h);
    if (!o || o.kind !== 'element') throw new Error(`not a live element: ${h}`);
    return o.node;
  };
  const TYPE = { element: 1, string: 2, number: 3, boolean: 4 };
  const fns: Record<string, (...a: never[]) => unknown> = {
    AXIsProcessTrusted: () => options.trusted ?? true,
    AXUIElementCreateSystemWide: () => own({ kind: 'element', node: '<system>' }),
    AXUIElementCreateApplication: (pid: number) => own({ kind: 'element', node: `<app ${pid}>` }),
    AXUIElementSetMessagingTimeout: () => 0,
    AXUIElementGetTypeID: () => TYPE.element,
    AXUIElementCopyElementAtPosition: (_app: bigint, _x: number, _y: number, out: (bigint | null)[]) => {
      if (options.apiDisabled) return -25211;
      const id = hits.length > 1 ? hits.shift() : hits[0];
      if (!id) return -25200;
      out[0] = own({ kind: 'element', node: id });
      return 0;
    },
    AXUIElementCopyAttributeValue: (el: bigint, attr: bigint, out: (bigint | null)[]) => {
      const id = nodeOf(el);
      const name = str(attr);
      reads.push(`${id}.${name}`);
      const n = tree[id];
      if (!n) return -25212;
      const field: Record<string, string | undefined> = {
        AXRole: n.role, AXSubrole: n.subrole, AXTitle: n.title, AXDescription: n.description, AXValue: n.value, AXPlaceholderValue: n.placeholder,
      };
      if (name === 'AXParent' || name === 'AXTitleUIElement') {
        const target = name === 'AXParent' ? n.parent : n.label;
        if (!target) return -25212;
        out[0] = own({ kind: 'element', node: target });
        return 0;
      }
      const v = field[name];
      if (v === undefined) return -25212;
      out[0] = own({ kind: 'string', s: v });
      return 0;
    },
    AXUIElementSetAttributeValue: (el: bigint, attr: bigint, value: bigint) => {
      if (str(attr) === 'AXManualAccessibility' && value === TRUE) manual.push(Number(nodeOf(el).replace(/\D/g, '')));
      return 0;
    },
    AXUIElementGetPid: (el: bigint, out: number[]) => {
      out[0] = tree[nodeOf(el)]?.pid ?? 0;
      return 0;
    },
    CFStringCreateWithCString: (_a: null, s: string) => own({ kind: 'string', s }),
    CFStringGetLength: (h: bigint) => str(h).length,
    CFStringGetCharacters: (h: bigint, r: { location: number; length: number }, buf: Buffer) => {
      buf.write(str(h).slice(r.location, r.location + r.length), 'utf16le');
    },
    CFGetTypeID: (h: bigint) => {
      const o = live.get(h);
      if (!o) throw new Error(`CFGetTypeID on a released object ${h}`);
      return TYPE[o.kind];
    },
    CFStringGetTypeID: () => TYPE.string,
    CFNumberGetTypeID: () => TYPE.number,
    CFBooleanGetTypeID: () => TYPE.boolean,
    CFNumberGetValue: () => false,
    CFBooleanGetValue: () => true,
    CFRelease: (h: bigint) => {
      if (!live.delete(h)) throw new Error(`double release of ${h}`);
    },
  };
  const koffi = {
    load: () => ({
      func: (sig: string) => {
        const name = /([A-Za-z0-9_]+)\(/.exec(sig)?.[1] ?? '';
        const fn = fns[name];
        if (!fn) throw new Error(`unexpected function ${name}`);
        return fn;
      },
      symbol: () => 1n,
    }),
    struct: () => ({}),
    decode: () => TRUE,
  };

  const port = new EventEmitter() as EventEmitter & { postMessage(m: unknown): void; close(): void; out: unknown[] };
  port.out = [];
  port.postMessage = (m) => port.out.push(m);
  port.close = () => {};
  const data: AxWorkerData = { koffiPath: 'fake-koffi', messagingTimeoutSec: 0.2, maxAncestors: 4, maxChars: 200, skipPlatformCheck: true };
  axWorkerMain((() => koffi) as unknown as NodeJS.Require, { parentPort: port, workerData: data } as unknown as typeof import('node:worker_threads'));
  const baseline = live.size; // systemWide + attribute names, kept for the worker's lifetime

  let id = 0;
  const hit = (at: string | string[], fieldText = false, deadline = Date.now() + 1000) => {
    hits = Array.isArray(at) ? [...at] : [at];
    reads.length = 0;
    port.emit('message', { type: 'hit', id: ++id, x: 1, y: 2, fieldText, deadline });
    return port.out.pop() as { type: string; id: number; ok: boolean; data?: AxHitResult | null; code?: string };
  };
  return { hit, port, reads, manual, live, baseline: () => baseline, leaked: () => live.size - baseline };
}

const TREE: Record<string, FakeNode> = {
  window: { role: 'AXWindow', title: 'BuildBoard', pid: 600 },
  group: { role: 'AXGroup', description: 'Tabs', parent: 'window', pid: 600 },
  link: { role: 'AXLink', parent: 'group', pid: 600 },
  linkText: { role: 'AXStaticText', value: 'Tests', parent: 'link', pid: 600 },
  save: { role: 'AXButton', title: 'Save', parent: 'group', pid: 600 },
  saveIcon: { role: 'AXImage', description: 'floppy', parent: 'save', pid: 600 },
  limitLabel: { role: 'AXStaticText', value: 'Memory limit', pid: 600 },
  limit: { role: 'AXTextField', value: '4096', label: 'limitLabel', parent: 'group', pid: 600 },
  long: { role: 'AXTextArea', placeholder: 'Reply…', value: 'y'.repeat(500), parent: 'group', pid: 600 },
  password: { role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', value: 'hunter2', parent: 'group', pid: 600 },
  avatar: { role: 'AXImage', parent: 'card', pid: 600 },
  card: { role: 'AXGroup', description: 'Avatar of Maya', parent: 'window', pid: 600 },
  electronWindow: { role: 'AXWindow', pid: 700 },
  electronButton: { role: 'AXButton', title: 'Send', parent: 'electronWindow', pid: 700 },
};

test('walks from the clicked text up to the link, and names it by that text', () => {
  const ax = fakeAx(TREE);
  const r = ax.hit('linkText');
  assert.equal(r.ok, true);
  assert.deepEqual(r.data?.chain.map((e) => e.role), ['AXStaticText', 'AXLink']);
  assert.deepEqual(controlFromAxChain(r.data?.chain ?? [], false), { role: 'link', name: 'Tests', value: null });
  assert.equal(r.data?.pid, 600);
  assert.ok(!ax.reads.includes('link.AXParent'), 'stops at the first control');
  assert.equal(ax.leaked(), 0);
});

test('reads only what it needs: a named button needs nothing from the icon below it', () => {
  const ax = fakeAx(TREE);
  const r = ax.hit('saveIcon');
  assert.deepEqual(controlFromAxChain(r.data?.chain ?? [], false), { role: 'button', name: 'Save', value: null });
  assert.ok(!ax.reads.some((x) => x.startsWith('saveIcon.') && !/AXRole|AXSubrole|AXParent/.test(x)), ax.reads.join(' '));
  assert.ok(!ax.reads.includes('save.AXDescription'), 'description skipped once a title is found');
  assert.equal(ax.leaked(), 0);
});

test('field text: never read unless enabled, clipped to 200, labelled via AXTitleUIElement', () => {
  const ax = fakeAx(TREE);
  const off = ax.hit('limit', false);
  assert.ok(!ax.reads.includes('limit.AXValue'), 'AXValue is not even read when field text is off');
  assert.deepEqual(controlFromAxChain(off.data?.chain ?? [], false), { role: 'text field', name: 'Memory limit', value: null });
  const on = ax.hit('limit', true);
  assert.deepEqual(controlFromAxChain(on.data?.chain ?? [], true), { role: 'text field', name: 'Memory limit', value: '4096' });
  const long = ax.hit('long', true);
  const c = controlFromAxChain(long.data?.chain ?? [], true);
  assert.equal(c?.value?.length, 200);
  assert.equal(c?.name, 'Reply…');
  assert.equal(ax.leaked(), 0);
});

test('password fields: AXValue is never read, even with field text on', () => {
  const ax = fakeAx(TREE);
  const r = ax.hit('password', true);
  assert.ok(!ax.reads.includes('password.AXValue'));
  assert.ok(!JSON.stringify(r).includes('hunter2'));
  assert.deepEqual(controlFromAxChain(r.data?.chain ?? [], true), { role: 'password field', name: 'Password', value: null });
});

test('without a control, the nearest named ancestor; never above the window', () => {
  const ax = fakeAx(TREE);
  const r = ax.hit('avatar');
  assert.deepEqual(r.data?.chain.map((e) => e.role), ['AXImage', 'AXGroup', 'AXWindow']);
  assert.deepEqual(controlFromAxChain(r.data?.chain ?? [], false), { role: 'group', name: 'Avatar of Maya', value: null });
  assert.ok(!ax.reads.includes('window.AXTitle'), 'stops reading details once something has a name');
  assert.equal(ax.leaked(), 0);
});

test('AXManualAccessibility once per app; a coarse first answer is retried once', () => {
  const ax = fakeAx(TREE);
  const first = ax.hit(['electronWindow', 'electronButton']);
  assert.deepEqual(controlFromAxChain(first.data?.chain ?? [], false), { role: 'button', name: 'Send', value: null });
  ax.hit('electronButton');
  ax.port.emit('message', { type: 'prepare', pid: 700 });
  ax.port.emit('message', { type: 'prepare', pid: 600 });
  assert.deepEqual(ax.manual, [700, 600]);
  assert.equal(ax.leaked(), 0);
});

test('permission off, an element-less point and an expired deadline', () => {
  assert.equal(fakeAx(TREE, { trusted: false }).hit('save').code, 'accessibility');
  assert.equal(fakeAx(TREE, { apiDisabled: true }).hit('save').code, 'accessibility');
  const ax = fakeAx(TREE);
  assert.deepEqual(ax.hit([]), { type: 'result', id: 1, ok: true, data: null });
  assert.deepEqual(ax.hit('linkText', false, Date.now() - 1), { type: 'result', id: 2, ok: true, data: null });
  assert.equal(ax.leaked(), 0);
});

test('close releases the system-wide element and attribute names', () => {
  const ax = fakeAx(TREE);
  assert.equal(ax.baseline(), 11);
  ax.port.emit('message', { type: 'close' });
  assert.equal(ax.live.size, 0);
});
