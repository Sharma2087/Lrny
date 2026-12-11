// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { BrowserWindow, globalShortcut, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { dataDir } from '../core/paths.ts';
import { readJsonIfExists, writeJson } from '../core/util/fs.ts';
import { desktopSpot, isPlacement, readerLayout, readReaderPreferences, type ReaderPlacement, type ReaderRect } from '../shared/reader-placement.ts';
import { validScript, type PrompterScript } from '../shared/teleprompter.ts';

const NEXT = 'CommandOrControl+Alt+Right';

function setReaderLevel(win: BrowserWindow, atCameraEdge: boolean): void {
  // Cover the menu bar where the black panel meets the housing. Detached windows use the normal floating level.
  win.setAlwaysOnTop(true, atCameraEdge ? 'status' : 'floating', atCameraEdge ? 1 : 0);
  if (process.platform === 'darwin') win.setHasShadow(!atCameraEdge);
}

export class Teleprompter {
  private window: BrowserWindow | null = null;
  private script: PrompterScript | null = null;
  private registered = false;
  private loading: Promise<void> | null = null;
  private dist: string;
  private headless: boolean;

  private prefs = readReaderPreferences(null);
  private file = join(dataDir(), 'teleprompter-window.json');
  private ready: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private applied: ReaderRect | null = null;
  private cameraInset = 0;
  private arranging = false;
  private owner: BrowserWindow | null = null;
  private changed: (placement: ReaderPlacement) => void;

  constructor(dist: string, headless: boolean, changed: (placement: ReaderPlacement) => void) {
    this.changed = changed;
    this.ready = readJsonIfExists(this.file).then(data => { this.prefs = readReaderPreferences(data); });
    this.dist = dist;
    this.headless = headless;
    ipcMain.on('prompter:ready', e => {
      if (e.sender === this.window?.webContents && e.senderFrame === e.sender.mainFrame && this.script) {
        e.sender.send('prompter:placement', this.prefs.placement, this.cameraInset);
        e.sender.send('prompter:script', this.script);
      }
    });
    ipcMain.on('prompter:set-placement', (e, mode: unknown) => {
      if (e.sender === this.window?.webContents && e.senderFrame === e.sender.mainFrame && isPlacement(mode)) {
        void this.placement(mode).catch(() => console.warn('Could not save the teleprompter position.'));
      }
    });
  }

  private save(): Promise<void> {
    const snapshot = { ...this.prefs };
    const next = this.writes.then(() => writeJson(this.file, snapshot));
    this.writes = next.catch(() => {});
    return next;
  }

  private rememberDesktop(): boolean {
    const win = this.window;
    if (this.arranging || !win || win.isDestroyed() || this.prefs.placement !== 'desktop') return false;
    const rect = win.getBounds();
    const last = this.applied;
    if (this.prefs.desktop && last && last.x === rect.x && last.y === rect.y && last.width === rect.width && last.height === rect.height) return false;
    this.prefs.desktop = desktopSpot(rect, screen.getDisplayMatching(rect));
    this.applied = rect;
    return true;
  }

  private layout() {
    const display = this.owner && !this.owner.isDestroyed() ? screen.getDisplayMatching(this.owner.getBounds()) : screen.getPrimaryDisplay();
    return readerLayout(this.prefs, screen.getAllDisplays(), display, process.platform === 'darwin');
  }

  private positionWindow = () => {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const camera = this.prefs.placement === 'camera';
    // Changing native window constraints can emit intermediate move and resize events.
    this.arranging = true;
    try {
      const { bounds, cameraInset, atCameraEdge } = this.layout();
      this.applied = bounds;
      this.cameraInset = cameraInset;
      setReaderLevel(win, atCameraEdge);
      win.setResizable(!camera);
      if (process.platform !== 'linux') win.setMovable(!camera);
      win.setBounds(this.applied);
    } finally {
      this.arranging = false;
    }
    win.webContents.send('prompter:placement', this.prefs.placement, this.cameraInset);
  };

  async placement(mode?: ReaderPlacement): Promise<ReaderPlacement> {
    await this.ready;
    if (mode === undefined || this.prefs.placement === mode) return this.prefs.placement;
    if (!isPlacement(mode)) throw new Error('Choose Below camera or On the desktop.');
    this.rememberDesktop();
    if (mode === 'desktop' && !this.prefs.desktop && this.window) {
      // On the first detach, leave the reader under the pointer, ready to drag.
      const rect = this.window.getBounds();
      const body = { ...rect, y: rect.y + this.cameraInset, height: rect.height - this.cameraInset };
      this.prefs.desktop = desktopSpot(body, screen.getDisplayMatching(rect));
    }
    this.prefs.placement = mode;
    this.positionWindow();
    this.changed(mode);
    await this.save();
    return this.prefs.placement;
  }

  async open(input: PrompterScript, owner: BrowserWindow | null): Promise<boolean> {
    if (!validScript(input)) throw new Error('Enter a script and choose a reading speed from 60 to 300 words per minute.');
    await this.ready;
    const last = this.script;
    this.script = { ...input };
    const window = this.window ?? this.create(owner);
    try {
      await this.loading;
      if (window.isDestroyed() || this.window !== window) return false;
      if (last && (last.text !== input.text || last.mode !== input.mode || last.wpm !== input.wpm)) {
        window.webContents.send('prompter:script', this.script);
      }
      if (!this.script.meetingShortcut) this.removeShortcut();
      else if (!this.registered && !this.headless) {
        try { this.registered = globalShortcut.register(NEXT, () => this.window?.webContents.send('prompter:next')); }
        catch { this.registered = false; } // Keep the reader usable when the OS reserves the shortcut.
      }
      if (!this.headless) window.show();
      return this.registered;
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  }

  private removeShortcut(): void {
    if (this.registered) globalShortcut.unregister(NEXT);
    this.registered = false;
  }

  private create(owner: BrowserWindow | null): BrowserWindow {
    this.owner = owner;
    const { bounds, cameraInset, atCameraEdge } = this.layout();
    this.cameraInset = cameraInset;
    this.applied = bounds;
    const desktop = this.prefs.placement === 'desktop';
    const win = new BrowserWindow({
      title: 'Lrny Teleprompter', ...bounds, minWidth: 330, minHeight: 166,
      movable: desktop, resizable: desktop,
      show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
      backgroundColor: '#000000', autoHideMenuBar: true,
      ...(process.platform === 'darwin' && {
        // Allow the frameless panel to cover the menu-bar strip rather than being pushed down by AppKit.
        enableLargerThanScreen: true, roundedCorners: false, transparent: true,
        backgroundColor: '#00000000',
      }),
      webPreferences: {
        preload: join(this.dist, 'preload-prompter.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, partition: 'visuallearner-prompter', backgroundThrottling: false, spellcheck: false,
      },
    });
    this.window = win;
    setReaderLevel(win, atCameraEdge);
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    if (process.platform === 'darwin' || process.platform === 'win32') win.setContentProtection(true);
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.once('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
    const closeWithOwner = () => { if (!win.isDestroyed()) win.destroy(); };
    owner?.once('closed', closeWithOwner);
    // Track the last drag in memory immediately. A move can fire for every pixel on macOS.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(pending);
      pending = undefined;
      void this.save().catch(() => console.warn('Could not save the teleprompter position.'));
    };
    const moved = () => {
      if (!this.rememberDesktop()) return;
      clearTimeout(pending);
      pending = setTimeout(flush, 250);
    };
    win.on('move', moved);
    win.on('resize', moved);
    win.on('close', () => { if (this.rememberDesktop() || pending) flush(); });
    screen.on('display-removed', this.positionWindow);
    screen.on('display-added', this.positionWindow);
    screen.on('display-metrics-changed', this.positionWindow);
    win.on('closed', () => {
      if (pending) flush();
      screen.off('display-removed', this.positionWindow);
      screen.off('display-added', this.positionWindow);
      screen.off('display-metrics-changed', this.positionWindow);
      this.owner = null;
      this.applied = null;
      owner?.off('closed', closeWithOwner);
      if (this.window !== win) return;
      this.removeShortcut();
      this.window = null;
      this.script = null;
      this.loading = null;
    });
    this.loading = win.loadFile(join(this.dist, 'renderer', 'teleprompter.html'));
    return win;
  }
}
