// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// uiohook-napi adapter. On macOS it checks the Accessibility permission first: libuiohook would otherwise show
// the system permission dialog in the middle of a recording and then fail anyway.
import { nativeRequire } from '../../core/util/native.ts';
import { accessibilityTrusted } from './control.ts';
import { CaptureError, FIX, type InputHandlers, type InputHook, type MouseButton, type MouseInput } from './types.ts';

type Uiohook = typeof import('uiohook-napi');
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- uiohook listeners take different event shapes
type Listener = (e: any) => void;

export interface UiohookInputOptions {
  platform?: NodeJS.Platform;
  /** Defaults to AXIsProcessTrusted() on macOS. */
  trusted?: () => boolean;
  load?: () => Uiohook;
}

const WHEEL_VERTICAL = 3;

export function mapButton(button: unknown): MouseButton | null {
  return button === 1 ? 'left' : button === 2 ? 'right' : button === 3 ? 'middle' : null;
}

export function createUiohookInput(options: UiohookInputOptions = {}): InputHook {
  const platform = options.platform ?? process.platform;
  const trusted = options.trusted ?? (() => accessibilityTrusted(platform));
  const load = options.load ?? (() => nativeRequire('uiohook-napi') as Uiohook);
  let hook: Uiohook['uIOhook'] | null = null;
  let listeners: [string, Listener][] = [];

  const detach = () => {
    for (const [event, fn] of listeners) hook?.removeListener(event, fn);
    listeners = [];
  };

  return {
    start(h: InputHandlers) {
      if (platform === 'darwin' && !trusted()) {
        throw new CaptureError('accessibility', 'Clicks and shortcuts are not being recorded: Lrny needs the Accessibility permission.', FIX.accessibility);
      }
      try {
        hook = load().uIOhook;
      } catch (err) {
        throw new CaptureError('input-hook', `Clicks and shortcuts are not being recorded: the input hook did not load (${String(err)}).`, FIX.reinstall);
      }
      const mouse = (e: { button: unknown; x: number; y: number; clicks: number }): MouseInput => ({ button: mapButton(e.button), x: e.x, y: e.y, clicks: e.clicks });
      const on = (event: string, fn: Listener) => {
        listeners.push([event, fn]);
        hook?.on(event as 'input', fn as never);
      };
      on('mousedown', ((e: Parameters<typeof mouse>[0]) => h.mouseDown(mouse(e))) as Listener);
      on('mouseup', ((e: Parameters<typeof mouse>[0]) => h.mouseUp(mouse(e))) as Listener);
      on('keydown', ((e: { keycode: number; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) =>
        h.keyDown({ keycode: e.keycode, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })) as Listener);
      on('wheel', ((e: { x: number; y: number; amount: number; rotation: number; direction: number }) => {
        const delta = e.rotation * (e.amount > 0 ? e.amount : 1);
        h.wheel(e.direction === WHEEL_VERTICAL ? { x: e.x, y: e.y, dx: 0, dy: delta } : { x: e.x, y: e.y, dx: delta, dy: 0 });
      }) as Listener);
      try {
        hook.start();
      } catch (err) {
        detach();
        const msg = err instanceof Error ? err.message : String(err);
        if (/AXAPI|assistive/i.test(msg)) throw new CaptureError('accessibility', 'Clicks and shortcuts are not being recorded: Lrny needs the Accessibility permission.', FIX.accessibility);
        throw new CaptureError('input-hook', `Clicks and shortcuts are not being recorded: the input hook did not start (${msg}).`, FIX.reinstall);
      }
    },
    stop() {
      try {
        hook?.stop();
      } finally {
        detach();
      }
    },
  };
}
