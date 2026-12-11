// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Windows UI Automation hit test through koffi COM vtables, on an MTA worker thread (see worker-host.ts).
// UNVERIFIED: written without a Windows machine. uiaWorkerMain is serialised with toString(): keep it self-contained.
//
// vtable slots (UIAutomationClient.h; every interface starts with IUnknown: 0 QueryInterface, 1 AddRef, 2 Release):
//   IUIAutomation:            3 CompareElements, 4 CompareRuntimeIds, 5 GetRootElement, 6 ElementFromHandle,
//                             7 ElementFromPoint, 8 GetFocusedElement, 9-12 …BuildCache, 13 CreateTreeWalker,
//                             14 get_ControlViewWalker
//   IUIAutomationTreeWalker:  3 GetParentElement
//   IUIAutomationElement:     3 SetFocus, 4 GetRuntimeId, 5 FindFirst, 6 FindAll, 7 FindFirstBuildCache,
//                             8 FindAllBuildCache, 9 BuildUpdatedCache, 10 GetCurrentPropertyValue,
//                             11 GetCurrentPropertyValueEx, 12 GetCachedPropertyValue, 13 GetCachedPropertyValueEx,
//                             14 GetCurrentPatternAs, 15 GetCachedPatternAs, 16 GetCurrentPattern, 17 GetCachedPattern,
//                             18 GetCachedParent, 19 GetCachedChildren, 20 get_CurrentProcessId,
//                             21 get_CurrentControlType, 22 get_CurrentLocalizedControlType, 23 get_CurrentName,
//                             24 AcceleratorKey, 25 AccessKey, 26 HasKeyboardFocus, 27 IsKeyboardFocusable,
//                             28 IsEnabled, 29 AutomationId, 30 ClassName, 31 HelpText, 32 Culture,
//                             33 IsControlElement, 34 IsContentElement, 35 get_CurrentIsPassword
import type { UiaElementInfo } from './roles.ts';

export interface UiaWorkerData {
  /** Tests only: run the body on another OS against a fake koffi. */
  skipPlatformCheck?: boolean;
  koffiPath: string;
  maxAncestors: number;
  maxChars: number;
}

export interface UiaHitResult {
  pid: number | null;
  chain: UiaElementInfo[];
}

export function uiaWorkerMain(req: NodeJS.Require, wt: typeof import('node:worker_threads')): void {
  const port = wt.parentPort;
  if (!port) return;
  const data = wt.workerData as UiaWorkerData;
  const fatal = (code: string, message: string) => port.postMessage({ type: 'fatal', code, message });
  if (!data.skipPlatformCheck && process.platform !== 'win32') return fatal('control-unsupported', 'UI Automation only runs on Windows.');

  let k: typeof import('koffi');
  try {
    k = req(data.koffiPath) as typeof import('koffi');
  } catch (err) {
    return fatal('control-native', `Could not load koffi: ${String(err)}`);
  }

  type Ptr = bigint;
  const SLOT = {
    Release: 2,
    ElementFromPoint: 7,
    GetControlViewWalker: 14,
    GetParentElement: 3,
    GetCurrentPropertyValue: 10,
    CurrentProcessId: 20,
    CurrentControlType: 21,
    CurrentLocalizedControlType: 22,
    CurrentName: 23,
    CurrentIsPassword: 35,
  };
  const UIA_ValueValuePropertyId = 30045;
  const VT_BSTR = 8;
  const COINIT_MULTITHREADED = 0x0;
  const CLSCTX_INPROC_SERVER = 0x1;
  const RPC_E_CHANGED_MODE = 0x80010106 | 0;
  const CLSID_CUIAutomation = 'ff48dba4-60ef-4201-aa87-54103eef594e';
  const IID_IUIAutomation = '30cbe57d-d9d0-452a-ab13-7ac5ac4825ee';
  const CONTROL = new Set([50000, 50002, 50003, 50004, 50005, 50007, 50011, 50013, 50015, 50016, 50019, 50024, 50029, 50031, 50035]);
  const STOP = new Set([50032]); // Window
  const TEXT_INPUT = new Set([50004, 50003]); // Edit, ComboBox
  const PTR = k.sizeof('void *');

  const guid = (s: string) => {
    const h = s.replace(/-/g, '');
    const bytes: number[] = [];
    for (let i = 16; i < 32; i += 2) bytes.push(parseInt(h.slice(i, i + 2), 16));
    return { Data1: parseInt(h.slice(0, 8), 16), Data2: parseInt(h.slice(8, 12), 16), Data3: parseInt(h.slice(12, 16), 16), Data4: bytes };
  };

  let api: ReturnType<typeof bind>;
  function bind() {
    const ole32 = k.load('ole32.dll');
    const oleaut32 = k.load('oleaut32.dll');
    k.struct('VL_GUID', { Data1: 'uint32', Data2: 'uint16', Data3: 'uint16', Data4: k.array('uint8', 8) });
    k.struct('VL_POINT', { x: 'int32', y: 'int32' }); // POINT { LONG x; LONG y; } — LONG is 32-bit on Windows
    return {
      CoInitializeEx: ole32.func('int32 __stdcall CoInitializeEx(void *reserved, uint32 coinit)') as (r: null, c: number) => number,
      CoUninitialize: ole32.func('void __stdcall CoUninitialize()') as () => void,
      CoCreateInstance: ole32.func('int32 __stdcall CoCreateInstance(const VL_GUID *clsid, void *outer, uint32 context, const VL_GUID *iid, _Out_ void **object)') as (
        clsid: object, outer: null, ctx: number, iid: object, out: (Ptr | null)[]) => number,
      SysStringLen: oleaut32.func('uint32 __stdcall SysStringLen(void *bstr)') as (b: Ptr) => number,
      SysFreeString: oleaut32.func('void __stdcall SysFreeString(void *bstr)') as (b: Ptr) => void,
      VariantInit: oleaut32.func('void __stdcall VariantInit(void *variant)') as (v: Buffer) => void,
      VariantClear: oleaut32.func('int32 __stdcall VariantClear(void *variant)') as (v: Buffer) => number,
      // Method prototypes; the first argument is always the interface pointer (this).
      Release: k.proto('uint32 __stdcall VL_UIA_Release(void *self)'),
      ElementFromPoint: k.proto('int32 __stdcall VL_UIA_ElementFromPoint(void *self, VL_POINT pt, _Out_ void **element)'),
      GetWalker: k.proto('int32 __stdcall VL_UIA_GetControlViewWalker(void *self, _Out_ void **walker)'),
      GetParent: k.proto('int32 __stdcall VL_UIA_GetParentElement(void *self, void *element, _Out_ void **parent)'),
      GetProp: k.proto('int32 __stdcall VL_UIA_GetCurrentPropertyValue(void *self, int32 propertyId, void *variant)'),
      GetInt: k.proto('int32 __stdcall VL_UIA_GetInt(void *self, _Out_ int32 *value)'),
      GetBstr: k.proto('int32 __stdcall VL_UIA_GetBstr(void *self, _Out_ void **bstr)'),
    };
  }

  const method = (obj: Ptr, slot: number): Ptr => {
    const vtable = k.decode(obj, 'void *') as Ptr;
    return k.decode(vtable, slot * PTR, 'void *') as Ptr;
  };
  const release = (obj: Ptr | null) => {
    if (obj) k.call(method(obj, SLOT.Release), api.Release, obj);
  };

  let automation: Ptr | null = null;
  let walker: Ptr | null = null;
  try {
    api = bind();
    const hr = api.CoInitializeEx(null, COINIT_MULTITHREADED);
    if (hr < 0 && hr !== RPC_E_CHANGED_MODE) return fatal('control-native', `CoInitializeEx failed (0x${(hr >>> 0).toString(16)}).`);
    const out: (Ptr | null)[] = [null];
    const hr2 = api.CoCreateInstance(guid(CLSID_CUIAutomation), null, CLSCTX_INPROC_SERVER, guid(IID_IUIAutomation), out);
    if (hr2 < 0 || !out[0]) return fatal('control-native', `Could not create CUIAutomation (0x${(hr2 >>> 0).toString(16)}).`);
    automation = out[0];
    const wout: (Ptr | null)[] = [null];
    const hr3 = k.call(method(automation, SLOT.GetControlViewWalker), api.GetWalker, automation, wout) as number;
    if (hr3 < 0 || !wout[0]) return fatal('control-native', `Could not get the UI Automation control view walker (0x${(hr3 >>> 0).toString(16)}).`);
    walker = wout[0];
  } catch (err) {
    return fatal('control-native', `Could not start UI Automation: ${String(err)}`);
  }

  class Expired extends Error {}
  let deadline = 0;
  const check = () => {
    if (Date.now() > deadline) throw new Expired();
  };

  /** First `max` UTF-16 units of a BSTR (the caller frees it). */
  const bstrText = (b: Ptr, max: number): string => {
    const len = api.SysStringLen(b);
    const n = Math.min(len, max);
    if (n <= 0) return '';
    let text = k.decode(b, 'char16_t', n) as string;
    const last = text.charCodeAt(text.length - 1);
    if (n < len && last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
    return text;
  };

  const readInt = (obj: Ptr, slot: number): number | null => {
    check();
    const out = [0];
    const hr = k.call(method(obj, slot), api.GetInt, obj, out) as number;
    return hr >= 0 ? (out[0] ?? null) : null;
  };

  const readBstr = (obj: Ptr, slot: number, max: number): string | null => {
    check();
    const out: (Ptr | null)[] = [null];
    const hr = k.call(method(obj, slot), api.GetBstr, obj, out) as number;
    const b = out[0];
    if (hr < 0 || !b) return null;
    try {
      return bstrText(b, max) || null;
    } finally {
      api.SysFreeString(b);
    }
  };

  /** ValueValue as a VARIANT (24 bytes on 64-bit: vt at 0, payload at 8); VariantClear frees the BSTR. */
  const readValue = (el: Ptr, max: number): string | null => {
    check();
    const variant = Buffer.alloc(24);
    api.VariantInit(variant);
    try {
      const hr = k.call(method(el, SLOT.GetCurrentPropertyValue), api.GetProp, el, UIA_ValueValuePropertyId, variant) as number;
      if (hr < 0 || variant.readUInt16LE(0) !== VT_BSTR) return null;
      const b = PTR === 8 ? variant.readBigUInt64LE(8) : BigInt(variant.readUInt32LE(8));
      return b ? bstrText(b, max) || null : null;
    } finally {
      api.VariantClear(variant);
    }
  };

  const readInfo = (el: Ptr, fieldText: boolean): UiaElementInfo => {
    const controlType = readInt(el, SLOT.CurrentControlType) ?? 0;
    const password = (readInt(el, SLOT.CurrentIsPassword) ?? 0) !== 0;
    // Field text only when enabled, and never from a password field.
    const wantValue = fieldText && !password && TEXT_INPUT.has(controlType);
    return {
      controlType,
      localizedType: readBstr(el, SLOT.CurrentLocalizedControlType, 64),
      name: readBstr(el, SLOT.CurrentName, data.maxChars),
      value: wantValue ? readValue(el, data.maxChars) : null,
      password,
    };
  };

  const hit = (x: number, y: number, fieldText: boolean): UiaHitResult | null => {
    check();
    const out: (Ptr | null)[] = [null];
    const hr = k.call(method(automation as Ptr, SLOT.ElementFromPoint), api.ElementFromPoint, automation, { x: Math.round(x), y: Math.round(y) }, out) as number;
    let el = hr >= 0 ? out[0] ?? null : null;
    if (!el) return null;
    const chain: UiaElementInfo[] = [];
    let pid: number | null = null;
    try {
      pid = readInt(el, SLOT.CurrentProcessId);
      for (let depth = 0; el && depth <= data.maxAncestors; depth++) {
        const info = readInfo(el, fieldText);
        chain.push(info);
        if (CONTROL.has(info.controlType) || STOP.has(info.controlType) || depth === data.maxAncestors) break;
        check();
        const pout: (Ptr | null)[] = [null];
        const phr = k.call(method(walker as Ptr, SLOT.GetParentElement), api.GetParent, walker, el, pout) as number;
        const next = phr >= 0 ? pout[0] ?? null : null;
        release(el);
        el = next;
      }
    } finally {
      release(el);
    }
    return { pid, chain };
  };

  port.on('message', (m: { type: string; id?: number; deadline?: number; x?: number; y?: number; fieldText?: boolean }) => {
    if (m.type === 'close') {
      release(walker);
      release(automation);
      walker = automation = null;
      api.CoUninitialize();
      port.close();
      return;
    }
    if (m.type !== 'hit' || !automation) return;
    const id = m.id ?? 0;
    deadline = m.deadline ?? Date.now() + 250;
    try {
      port.postMessage({ type: 'result', id, ok: true, data: hit(m.x ?? 0, m.y ?? 0, m.fieldText === true) });
    } catch (err) {
      if (err instanceof Expired) return port.postMessage({ type: 'result', id, ok: true, data: null });
      port.postMessage({ type: 'result', id, ok: false, code: 'control-native', message: `UI Automation hit test failed: ${String(err)}` });
    }
  });
}
