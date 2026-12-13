// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Link recordings: what a pasted link may be, and how the page's main video is found and driven. The scripts here run
// inside the page (every frame), so they only read and return plain values.

/** Recheck immediately before taking the player frame, including after asynchronous setup. */
export function assertConfirmedPage(page: { open: boolean; url: string | null; problem: string | null; loading: boolean }, confirmedUrl: string) {
  if (!page.open || !page.url) throw new Error('Open a link first, then start recording.');
  if (!confirmedUrl || page.url !== confirmedUrl || page.loading || page.problem) {
    throw new Error('The player changed or is still loading. Check the open page and confirm consent again.');
  }
  return page.url;
}

/** A link the player may open: http(s) only. A bare host like `teams.microsoft.com/…` gets https://. */
export function normalizeLink(input: string): string {
  const text = input.trim();
  if (!text) throw new Error('Paste a link first.');
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`“${text}” isn’t a link Lrny can open. Copy the full address from your browser’s address bar.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Lrny opens web links only (https://…), not ${url.protocol} links. For a file on this computer, use Import a video.`);
  }
  if (!url.hostname) throw new Error(`“${text}” has no site in it. Copy the full address from your browser’s address bar.`);
  if (isAccountSite(url.href)) throw new Error(ACCOUNT_SITE_NOTE);
  return url.href;
}

/**
 * Where a Claude or ChatGPT account signs in. The player keeps its sign-ins in its own browser profile. Anthropic bars
 * other applications from storing Claude.ai sessions, and the same care is taken for ChatGPT, so the player never
 * opens these sites or their subdomains.
 */
const ACCOUNT_HOSTS = ['claude.ai', 'platform.claude.com', 'console.anthropic.com', 'chatgpt.com', 'chat.openai.com', 'auth.openai.com', 'platform.openai.com'];

export const ACCOUNT_SITE_NOTE = 'The player doesn’t open Claude or ChatGPT account pages, so Lrny never holds those sign-ins. Open that page in your own browser.';

export function isAccountSite(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
  return ACCOUNT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Only web pages (and the blank page some sign-in pop-ups start from) may load in the player. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || url === 'about:blank';
}

export function linkHost(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** The main video of one frame, as MEDIA_PROBE reports it. */
export interface FrameMedia {
  /** On-screen size in CSS pixels; the largest video on the page is its main one. */
  area: number;
  /** null while unknown, and for live streams (a meeting). */
  durationSec: number | null;
  positionSec: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
}

export function pickMainMedia<T extends { media: FrameMedia | null }>(frames: readonly T[]): (T & { media: FrameMedia }) | null {
  let best: (T & { media: FrameMedia }) | null = null;
  for (const f of frames) if (f.media && (!best || f.media.area > best.media.area)) best = f as T & { media: FrameMedia };
  return best;
}

/** The video a page is playing has finished. Some players pause a hair before the end instead of reporting ended. */
export function mediaFinished(m: Pick<FrameMedia, 'durationSec' | 'positionSec' | 'paused' | 'ended'>): boolean {
  return m.ended || (m.durationSec !== null && m.paused && m.positionSec >= m.durationSec - 0.5);
}

const LARGEST_VIDEO = `(() => {
  let best = null;
  for (const v of document.querySelectorAll('video')) {
    const r = v.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > 0 && (!best || area > best.area)) best = { v, area };
  }
  return best;
})()`;

/** Evaluates to FrameMedia | null in a frame. */
export const MEDIA_PROBE = `(() => {
  const best = ${LARGEST_VIDEO};
  if (!best) return null;
  const v = best.v;
  return { area: best.area, durationSec: Number.isFinite(v.duration) ? v.duration : null, positionSec: v.currentTime, paused: v.paused, ended: v.ended, muted: v.muted };
})()`;

/**
 * Plays the frame's main video and evaluates to null, or to why it couldn't. `loud` turns the page's own volume up,
 * which is only safe while the capture keeps the sound off the speakers.
 */
export function mediaPlayScript(o: { fromStart: boolean; loud: boolean }): string {
  return `(async () => {
  const best = ${LARGEST_VIDEO};
  if (!best) return 'There is no video on the page.';
  const v = best.v;
  if (${o.fromStart}) v.currentTime = 0;
  v.muted = false;
  if (${o.loud}) v.volume = 1;
  try {
    await v.play();
    return null;
  } catch (e) {
    return String((e && e.message) || e);
  }
})()`;
}

/** Pauses every video and audio element in a frame. */
export const MEDIA_PAUSE = `(() => {
  for (const m of document.querySelectorAll('video, audio')) m.pause();
  return true;
})()`;
