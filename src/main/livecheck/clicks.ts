// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Real OS mouse clicks for the capture test, so the input hook and the control lookup see what a person's click gives
// them. Callers must first confirm that the target window is in front: these land on whatever is under the point.
import { nativeRequire } from '../../core/util/native.ts';

const LEFT_DOWN = 1;
const LEFT_UP = 2;
const LEFT_BUTTON = 0;
const HID_TAP = 0;

interface Point {
  x: number;
  y: number;
}

interface CoreGraphics {
  createEvent(source: null, type: number, at: Point, button: number): unknown;
  post(tap: number, event: unknown): void;
  warp(to: Point): number;
  release(ref: unknown): void;
}

let loaded: CoreGraphics | null = null;

function coreGraphics(): CoreGraphics {
  if (loaded) return loaded;
  const koffi = nativeRequire('koffi') as typeof import('koffi');
  const point = koffi.struct({ x: 'double', y: 'double' });
  const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  loaded = {
    createEvent: cg.func('CGEventCreateMouseEvent', 'void *', ['void *', 'uint32_t', point, 'uint32_t']),
    post: cg.func('CGEventPost', 'void', ['uint32_t', 'void *']),
    warp: cg.func('CGWarpMouseCursorPosition', 'int32_t', [point]),
    release: cf.func('CFRelease', 'void', ['void *']),
  };
  return loaded;
}

export function postClick(at: Point): void {
  const cg = coreGraphics();
  for (const type of [LEFT_DOWN, LEFT_UP]) {
    const event = cg.createEvent(null, type, at, LEFT_BUTTON);
    cg.post(HID_TAP, event);
    cg.release(event);
  }
}

export function movePointer(to: Point): void {
  coreGraphics().warp(to);
}
