// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// macOS Accessibility hit test, run on a worker thread (see worker-host.ts). axWorkerMain is serialised with
// toString(): it must stay self-contained — no imports or module-level values, only types from outside.
// Every CF object this code owns (Create/Copy rule) is released before the call returns.
import type { AxElementInfo } from './roles.ts';

export interface AxWorkerData {
  /** Tests only: run the body on another OS against a fake koffi. */
  skipPlatformCheck?: boolean;
  koffiPath: string;
  /** AXUIElementSetMessagingTimeout on the system-wide element, which applies to every AX call. */
  messagingTimeoutSec: number;
  maxAncestors: number;
  maxChars: number;
}

export interface AxHitResult {
  pid: number | null;
  chain: AxElementInfo[];
}

export function axWorkerMain(req: NodeJS.Require, wt: typeof import('node:worker_threads')): void {
  const port = wt.parentPort;
  if (!port) return;
  const data = wt.workerData as AxWorkerData;
  const fatal = (code: string, message: string) => port.postMessage({ type: 'fatal', code, message });
  if (!data.skipPlatformCheck && process.platform !== 'darwin') return fatal('control-unsupported', 'The Accessibility hit test only runs on macOS.');

  let koffi: typeof import('koffi');
  try {
    koffi = req(data.koffiPath) as typeof import('koffi');
  } catch (err) {
    return fatal('control-native', `Could not load koffi: ${String(err)}`);
  }

  const kAXErrorSuccess = 0;
  const kAXErrorAPIDisabled = -25211;
  const kCFStringEncodingUTF8 = 0x08000100;
  const kCFNumberDoubleType = 13;
  const CONTROL = new Set([
    'AXButton', 'AXMenuButton', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXLink', 'AXMenuItem', 'AXMenuBarItem',
    'AXTextField', 'AXSecureTextField', 'AXTextArea', 'AXComboBox', 'AXSlider', 'AXIncrementor', 'AXDisclosureTriangle',
    'AXDockItem', 'AXCell', 'AXRow', 'AXColorWell', 'AXTab',
  ]);
  const STOP = new Set(['AXWindow', 'AXSheet', 'AXApplication', 'AXWebArea', 'AXMenuBar', 'AXSystemWide']);
  const TEXT_INPUT = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSecureTextField']);
  /** What a Chromium/Electron app returns before its accessibility tree exists. */
  const COARSE = new Set(['AXWindow', 'AXGroup', 'AXScrollArea', 'AXWebArea', 'AXUnknown', 'AXSplitGroup', 'AXLayoutArea']);
  /** Roles roles.ts names itself, so their AXRoleDescription is not needed. */
  const KNOWN = new Set([...CONTROL, ...STOP, 'AXStaticText', 'AXImage', 'AXHeading', 'AXGroup', 'AXToolbar', 'AXList', 'AXTable',
    'AXOutline', 'AXScrollArea', 'AXTabGroup', 'AXMenu', 'AXSplitter']);

  type Ptr = bigint;
  let api: ReturnType<typeof bind>;
  function bind(k: typeof import('koffi')) {
    const ax = k.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
    const cf = k.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
    k.struct('VL_CFRange', { location: 'long', length: 'long' });
    return {
      AXIsProcessTrusted: ax.func('bool AXIsProcessTrusted()') as () => boolean,
      AXUIElementCreateSystemWide: ax.func('void *AXUIElementCreateSystemWide()') as () => Ptr | null,
      AXUIElementCreateApplication: ax.func('void *AXUIElementCreateApplication(int32_t pid)') as (pid: number) => Ptr | null,
      AXUIElementCopyElementAtPosition: ax.func('int32_t AXUIElementCopyElementAtPosition(void *app, float x, float y, _Out_ void **el)') as (
        app: Ptr, x: number, y: number, out: (Ptr | null)[]) => number,
      AXUIElementCopyAttributeValue: ax.func('int32_t AXUIElementCopyAttributeValue(void *el, void *attr, _Out_ void **value)') as (
        el: Ptr, attr: Ptr, out: (Ptr | null)[]) => number,
      AXUIElementSetAttributeValue: ax.func('int32_t AXUIElementSetAttributeValue(void *el, void *attr, void *value)') as (
        el: Ptr, attr: Ptr, value: Ptr) => number,
      AXUIElementGetPid: ax.func('int32_t AXUIElementGetPid(void *el, _Out_ int32_t *pid)') as (el: Ptr, out: number[]) => number,
      AXUIElementSetMessagingTimeout: ax.func('int32_t AXUIElementSetMessagingTimeout(void *el, float seconds)') as (el: Ptr, s: number) => number,
      AXUIElementGetTypeID: ax.func('unsigned long AXUIElementGetTypeID()') as () => number,
      CFStringCreateWithCString: cf.func('void *CFStringCreateWithCString(void *alloc, const char *s, uint32_t encoding)') as (
        alloc: null, s: string, enc: number) => Ptr | null,
      CFStringGetLength: cf.func('long CFStringGetLength(void *s)') as (s: Ptr) => number,
      CFStringGetCharacters: cf.func('void CFStringGetCharacters(void *s, VL_CFRange range, void *buffer)') as (
        s: Ptr, range: { location: number; length: number }, buf: Buffer) => void,
      CFGetTypeID: cf.func('unsigned long CFGetTypeID(void *cf)') as (cf: Ptr) => number,
      CFStringGetTypeID: cf.func('unsigned long CFStringGetTypeID()') as () => number,
      CFNumberGetTypeID: cf.func('unsigned long CFNumberGetTypeID()') as () => number,
      CFBooleanGetTypeID: cf.func('unsigned long CFBooleanGetTypeID()') as () => number,
      CFNumberGetValue: cf.func('bool CFNumberGetValue(void *n, long type, _Out_ double *value)') as (n: Ptr, t: number, out: number[]) => boolean,
      CFBooleanGetValue: cf.func('bool CFBooleanGetValue(void *b)') as (b: Ptr) => boolean,
      CFRelease: cf.func('void CFRelease(void *cf)') as (cf: Ptr) => void,
      kCFBooleanTrue: k.decode(cf.symbol('kCFBooleanTrue'), 'void *') as Ptr,
    };
  }

  let systemWide: Ptr | null = null;
  const attrs: Record<string, Ptr> = {};
  let typeIds: { element: number; string: number; number: number; boolean: number };
  try {
    api = bind(koffi);
    systemWide = api.AXUIElementCreateSystemWide();
    if (!systemWide) return fatal('control-native', 'AXUIElementCreateSystemWide returned nothing.');
    api.AXUIElementSetMessagingTimeout(systemWide, data.messagingTimeoutSec);
    for (const name of ['AXRole', 'AXSubrole', 'AXRoleDescription', 'AXTitle', 'AXDescription', 'AXValue', 'AXParent',
      'AXPlaceholderValue', 'AXTitleUIElement', 'AXManualAccessibility']) {
      const s = api.CFStringCreateWithCString(null, name, kCFStringEncodingUTF8);
      if (!s) return fatal('control-native', `Could not create the CFString ${name}.`);
      attrs[name] = s;
    }
    typeIds = { element: api.AXUIElementGetTypeID(), string: api.CFStringGetTypeID(), number: api.CFNumberGetTypeID(), boolean: api.CFBooleanGetTypeID() };
  } catch (err) {
    return fatal('control-native', `Could not bind the Accessibility API: ${String(err)}`);
  }

  class Expired extends Error {}
  let deadline = 0;
  const check = () => {
    if (Date.now() > deadline) throw new Expired();
  };

  /** Copies an attribute (owned by the caller), or null. */
  const copyAttr = (el: Ptr, name: string): Ptr | null => {
    check();
    const out: (Ptr | null)[] = [null];
    const err = api.AXUIElementCopyAttributeValue(el, attrs[name] as Ptr, out);
    return err === kAXErrorSuccess && out[0] ? out[0] : null;
  };

  /** First `max` UTF-16 units of a CFString, without ever copying the rest. */
  const cfChars = (s: Ptr, max: number): string => {
    const len = api.CFStringGetLength(s);
    const n = Math.min(len, max);
    if (n <= 0) return '';
    const buf = Buffer.alloc(n * 2);
    api.CFStringGetCharacters(s, { location: 0, length: n }, buf);
    let text = buf.toString('utf16le');
    const last = text.charCodeAt(text.length - 1);
    if (n < len && last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
    return text;
  };

  const readString = (el: Ptr, name: string, max: number): string | null => {
    const v = copyAttr(el, name);
    if (!v) return null;
    try {
      return api.CFGetTypeID(v) === typeIds.string ? cfChars(v, max) || null : null;
    } finally {
      api.CFRelease(v);
    }
  };

  const readValue = (el: Ptr, max: number): string | null => {
    const v = copyAttr(el, 'AXValue');
    if (!v) return null;
    try {
      const t = api.CFGetTypeID(v);
      if (t === typeIds.string) return cfChars(v, max) || null;
      if (t === typeIds.number) {
        const out = [0];
        return api.CFNumberGetValue(v, kCFNumberDoubleType, out) ? String(out[0]) : null;
      }
      if (t === typeIds.boolean) return api.CFBooleanGetValue(v) ? 'true' : 'false';
      return null;
    } finally {
      api.CFRelease(v);
    }
  };

  /** Text of the label element a text field points to (AXTitleUIElement). */
  const readLabel = (el: Ptr, max: number): string | null => {
    const label = copyAttr(el, 'AXTitleUIElement');
    if (!label) return null;
    try {
      if (api.CFGetTypeID(label) !== typeIds.element) return null;
      return readString(label, 'AXValue', max) ?? readString(label, 'AXTitle', max);
    } finally {
      api.CFRelease(label);
    }
  };

  const named = (s: string | null) => s !== null && s.trim() !== '';

  /** Details of one element; reads stop as soon as a name is found (main picks title → description → label → placeholder). */
  const readInfo = (el: Ptr, role: string | null, subrole: string | null, fieldText: boolean): AxElementInfo => {
    const max = data.maxChars;
    const secure = role === 'AXSecureTextField' || subrole === 'AXSecureTextField';
    const textInput = role !== null && TEXT_INPUT.has(role);
    // Field text is only read when enabled, and never from a password field.
    const wantValue = !secure && (role === 'AXStaticText' || (fieldText && textInput));
    const title = readString(el, 'AXTitle', max);
    const description = named(title) ? null : readString(el, 'AXDescription', max);
    const label = textInput && !named(title) && !named(description) ? readLabel(el, max) : null;
    const placeholder = textInput && !named(title) && !named(description) && !named(label) ? readString(el, 'AXPlaceholderValue', max) : null;
    return {
      role,
      subrole,
      roleDescription: role !== null && KNOWN.has(role) ? null : readString(el, 'AXRoleDescription', 64),
      title,
      description,
      placeholder,
      label,
      value: wantValue ? readValue(el, max) : null,
      secure,
    };
  };

  const minimal = (role: string | null, subrole: string | null): AxElementInfo => ({
    role, subrole, roleDescription: null, title: null, description: null, placeholder: null, label: null, value: null,
    secure: role === 'AXSecureTextField' || subrole === 'AXSecureTextField',
  });
  const hasName = (i: AxElementInfo) => named(i.title) || named(i.description) || named(i.label) || named(i.placeholder);

  const prepared = new Set<number>();
  /** Chromium/Electron apps build their AX tree only when asked: AXManualAccessibility, once per pid. */
  const prepare = (pid: number): boolean => {
    if (!(pid > 0) || prepared.has(pid)) return false;
    if (prepared.size > 500) prepared.clear();
    prepared.add(pid);
    const app = api.AXUIElementCreateApplication(pid);
    if (!app) return false;
    try {
      api.AXUIElementSetAttributeValue(app, attrs.AXManualAccessibility as Ptr, api.kCFBooleanTrue);
    } finally {
      api.CFRelease(app);
    }
    return true;
  };

  const elementAt = (x: number, y: number): Ptr | null => {
    check();
    const out: (Ptr | null)[] = [null];
    const err = api.AXUIElementCopyElementAtPosition(systemWide as Ptr, x, y, out);
    if (err === kAXErrorAPIDisabled) throw Object.assign(new Error('Accessibility permission is off.'), { code: 'accessibility' });
    return err === kAXErrorSuccess && out[0] ? out[0] : null;
  };

  const hit = (x: number, y: number, fieldText: boolean): AxHitResult | null => {
    let el = elementAt(x, y);
    if (!el) return null;
    let pid: number | null = null;
    const nodes: { el: Ptr; role: string | null; subrole: string | null }[] = [];
    try {
      const pidOut = [0];
      if (api.AXUIElementGetPid(el, pidOut) === kAXErrorSuccess && (pidOut[0] ?? 0) > 0) pid = pidOut[0] ?? null;
      if (pid !== null && prepare(pid)) {
        const role = readString(el, 'AXRole', 64);
        if (role === null || COARSE.has(role)) {
          const again = elementAt(x, y);
          if (again) {
            api.CFRelease(el);
            el = again;
          }
        }
      }
      // Walk up by role only (2 calls per element) to the first real control, at most maxAncestors up.
      for (let depth = 0; el; depth++) {
        const node = { el, role: null as string | null, subrole: null as string | null };
        nodes.push(node); // owned by nodes from here on
        el = null;
        node.role = readString(node.el, 'AXRole', 64);
        node.subrole = readString(node.el, 'AXSubrole', 64);
        if (depth >= data.maxAncestors || (node.role !== null && (CONTROL.has(node.role) || STOP.has(node.role)))) break;
        el = copyAttr(node.el, 'AXParent');
        if (el && api.CFGetTypeID(el) !== typeIds.element) {
          api.CFRelease(el);
          el = null;
        }
      }
      // Details only where main can use them: the control, then the elements below it until one names it;
      // without a control, from the hit element up until something has a name.
      const chain = nodes.map((n) => minimal(n.role, n.subrole));
      const full = (i: number) => {
        const n = nodes[i] as (typeof nodes)[number];
        chain[i] = readInfo(n.el, n.role, n.subrole, fieldText);
        return chain[i] as AxElementInfo;
      };
      const ci = nodes.findIndex((n) => n.role !== null && CONTROL.has(n.role));
      if (ci >= 0) {
        if (!hasName(full(ci))) {
          for (let j = ci - 1; j >= 0; j--) {
            const below = full(j);
            if (hasName(below) || (below.role === 'AXStaticText' && named(below.value))) break;
          }
        }
      } else {
        for (let j = 0; j < nodes.length; j++) {
          const info = full(j);
          if (hasName(info) || (info.role === 'AXStaticText' && named(info.value))) break;
        }
      }
      return { pid, chain };
    } finally {
      for (const n of nodes) api.CFRelease(n.el);
      if (el) api.CFRelease(el);
    }
  };

  const release = () => {
    for (const s of Object.values(attrs)) api.CFRelease(s);
    for (const k of Object.keys(attrs)) delete attrs[k];
    if (systemWide) api.CFRelease(systemWide);
    systemWide = null;
  };

  port.on('message', (m: { type: string; id?: number; deadline?: number; x?: number; y?: number; fieldText?: boolean; pid?: number }) => {
    if (m.type === 'close') {
      release();
      port.close();
      return;
    }
    if (!systemWide) return;
    if (m.type === 'prepare') {
      try {
        deadline = Date.now() + 1000;
        if (typeof m.pid === 'number' && api.AXIsProcessTrusted()) prepare(m.pid);
      } catch {
        // a hint only
      }
      return;
    }
    if (m.type !== 'hit') return;
    const id = m.id ?? 0;
    deadline = m.deadline ?? Date.now() + 250;
    try {
      if (Date.now() > deadline) return port.postMessage({ type: 'result', id, ok: true, data: null });
      if (!api.AXIsProcessTrusted()) {
        return port.postMessage({ type: 'result', id, ok: false, code: 'accessibility', message: 'Clicked controls need the Accessibility permission.' });
      }
      port.postMessage({ type: 'result', id, ok: true, data: hit(m.x ?? 0, m.y ?? 0, m.fieldText === true) });
    } catch (err) {
      if (err instanceof Expired) return port.postMessage({ type: 'result', id, ok: true, data: null });
      const code = (err as { code?: unknown }).code === 'accessibility' ? 'accessibility' : 'control-native';
      port.postMessage({ type: 'result', id, ok: false, code, message: code === 'accessibility' ? 'Clicked controls need the Accessibility permission.' : `Accessibility hit test failed: ${String(err)}` });
    }
  });
}
