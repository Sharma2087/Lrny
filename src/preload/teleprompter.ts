// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { contextBridge, ipcRenderer } from 'electron';
import type { ReaderPlacement } from '../shared/reader-placement.ts';
import type { PrompterScript } from '../shared/teleprompter.ts';

contextBridge.exposeInMainWorld('vlPrompter', {
  setPlacement: (mode: ReaderPlacement) => ipcRenderer.send('prompter:set-placement', mode),
  listen: (onScript: (script: PrompterScript) => void, next: () => void, placement: (mode: ReaderPlacement, cameraInset: number) => void) => {
    ipcRenderer.on('prompter:placement', (_event, mode: ReaderPlacement, cameraInset: number) => placement(mode, cameraInset));
    ipcRenderer.on('prompter:script', (_event, script: PrompterScript) => onScript(script));
    ipcRenderer.on('prompter:next', () => next());
    ipcRenderer.send('prompter:ready');
  },
});
