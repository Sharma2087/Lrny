// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The UIA worker body, run in-process against a fake koffi with fake COM objects. It cannot prove the real vtable
// layout (that needs Windows), but it checks each slot is called with its matching prototype, the GUIDs, VARIANT/BSTR
// handling, the password rule, and that every BSTR is freed and every element Released exactly once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { controlFromUiaChain, UIA } from '../src/main/capture/roles.ts';
import { uiaWorkerMain, type UiaHitResult, type UiaWorkerData } from '../src/main/capture/uia-win-worker.ts';

interface FakeEl {
  type: number;
  name?: string;
  value?: string;
  password?: boolean;
  parent?: string;
  pid?: number;
}

const AUTOMATION = 1n;
const WALKER = 2n;
const ELEMENT = 3n;
/** Which prototype each (interface, slot) must be called with. */
const EXPECTED: Record<string, string> = {
  '1:7': 'VL_UIA_ElementFromPoint', '1:14': 'VL_UIA_GetControlViewWalker', '1:2': 'VL_UIA_Release',
  '2:3': 'VL_UIA_GetParentElement', '2:2': 'VL_UIA_Release',
  '3:2': 'VL_UIA_Release', '3:10': 'VL_UIA_GetCurrentPropertyValue', '3:20': 'VL_UIA_GetInt', '3:21': 'VL_UIA_GetInt',
  '3:22': 'VL_UIA_GetBstr', '3:23': 'VL_UIA_GetBstr', '3:35': 'VL_UIA_GetInt',
};

function fakeUia(tree: Record<string, FakeEl>) {
  let next = 5000n;
  const objects = new Map<bigint, { vt: bigint; el?: string; refs: number }>();
  const bstrs = new Map<bigint, string>();
  const valueReads: string[] = [];
  let created: { clsid: unknown; iid: unknown } | null = null;
  let at = '';
  let comInit = 0;
  const obj = (vt: bigint, el?: string) => {
    const h = next++;
    objects.set(h, { vt, el, refs: 1 });
    return h;
  };
  const bstr = (s: string) => {
    const h = next++;
    bstrs.set(h, s);
    return h;
  };
  const elOf = (h: bigint) => {
    const o = objects.get(h);
    if (!o || o.refs <= 0 || !o.el) throw new Error(`not a live element ${h}`);
    return tree[o.el] as FakeEl;
  };
  const ole: Record<string, (...a: never[]) => unknown> = {
    CoInitializeEx: (_r: null, mode: number) => {
      comInit++;
      return mode === 0 ? 0 : -1;
    },
    CoUninitialize: () => {
      comInit--;
    },
    CoCreateInstance: (clsid: unknown, _outer: null, ctx: number, iid: unknown, out: (bigint | null)[]) => {
      created = { clsid, iid };
      if (ctx !== 1) return -1;
      out[0] = obj(AUTOMATION);
      return 0;
    },
    SysStringLen: (b: bigint) => {
      const s = bstrs.get(b);
      if (s === undefined) throw new Error('SysStringLen on a freed BSTR');
      return s.length;
    },
    SysFreeString: (b: bigint) => {
      if (!bstrs.delete(b)) throw new Error('double SysFreeString');
    },
    VariantInit: (v: Buffer) => v.fill(0),
    VariantClear: (v: Buffer) => {
      if (v.readUInt16LE(0) === 8 && !bstrs.delete(v.readBigUInt64LE(8))) throw new Error('VariantClear: BSTR already freed');
      v.fill(0);
      return 0;
    },
  };
  const call = (fn: bigint, proto: { name: string }, self: bigint, ...args: unknown[]): number => {
    const vt = fn / 1000n;
    const slot = Number(fn % 1000n);
    const want = EXPECTED[`${vt}:${slot}`];
    assert.equal(proto.name, want, `slot ${slot} of interface ${vt} called as ${proto.name}`);
    const o = objects.get(self);
    assert.ok(o && o.refs > 0 && o.vt === vt, `call on a dead or wrong object (slot ${slot})`);
    if (slot === 2) return --o.refs;
    if (vt === AUTOMATION && slot === 7) {
      const pt = args[0] as { x: number; y: number };
      assert.ok(Number.isInteger(pt.x) && Number.isInteger(pt.y));
      if (!at) return -2147467259; // E_FAIL
      (args[1] as (bigint | null)[])[0] = obj(ELEMENT, at);
      return 0;
    }
    if (vt === AUTOMATION && slot === 14) {
      (args[0] as (bigint | null)[])[0] = obj(WALKER);
      return 0;
    }
    if (vt === WALKER && slot === 3) {
      const parent = elOf(args[0] as bigint).parent;
      if (!parent) return 1; // S_FALSE, no parent
      (args[1] as (bigint | null)[])[0] = obj(ELEMENT, parent);
      return 0;
    }
    const el = elOf(self);
    const out = args[args.length - 1] as unknown[];
    switch (slot) {
      case 10: {
        assert.equal(args[0], 30045, 'only UIA_ValueValuePropertyId is read');
        const name = [...objects.values()].find((x) => x === o)?.el ?? '';
        valueReads.push(name);
        const v = args[1] as Buffer;
        if (el.value === undefined) return 0;
        v.writeUInt16LE(8, 0);
        v.writeBigUInt64LE(bstr(el.value), 8);
        return 0;
      }
      case 20:
        out[0] = el.pid ?? 0;
        return 0;
      case 21:
        out[0] = el.type;
        return 0;
      case 35:
        out[0] = el.password ? 1 : 0;
        return 0;
      case 22:
        out[0] = bstr(`type ${el.type}`);
        return 0;
      case 23:
        out[0] = el.name === undefined ? null : bstr(el.name);
        return 0;
    }
    throw new Error(`unexpected slot ${slot}`);
  };
  const koffi = {
    load: () => ({
      func: (sig: string) => {
        const name = /([A-Za-z0-9_]+)\(/.exec(sig)?.[1] ?? '';
        const fn = ole[name];
        if (!fn) throw new Error(`unexpected function ${name}`);
        return fn;
      },
    }),
    struct: () => ({}),
    array: () => ({}),
    proto: (sig: string) => ({ name: /([A-Za-z0-9_]+)\(/.exec(sig)?.[1] ?? '' }),
    sizeof: () => 8,
    decode: (ptr: bigint, a: unknown, b?: unknown) => {
      if (a === 'char16_t') return (bstrs.get(ptr) ?? '').slice(0, b as number);
      if (typeof a === 'number') return ptr * 1000n + BigInt(a / 8); // vtable + offset → "function pointer"
      const o = objects.get(ptr);
      if (!o) throw new Error(`decode of a dead object ${ptr}`);
      return o.vt; // object → its vtable
    },
    call,
  };

  const port = new EventEmitter() as EventEmitter & { postMessage(m: unknown): void; close(): void; out: unknown[] };
  port.out = [];
  port.postMessage = (m) => port.out.push(m);
  port.close = () => {};
  const data: UiaWorkerData = { koffiPath: 'fake-koffi', maxAncestors: 4, maxChars: 200, skipPlatformCheck: true };
  uiaWorkerMain((() => koffi) as unknown as NodeJS.Require, { parentPort: port, workerData: data } as unknown as typeof import('node:worker_threads'));

  let id = 0;
  const hit = (target: string, fieldText = false) => {
    at = target;
    valueReads.length = 0;
    port.emit('message', { type: 'hit', id: ++id, x: 10.4, y: 20.6, fieldText, deadline: Date.now() + 1000 });
    return port.out.pop() as { ok: boolean; data?: UiaHitResult | null; code?: string; message?: string };
  };
  const liveElements = () => [...objects.values()].filter((o) => o.vt === ELEMENT && o.refs > 0).length;
  const overReleased = () => [...objects.values()].filter((o) => o.refs < 0).length;
  return { hit, port, valueReads, bstrs, liveElements, overReleased, objects, created: () => created, comInit: () => comInit };
}

const TREE: Record<string, FakeEl> = {
  window: { type: UIA.Window, name: 'BuildBoard', pid: 600 },
  pane: { type: UIA.Pane, parent: 'window', pid: 600 },
  link: { type: UIA.Hyperlink, parent: 'pane', pid: 600 },
  linkText: { type: UIA.Text, name: 'Tests', parent: 'link', pid: 600 },
  limit: { type: UIA.Edit, name: 'Memory limit', value: '4096', parent: 'pane', pid: 600 },
  long: { type: UIA.Edit, name: 'Notes', value: 'z'.repeat(300), parent: 'pane', pid: 600 },
  password: { type: UIA.Edit, name: 'Password', value: 'hunter2', password: true, parent: 'pane', pid: 600 },
  blank: { type: UIA.Custom, parent: 'pane', pid: 600 },
};

test('COM setup: MTA, CUIAutomation with IID_IUIAutomation, in-proc', () => {
  const u = fakeUia(TREE);
  assert.equal(u.comInit(), 1);
  const c = u.created() as { clsid: { Data1: number; Data2: number; Data3: number; Data4: number[] }; iid: { Data1: number } } | null;
  assert.deepEqual(c?.clsid, { Data1: 0xff48dba4, Data2: 0x60ef, Data3: 0x4201, Data4: [0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e] });
  assert.equal(c?.iid.Data1, 0x30cbe57d);
  u.port.emit('message', { type: 'close' });
  assert.equal(u.comInit(), 0);
  assert.equal([...u.objects.values()].filter((o) => o.refs > 0).length, 0, 'automation and walker released on close');
});

test('walks from the text to the hyperlink; every element Released and BSTR freed', () => {
  const u = fakeUia(TREE);
  const r = u.hit('linkText');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.data?.chain.map((e) => e.controlType), [UIA.Text, UIA.Hyperlink]);
  assert.equal(r.data?.pid, 600);
  assert.deepEqual(controlFromUiaChain(r.data?.chain ?? [], false), { role: 'link', name: 'Tests', value: null });
  assert.equal(u.liveElements(), 0);
  assert.equal(u.overReleased(), 0);
  assert.equal(u.bstrs.size, 0);
});

test('field text only when enabled, clipped; never requested from password fields', () => {
  const u = fakeUia(TREE);
  u.hit('limit', false);
  assert.deepEqual(u.valueReads, [], 'ValueValue not read with field text off');
  const on = u.hit('limit', true);
  assert.deepEqual(controlFromUiaChain(on.data?.chain ?? [], true), { role: 'text field', name: 'Memory limit', value: '4096' });
  const long = u.hit('long', true);
  assert.equal(controlFromUiaChain(long.data?.chain ?? [], true)?.value?.length, 200);
  const pw = u.hit('password', true);
  assert.deepEqual(u.valueReads, [], 'ValueValue never read from a password field');
  assert.ok(!JSON.stringify(pw).includes('hunter2'));
  assert.deepEqual(controlFromUiaChain(pw.data?.chain ?? [], true), { role: 'password field', name: 'Password', value: null });
  assert.equal(u.liveElements(), 0);
  assert.equal(u.bstrs.size, 0);
});

test('no control: stops at the window; a point without an element gives null', () => {
  const u = fakeUia(TREE);
  const r = u.hit('blank');
  assert.deepEqual(r.data?.chain.map((e) => e.controlType), [UIA.Custom, UIA.Pane, UIA.Window]);
  assert.deepEqual(controlFromUiaChain(r.data?.chain ?? [], false), { role: 'type 50025', name: null, value: null });
  assert.deepEqual(u.hit(''), { type: 'result', id: 2, ok: true, data: null });
  assert.equal(u.liveElements(), 0);
});
