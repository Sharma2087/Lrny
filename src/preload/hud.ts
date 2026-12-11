// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Preload for the recording pill: it can receive its state and send one of a fixed list of actions. Nothing else.
import { contextBridge, ipcRenderer } from 'electron';
import type { HudAction, HudState } from '../shared/hud.ts';

contextBridge.exposeInMainWorld('vlHud', {
  onState: (cb: (state: HudState) => void) => ipcRenderer.on('hud:state', (_e, state: HudState) => cb(state)),
  ready: () => ipcRenderer.send('hud:ready'),
  act: (action: HudAction) => ipcRenderer.send('hud:act', action),
});
