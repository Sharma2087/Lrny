// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { policySources } from '../shared/policy-sources.ts';
import { app, BrowserWindow, shell } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let guide: BrowserWindow | null = null;

// Open only the PDF shipped with this installation. This viewer gets no app bridge or user profile.
export async function openUserGuide(headless: boolean): Promise<void> {
  if (guide && !guide.isDestroyed()) {
    if (!headless) { guide.show(); guide.focus(); }
    return;
  }
  const file = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'docs'), 'Lrny-User-Guide.pdf');
  const url = pathToFileURL(file).href;
  const win = new BrowserWindow({
    title: 'Lrny User Guide', width: 1050, height: 800, show: false, autoHideMenuBar: true,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, plugins: true, partition: 'visuallearner-guide' },
  });
  guide = win;
  win.on('closed', () => { if (guide === win) guide = null; });
  const openReference = (next: string) => {
    if (Object.values(policySources).includes(next)) void shell.openExternal(next);
  };
  win.webContents.setWindowOpenHandler(({url: next}) => {
    openReference(next);
    return {action: 'deny'};
  });
  win.webContents.on('will-navigate', (event, next) => {
    if (next.split('#')[0] === url) return;
    event.preventDefault();
    openReference(next);
  });
  try {
    await win.loadFile(file);
    if (!headless && !win.isDestroyed()) win.show();
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  }
}
