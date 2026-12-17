// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Preload for the hidden recorder window: a narrow bridge for MediaRecorder chunks and status.
import { contextBridge, ipcRenderer } from 'electron';
import type { RecorderStart } from '../shared/recorder.ts';

contextBridge.exposeInMainWorld('vlRecorder', {
  onStart: (cb: (opts: RecorderStart) => void) => ipcRenderer.on('rec:start', (_e, opts: RecorderStart) => cb(opts)),
  onStop: (cb: () => void) => ipcRenderer.on('rec:stop', () => cb()),
  started: (mediaStartedAt: number, mimeType: string) => ipcRenderer.send('rec:started', { mediaStartedAt, mimeType }),
  chunk: (seq: number, data: ArrayBuffer) => ipcRenderer.invoke('rec:chunk', { seq, data: new Uint8Array(data) }),
  activity: (value: string) => ipcRenderer.send('rec:activity', value),
  signal: (value: string) => ipcRenderer.send('rec:signal', value),
  stopped: (lastSeq: number, issue: string | null) => ipcRenderer.send('rec:stopped', { lastSeq, issue }),
  warning: (message: string) => ipcRenderer.send('rec:warning', { message }),
  error: (message: string) => ipcRenderer.send('rec:error', { message }),
});
