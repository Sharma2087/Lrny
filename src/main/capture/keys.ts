// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-FileCopyrightText: 2020 Alexander Drozdov
// SPDX-License-Identifier: MIT

// uiohook keycodes → shortcut names. Plain typing is only classified as "a character", never translated to one.
import type { KeyInput } from './types.ts';

// libuiohook virtual keycodes (US-layout key positions), copied from uiohook-napi's UiohookKey table so this
// module never loads the native addon.
const NAMED: Record<number, string> = {
  0x000e: 'Backspace',
  0x000f: 'Tab',
  0x001c: 'Enter',
  0x0001: 'Esc',
  0x0e49: 'PageUp',
  0x0e51: 'PageDown',
  0x0e4f: 'End',
  0x0e47: 'Home',
  0xe04b: 'Left',
  0xe048: 'Up',
  0xe04d: 'Right',
  0xe050: 'Down',
  0x0e52: 'Insert',
  0x0e53: 'Delete',
  0x0e37: 'PrintScreen',
  0x0e1c: 'Enter', // numpad Enter
  0xee4f: 'End',
  0xee50: 'Down',
  0xee51: 'PageDown',
  0xee4b: 'Left',
  0xee4d: 'Right',
  0xee47: 'Home',
  0xee48: 'Up',
  0xee49: 'PageUp',
  0xee52: 'Insert',
  0xee53: 'Delete',
};

/** Keys that type a character (letters, digits, punctuation, space, numpad digits/operators). */
const PRINTABLE: Record<number, string> = {
  0x000b: '0', 0x0002: '1', 0x0003: '2', 0x0004: '3', 0x0005: '4', 0x0006: '5', 0x0007: '6', 0x0008: '7', 0x0009: '8', 0x000a: '9',
  0x001e: 'A', 0x0030: 'B', 0x002e: 'C', 0x0020: 'D', 0x0012: 'E', 0x0021: 'F', 0x0022: 'G', 0x0023: 'H', 0x0017: 'I',
  0x0024: 'J', 0x0025: 'K', 0x0026: 'L', 0x0032: 'M', 0x0031: 'N', 0x0018: 'O', 0x0019: 'P', 0x0010: 'Q', 0x0013: 'R',
  0x001f: 'S', 0x0014: 'T', 0x0016: 'U', 0x002f: 'V', 0x0011: 'W', 0x002d: 'X', 0x0015: 'Y', 0x002c: 'Z',
  0x0027: ';', 0x000d: '=', 0x0033: ',', 0x000c: '-', 0x0034: '.', 0x0035: '/', 0x0029: '`', 0x001a: '[', 0x002b: '\\',
  0x001b: ']', 0x0028: "'", 0x0039: 'Space',
  0x0052: 'Num0', 0x004f: 'Num1', 0x0050: 'Num2', 0x0051: 'Num3', 0x004b: 'Num4', 0x004c: 'Num5', 0x004d: 'Num6',
  0x0047: 'Num7', 0x0048: 'Num8', 0x0049: 'Num9', 0x0037: 'Num*', 0x004e: 'Num+', 0x004a: 'Num-', 0x0053: 'Num.', 0x0e35: 'Num/',
};

const FKEYS: Record<number, string> = {
  0x003b: 'F1', 0x003c: 'F2', 0x003d: 'F3', 0x003e: 'F4', 0x003f: 'F5', 0x0040: 'F6', 0x0041: 'F7', 0x0042: 'F8',
  0x0043: 'F9', 0x0044: 'F10', 0x0057: 'F11', 0x0058: 'F12', 0x005b: 'F13', 0x005c: 'F14', 0x005d: 'F15', 0x0063: 'F16',
  0x0064: 'F17', 0x0065: 'F18', 0x0066: 'F19', 0x0067: 'F20', 0x0068: 'F21', 0x0069: 'F22', 0x006a: 'F23', 0x006b: 'F24',
};

/** Modifier and lock keys: pressing them alone records nothing. */
const MODIFIERS = new Set([0x001d, 0x0e1d, 0x0038, 0x0e38, 0x002a, 0x0036, 0x0e5b, 0x0e5c, 0x003a, 0x0045, 0x0046]);

export type KeyAction = { kind: 'shortcut'; combo: string } | { kind: 'char' } | { kind: 'ignore' };

export function metaName(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? 'Cmd' : platform === 'win32' ? 'Win' : 'Super';
}

/** The name a shortcut uses for a key ("S", "Enter", "F5"), or null for unknown/modifier keys. */
export function keyName(keycode: number): string | null {
  if (MODIFIERS.has(keycode)) return null;
  return PRINTABLE[keycode] ?? NAMED[keycode] ?? FKEYS[keycode] ?? null;
}

export function isPrintable(keycode: number): boolean {
  return keycode in PRINTABLE;
}

/**
 * Shortcuts only while Cmd/Ctrl/Alt/Win is held. Everything else that types a character is "a character".
 * Option+key on macOS and AltGr (Ctrl+Alt) on Windows type characters in many layouts, so they count as typing.
 */
export function keyAction(e: KeyInput, platform: NodeJS.Platform): KeyAction {
  if (MODIFIERS.has(e.keycode)) return { kind: 'ignore' };
  const printable = isPrintable(e.keycode);
  if (!e.meta && !e.ctrl && !e.alt) return printable ? { kind: 'char' } : { kind: 'ignore' };
  if (printable && platform === 'darwin' && e.alt && !e.meta && !e.ctrl) return { kind: 'char' };
  if (printable && platform === 'win32' && e.alt && e.ctrl && !e.meta) return { kind: 'char' };
  const name = keyName(e.keycode);
  if (!name) return { kind: 'ignore' };
  const parts: string[] = [];
  if (e.meta) parts.push(metaName(platform));
  if (e.ctrl) parts.push('Ctrl');
  if (e.alt) parts.push('Alt');
  if (e.shift) parts.push('Shift');
  parts.push(name);
  return { kind: 'shortcut', combo: parts.join('+') };
}

/** Keycode for a shortcut key name — for tests and fakes. */
export function keycodeOf(name: string): number {
  const upper = name.length === 1 ? name.toUpperCase() : name;
  for (const table of [PRINTABLE, NAMED, FKEYS]) {
    for (const [code, n] of Object.entries(table)) if (n === upper) return Number(code);
  }
  if (name === ' ') return 0x0039;
  throw new Error(`Unknown key: ${name}`);
}

export const MODIFIER_KEYCODES = { ctrl: 0x001d, alt: 0x0038, shift: 0x002a, meta: 0x0e5b } as const;
