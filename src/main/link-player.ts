// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Lrny's player: the window a link recording plays in. It is a plain sandboxed browser window with no preload
// and no way into the app, and its own persistent sign-ins (the "persist:links" partition, apart from the app's).
// Every page permission is refused, so a meeting page gets no microphone or camera, and links that would open other
// apps or download files stop here with a note. Recording captures this window's own picture and sound (see
// link-recording.ts), so nothing else on the screen or speakers gets in.
//
// Sound: the player has one switch, `silent`. It mutes the page itself and every pop-up it opens, from the moment a
// link opens until the player closes, whether or not a recording is running. A recording takes the page's sound
// before that mute, so the switch can be flipped while recording without touching the capture.
import { app, BrowserWindow, session as electronSession, type Session, type WebContents, type WebFrameMain } from 'electron';
import { ACCOUNT_SITE_NOTE, isAccountSite, isWebUrl, MEDIA_PAUSE, MEDIA_PROBE, mediaPlayScript, normalizeLink, pickMainMedia, type FrameMedia } from '../core/link.ts';
import type { LinkPage, PageMedia } from '../shared/api.ts';

export const LINK_PARTITION = 'persist:links';
export const PLAYER_TITLE = 'Lrny Player';
const SIZE = { width: 1280, height: 800 };
/** Chromium error for a load replaced by another (a redirect, a sign-in hop): not a failure. */
const ERR_ABORTED = -3;

const PAGE_PREFERENCES: Electron.WebPreferences = {
  partition: LINK_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  safeDialogs: true,
  // It must keep playing and painting while hidden.
  backgroundThrottling: false,
  autoplayPolicy: 'no-user-gesture-required',
};

let configured: Session | null = null;

/** The player's session, locked down once. */
function linkSession(onProblem: (message: string) => void): Session {
  const s = electronSession.fromPartition(LINK_PARTITION);
  if (configured === s) return s;
  configured = s;
  s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  s.setPermissionCheckHandler(() => false);
  // As in the app's own session: no spell-check dictionaries downloaded from Google (macOS uses its own).
  if (process.platform !== 'darwin') s.setSpellCheckerEnabled(false);
  // A page asking to share a screen gets nothing; only Lrny records.
  s.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  s.on('will-download', (event, item) => {
    event.preventDefault();
    onProblem(`The link downloads a file (${item.getFilename()}) instead of playing it. Download it in your browser, then use Import a video.`);
  });
  // Some sites turn away browsers that name themselves Electron; the player is Chromium, so it says just that.
  s.setUserAgent(app.userAgentFallback.replace(/\s(Electron|Lrny|VisualLearner)\/\S+/g, ''));
  return s;
}

function harden(contents: WebContents, onProblem: (message: string) => void, onPopup: (popup: BrowserWindow) => void): void {
  // Claude and ChatGPT account pages never load here, however the page gets to them: a link, a pop-up or a redirect.
  const refuseAccountSite = (url: string): boolean => {
    if (!isAccountSite(url)) return false;
    onProblem(ACCOUNT_SITE_NOTE);
    return true;
  };
  contents.setWindowOpenHandler(({ url }) =>
    // Sign-in pages open pop-ups; they stay in the player's session. Anything else is refused.
    !refuseAccountSite(url) && isWebUrl(url) ? { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, webPreferences: PAGE_PREFERENCES } } : { action: 'deny' },
  );
  contents.on('did-create-window', (child) => {
    onPopup(child);
    harden(child.webContents, onProblem, onPopup);
  });
  contents.on('will-redirect', (event, url) => {
    if (refuseAccountSite(url)) event.preventDefault();
  });
  contents.on('will-navigate', (event, url) => {
    if (refuseAccountSite(url)) return event.preventDefault();
    if (isWebUrl(url)) return;
    event.preventDefault();
    onProblem(`The page tried to open another app (${url.split(':')[0]}:). The player only shows web pages; look for a “continue in this browser” or “watch in browser” link.`);
  });
}

const toPageMedia = (m: FrameMedia | null): PageMedia | null => (m ? { durationSec: m.durationSec, positionSec: m.positionSec, paused: m.paused, ended: m.ended } : null);

export class LinkPlayer {
  private win: BrowserWindow | null = null;
  private problem: string | null = null;
  private media: PageMedia | null = null;
  /** Pop-ups the page opened (sign-in windows): they follow the same sound switch. */
  private popups = new Set<BrowserWindow>();
  /** The page's sound stays off the speakers. A recording hears it either way. */
  private silent = true;
  /** While a recording runs, closing the window hides it instead. */
  keepOpen = false;
  private onChange: (page: LinkPage) => void;
  private isQuitting: () => boolean;

  constructor(opts: { onChange: (page: LinkPage) => void; isQuitting: () => boolean }) {
    this.onChange = opts.onChange;
    this.isQuitting = opts.isQuitting;
  }

  page(): LinkPage {
    const w = this.live();
    const contents = w?.webContents;
    return {
      open: Boolean(w),
      visible: w?.isVisible() ?? false,
      url: contents?.getURL() || null,
      title: contents?.getTitle() || null,
      loading: contents?.isLoading() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      media: this.media,
      silent: this.silent,
      problem: this.problem,
    };
  }

  /** Loads a link and shows the player, so the person can sign in or find the video. */
  async open(input: string): Promise<LinkPage> {
    const url = normalizeLink(input);
    const w = this.live() ?? this.create();
    this.problem = null;
    this.media = null;
    // Every new page starts silent, whatever the last one was set to.
    this.silent = true;
    this.applySound();
    this.show();
    await w.loadURL(url).catch(() => undefined); // failures arrive as did-fail-load
    await this.refresh();
    return this.page();
  }

  show(): void {
    const w = this.live();
    if (!w) return;
    w.show();
    w.focus();
    this.changed();
  }

  isSilent(): boolean {
    return this.silent;
  }

  /** Turns the page's sound on the speakers off or on. Safe at any time, also in the middle of a recording. */
  setSilent(silent: boolean): void {
    this.silent = silent;
    this.applySound();
    this.changed();
  }

  /**
   * Puts every page of the player back in line with the switch. The player calls it every second on its own timer
   * for as long as its window exists: silence must not depend on nothing having changed since it was set, nor on a
   * recording's checks getting their turn.
   */
  applySound(): void {
    for (const w of [this.live(), ...this.popups]) {
      if (!w || w.isDestroyed()) continue;
      if (w.webContents.isAudioMuted() !== this.silent) w.webContents.setAudioMuted(this.silent);
    }
  }

  hide(): void {
    this.live()?.hide();
    this.changed();
  }

  back(): void {
    const contents = this.live()?.webContents;
    if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
  }

  reload(): void {
    this.problem = null;
    this.live()?.webContents.reload();
  }

  close(): void {
    this.keepOpen = false;
    this.silent = true;
    this.live()?.destroy();
    this.win = null;
    this.media = null;
    this.changed();
  }

  /** The frame a recording captures: the whole page, as it renders. */
  frame(): WebFrameMain {
    const w = this.live();
    if (!w) throw new Error('The player is closed. Open the link again.');
    return w.webContents.mainFrame;
  }

  /** Finds the page's main video (the largest, in any frame) and remembers where it is. */
  async refresh(): Promise<PageMedia | null> {
    this.media = toPageMedia((await this.mainMedia())?.media ?? null);
    this.changed();
    return this.media;
  }

  /** Plays the main video; returns why it couldn't, or null. `loud` (full page volume, for the recording) is only for a silent player. */
  async play(o: { fromStart: boolean; loud: boolean }): Promise<string | null> {
    const main = await this.mainMedia();
    if (!main) return 'No video was found on the page, so Lrny records whatever it shows. Show the player to press play yourself.';
    const failed = (await main.frame.executeJavaScript(mediaPlayScript(o), true)) as string | null;
    return failed ? `The video didn’t start (${failed}). Show the player and press play.` : null;
  }

  /** Pauses everything on the page and goes back to silent: a recording that stopped leaves nothing playing or audible. */
  async pause(): Promise<void> {
    const w = this.live();
    if (!w) return;
    this.silent = true;
    this.applySound();
    await Promise.all(this.frames().map((f) => f.executeJavaScript(MEDIA_PAUSE).catch(() => false)));
    await this.refresh().catch(() => null);
  }

  async clearSignIns(): Promise<void> {
    const s = linkSession((m) => this.report(m));
    await s.clearStorageData();
    await s.clearCache();
    await s.clearAuthCache();
  }

  private frames(): WebFrameMain[] {
    const w = this.live();
    return w ? w.webContents.mainFrame.framesInSubtree.filter((f) => !f.detached) : [];
  }

  private async mainMedia(): Promise<{ frame: WebFrameMain; media: FrameMedia } | null> {
    const probed = await Promise.all(
      this.frames().map(async (frame) => ({ frame, media: ((await frame.executeJavaScript(MEDIA_PROBE).catch(() => null)) as FrameMedia | null) ?? null })),
    );
    return pickMainMedia(probed);
  }

  private live(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  private report(message: string): void {
    this.problem = message;
    this.changed();
  }

  private changed(): void {
    this.onChange(this.page());
  }

  private create(): BrowserWindow {
    linkSession((m) => this.report(m));
    const win = new BrowserWindow({ ...SIZE, title: PLAYER_TITLE, show: false, webPreferences: PAGE_PREFERENCES });
    this.win = win;
    const contents = win.webContents;
    contents.setAudioMuted(this.silent);
    const guard = setInterval(() => this.applySound(), 1000);
    win.once('closed', () => clearInterval(guard));
    harden(
      contents,
      (m) => this.report(m),
      (popup) => {
        this.popups.add(popup);
        popup.webContents.setAudioMuted(this.silent);
        popup.on('closed', () => this.popups.delete(popup));
      },
    );
    // The title says whose window it is, and keeps the player out of the screen and window sources.
    win.on('page-title-updated', (event, title) => {
      event.preventDefault();
      win.setTitle(title ? `${PLAYER_TITLE} — ${title}` : PLAYER_TITLE);
      this.changed();
    });
    contents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) this.report(`The page didn’t load (${description}). Check the link and your connection, then press Reload.`);
    });
    contents.on('will-navigate', event => {
      if (!this.keepOpen) return;
      event.preventDefault();
      this.report('A new page tried to open during recording. Check the page and confirm consent again.');
    });
    contents.on('did-start-loading', () => this.changed());
    contents.on('did-stop-loading', () => void this.refresh().catch(() => null));
    win.on('show', () => this.changed());
    win.on('hide', () => this.changed());
    win.on('close', (event) => {
      if (!this.keepOpen || this.isQuitting()) return;
      // Closing the player mid-recording only puts it away; Stop recording ends it.
      event.preventDefault();
      win.hide();
    });
    win.on('closed', () => {
      this.win = null;
      this.media = null;
      for (const p of this.popups) if (!p.isDestroyed()) p.destroy();
      this.popups.clear();
      this.changed();
    });
    return win;
  }
}
