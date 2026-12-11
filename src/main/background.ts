// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Work that carries on with no window open: a recording, or processing. While any runs the computer doesn't sleep
// (the display still may), closing the last window leaves Lrny in the menu bar or tray (on Windows an idle
// app quits instead), quitting asks first, and a notification says when something finishes.
import { app, BrowserWindow, dialog, Notification, powerSaveBlocker } from 'electron';

import type { Route } from '../shared/routes.ts';

export class Background {
  private work = new Map<string, string>();
  private blocker: number | null = null;
  private quitConfirmed = false;
  private quitting = false;
  private onNotificationClick: (route: Route) => void;

  constructor(opts: { onNotificationClick: (route: Route) => void }) {
    this.onNotificationClick = opts.onNotificationClick;
    app.on('window-all-closed', () => {
      // macOS apps stay open with no windows; on Windows the tray holds the app only while work runs.
      if (process.platform !== 'darwin' && !this.busy()) app.quit();
    });
    app.on('before-quit', (event) => {
      if (this.quitConfirmed || !this.busy()) {
        this.quitting = true;
        return;
      }
      event.preventDefault();
      void this.confirmQuit();
    });
  }

  /** Marks work as running (label: what the quit dialog calls it) or, with null, as done. */
  set(key: string, label: string | null): void {
    if (label) this.work.set(key, label);
    else this.work.delete(key);
    const busy = this.busy();
    if (busy && this.blocker === null) this.blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!busy && this.blocker !== null) {
      powerSaveBlocker.stop(this.blocker);
      this.blocker = null;
    }
  }

  busy(): boolean {
    return this.work.size > 0;
  }

  isQuitting(): boolean {
    return this.quitting;
  }

  /** Shown only when Lrny isn't the app in front; clicking it opens the corresponding review or recording. */
  notify(title: string, body: string, route?: Route): void {
    if (!Notification.isSupported() || BrowserWindow.getFocusedWindow()) return;
    const n = new Notification({ title, body });
    if (route) n.on('click', () => this.onNotificationClick(route));
    n.show();
  }

  private async confirmQuit(): Promise<void> {
    const running = [...new Set(this.work.values())].join(' and ');
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: `Lrny is still ${running}.`,
      detail: 'If you quit now, a recording keeps what it has so far, and processing picks up from its last finished stage when you process it again.',
      buttons: ['Keep running', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return;
    this.quitConfirmed = true;
    app.quit();
  }
}
