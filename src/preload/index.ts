// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The main window's preload (sandboxed): exposes the typed window.vl bridge from src/shared/api.ts.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { INVOKE_METHODS, type VLApi, type VLEvents } from '../shared/api.ts';

const api: Record<string, unknown> = {
  platform: process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux',
  // For a file the person dropped on the window: the page gets that file's path and nothing else.
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  on<K extends keyof VLEvents>(event: K, listener: (payload: VLEvents[K]) => void): () => void {
    const channel = `vl-event:${event}`;
    const handler = (_e: unknown, payload: VLEvents[K]) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
};
// Includes setWindowGlass. The renderer never gets access to BrowserWindow or the desktop.
for (const method of INVOKE_METHODS) {
  api[method] = async (...args: unknown[]) => {
    const r = (await ipcRenderer.invoke(`vl:${method}`, ...args)) as { ok: true; value: unknown } | { ok: false; message: string };
    if (!r.ok) throw new Error(r.message);
    return r.value;
  };
}

contextBridge.exposeInMainWorld('vl', api as unknown as VLApi);
