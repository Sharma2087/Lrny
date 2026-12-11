// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The recording pill's window: small, frameless, above other windows, and never the app in front. Its page is
// sandboxed with its own narrow preload (src/preload/hud.ts): it receives a state and can send one of HUD_ACTIONS.
import { BrowserWindow, ipcMain, screen, type NativeImage } from 'electron';
import { join } from 'node:path';
import { isHudAction, type HudAction, type HudState } from '../shared/hud.ts';

export const hudFiles = (distDir: string) => ({ html: join(distDir, 'hud', 'index.html'), preload: join(distDir, 'preload-hud.cjs') });

const SIZE: Record<HudState['kind'], { width: number; height: number }> = { link: { width: 430, height: 64 }, window: { width: 230, height: 64 } };
const MARGIN = 28;

export class RecordingHud {
  private win: BrowserWindow | null = null;
  private kind: HudState['kind'] | null = null;
  private ready = false;
  private last: HudState | null = null;
  /** Where the person dragged it; kept while the app runs. */
  private position: { x: number; y: number } | null = null;
  private files: { html: string; preload: string };
  private onAction: (action: HudAction) => void;
  private enabled: () => boolean;
  private headless: boolean;

  constructor(opts: { files: { html: string; preload: string }; onAction: (action: HudAction) => void; enabled: () => boolean; headless: boolean }) {
    this.files = opts.files;
    this.onAction = opts.onAction;
    this.enabled = opts.enabled;
    this.headless = opts.headless;
    ipcMain.on('hud:ready', (e) => {
      if (!this.isOurs(e.sender)) return;
      this.ready = true;
      if (this.last) e.sender.send('hud:state', this.last);
    });
    ipcMain.on('hud:act', (e, action: unknown) => {
      if (this.isOurs(e.sender) && isHudAction(action)) this.onAction(action);
    });
  }

  /** Shows, updates or (with null) removes the pill. */
  update(state: HudState | null): void {
    if (!state || !this.enabled()) return this.close();
    if (this.win && this.kind !== state.kind) this.close();
    this.last = state;
    const win = this.live() ?? this.create(state.kind);
    if (this.ready) win.webContents.send('hud:state', state);
  }

  close(): void {
    const w = this.live();
    this.win = null;
    this.kind = null;
    this.ready = false;
    this.last = null;
    w?.destroy();
  }

  /**
   * For the self-check: draws the pill with `state`, presses its sound, marker and stop buttons, and returns the
   * picture and what the buttons asked for. Nothing is acted on: the actions are only collected.
   */
  async selfTest(state: HudState): Promise<{ image: NativeImage; actions: HudAction[] }> {
    const act = this.onAction;
    const actions: HudAction[] = [];
    this.onAction = (a) => actions.push(a);
    try {
      this.update(state);
      const win = this.live();
      if (!win) throw new Error('The recording pill is turned off in Settings.');
      for (let i = 0; i < 50 && !this.ready; i++) await new Promise((r) => setTimeout(r, 100));
      if (!this.ready) throw new Error('The recording pill did not load.');
      await new Promise((r) => setTimeout(r, 300));
      const image = await win.webContents.capturePage();
      await win.webContents.executeJavaScript("for (const b of ['button.sound', 'button.marker', 'button.stop']) document.querySelector(b)?.click(); true");
      await new Promise((r) => setTimeout(r, 250));
      return { image, actions };
    } finally {
      this.onAction = act;
      this.close();
    }
  }

  private isOurs(sender: Electron.WebContents): boolean {
    const w = this.live();
    return Boolean(w) && sender === w?.webContents;
  }

  private live(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  private create(kind: HudState['kind']): BrowserWindow {
    const size = SIZE[kind];
    const area = screen.getPrimaryDisplay().workArea;
    const at = this.position ?? { x: Math.round(area.x + (area.width - size.width) / 2), y: area.y + area.height - size.height - MARGIN };
    const win = new BrowserWindow({
      ...size,
      ...at,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: 'Lrny recording',
      // Never the focused window: using it doesn't take the keyboard from the app in front, and notifications (shown
      // only when no Lrny window has the focus) still appear.
      focusable: false,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      webPreferences: { preload: this.files.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, ...(this.headless ? { offscreen: true } : {}) },
    });
    this.win = win;
    this.kind = kind;
    this.ready = false;
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Other screen recorders skip it where the system allows.
    win.setContentProtection(true);
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('moved', () => {
      const [x, y] = win.getPosition();
      if (x !== undefined && y !== undefined) this.position = { x, y };
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.kind = null;
        this.ready = false;
      }
    });
    void win.loadFile(this.files.html);
    if (!this.headless) win.once('ready-to-show', () => win.showInactive());
    return win;
  }
}
