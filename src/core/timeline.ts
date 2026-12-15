// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// timeline.raw.jsonl (epoch `at`, appended live, survives a crash) → timeline.jsonl (`t` on the video clock),
// plus finishing recordings that were interrupted by a crash, at the next launch.
import { existsSync, appendFileSync } from 'node:fs';
import { appendFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { listRecordings, readSession, updateSession } from './library.ts';
import { inspectSavedMedia } from './media/inspect.ts';
import { rec } from './paths.ts';
import { TimelineEvent, type RawTimelineEvent, type TimelineEvent as TimelineEventT } from './schemas.ts';
import { ensureDir, readJsonl, writeJsonl } from './util/fs.ts';

export const UNREADABLE_WARNING = 'Lrny could not verify the interrupted video. The original file is still in its folder. Try processing it again.';
export const INTERRUPTED_WARNING = 'This recording was interrupted; Lrny finished it at the next launch.';
export const NO_VIDEO_WARNING = 'This recording was interrupted before any video was saved.';

/**
 * Rebases raw events onto the video clock: t = (at − mediaStartedAt) / 1000, in milliseconds precision.
 * Events before the start or after the end are dropped, except the last focus before the start, which becomes
 * the focus at t = 0. Order is by time, stable for equal times; click ids are kept as recorded.
 */
export function rebaseTimeline(raw: readonly RawTimelineEvent[], mediaStartedAt: number, durationSec: number | null): TimelineEventT[] {
  const ordered = raw.map((e, i) => ({ e, i })).sort((a, b) => a.e.at - b.e.at || a.i - b.i);
  const out: TimelineEventT[] = [];
  let openingFocus: RawTimelineEvent | null = null;
  for (const { e } of ordered) {
    const t = Math.round(e.at - mediaStartedAt) / 1000;
    if (t < 0) {
      if (e.type === 'focus') openingFocus = e;
      continue;
    }
    if (durationSec !== null && t > durationSec) continue;
    if (openingFocus && out.length === 0 && !(e.type === 'focus' && t === 0)) out.push(toVideoClock(openingFocus, 0));
    openingFocus = null;
    out.push(toVideoClock(e, t));
  }
  if (openingFocus && out.length === 0) out.push(toVideoClock(openingFocus, 0));
  return out;
}

function toVideoClock(e: RawTimelineEvent, t: number): TimelineEventT {
  const { at: _at, ...rest } = e;
  return { ...rest, t } as TimelineEventT;
}

/** Validates rows read from timeline.raw.jsonl; torn or foreign rows are skipped. */
export function parseRawTimeline(rows: readonly unknown[]): RawTimelineEvent[] {
  const out: RawTimelineEvent[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const { at, ...rest } = row as { at?: unknown };
    if (typeof at !== 'number' || !Number.isFinite(at)) continue;
    const p = TimelineEvent.safeParse({ ...rest, t: 0 });
    if (!p.success) continue;
    const { t: _t, ...event } = p.data;
    out.push({ ...event, at } as RawTimelineEvent);
  }
  return out;
}

export async function readRawTimeline(dir: string): Promise<RawTimelineEvent[]> {
  return parseRawTimeline(await readJsonl(rec.rawTimeline(dir)));
}

/** Reads timeline.raw.jsonl, rebases it and writes timeline.jsonl (atomically). Returns the rebased events. */
export async function writeRebasedTimeline(dir: string, mediaStartedAt: number, durationSec: number | null): Promise<TimelineEventT[]> {
  const events = rebaseTimeline(await readRawTimeline(dir), mediaStartedAt, durationSec);
  await writeJsonl(rec.timeline(dir), events);
  return events;
}

// ---------------------------------------------------------------------------
// Live writer
// ---------------------------------------------------------------------------

export interface RawTimelineWriterOptions {
  /** Buffered events are appended at most this long after they arrive (≤ 250 ms keeps a crash's loss small). */
  flushMs?: number;
  onError?: (err: Error) => void;
}

/** Append-only writer for timeline.raw.jsonl: lines are buffered briefly and appended in order. */
export class RawTimelineWriter {
  readonly file: string;
  #flushMs: number;
  #onError: (err: Error) => void;
  #buffer: string[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #chain: Promise<void> = Promise.resolve();
  #dirReady = false;
  #closed = false;
  #written = 0;

  constructor(file: string, options: RawTimelineWriterOptions = {}) {
    this.file = file;
    this.#flushMs = Math.min(250, Math.max(0, options.flushMs ?? 200));
    this.#onError = options.onError ?? (() => {});
  }

  static forRecording(dir: string, options: RawTimelineWriterOptions = {}): RawTimelineWriter {
    return new RawTimelineWriter(rec.rawTimeline(dir), options);
  }

  /** Events handed to the writer so far. */
  get written(): number {
    return this.#written;
  }

  /** Same as write(). */
  append(event: RawTimelineEvent): void {
    this.write(event);
  }

  write(event: RawTimelineEvent): void {
    if (this.#closed) return;
    this.#buffer.push(JSON.stringify(event));
    this.#written++;
    if (this.#flushMs === 0) {
      void this.flush();
      return;
    }
    if (!this.#timer) {
      this.#timer = setTimeout(() => void this.flush(), this.#flushMs);
      this.#timer.unref?.();
    }
  }

  /** Appends everything buffered so far; resolves once it is on disk. */
  flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#buffer.length) {
      const chunk = this.#buffer.join('\n') + '\n';
      this.#buffer = [];
      this.#chain = this.#chain.then(async () => {
        try {
          if (!this.#dirReady) {
            await ensureDir(dirname(this.file));
            this.#dirReady = true;
          }
          await appendFile(this.file, chunk);
        } catch (err) {
          this.#onError(err instanceof Error ? err : new Error(String(err)));
        }
      });
    }
    return this.#chain;
  }

  /** For a quit handler: appends the buffer synchronously. It can land before an async append still in flight. */
  flushSync(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#buffer.length) return;
    const chunk = this.#buffer.join('\n') + '\n';
    this.#buffer = [];
    try {
      appendFileSync(this.file, chunk);
    } catch (err) {
      this.#onError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  async close(): Promise<void> {
    await this.flush();
    this.#closed = true;
  }
}

// ---------------------------------------------------------------------------
// Crash recovery
// ---------------------------------------------------------------------------

export interface FinishedRecording {
  id: string;
  dir: string;
  status: 'recorded' | 'failed';
  events: number;
}

/**
 * Finishes recordings left in status 'recording' (or 'interrupted', if a previous attempt was cut short) by a crash:
 * rebases the raw timeline into timeline.jsonl and marks them 'recorded' with a warning.
 * Recordings without any video are marked 'failed'. Pass the id of a recording that is live right now in `exclude`.
 */
export async function finishInterruptedRecordings(library: string, options: { exclude?: readonly string[] } = {}): Promise<FinishedRecording[]> {
  const exclude = new Set(options.exclude ?? []);
  const out: FinishedRecording[] = [];
  for (const entry of await listRecordings(library)) {
    const status = entry.session.status;
    if ((status !== 'recording' && status !== 'interrupted') || exclude.has(entry.id)) continue;
    try {
      out.push(await finishOne(entry.id, entry.dir));
    } catch {
      // leave it for the next launch rather than failing the others
    }
  }
  return out;
}

async function finishOne(id: string, dir: string): Promise<FinishedRecording> {
  const session = await updateSession(dir, (s) => {
    s.status = 'interrupted';
  });
  const startedAt = session.media.mediaStartedAt ?? Date.parse(session.createdAt);
  const video = rec.video(dir);
  const hasVideo = existsSync(video) && (await stat(video)).size > 0;
  if (!Number.isFinite(startedAt) || !hasVideo) {
    await updateSession(dir, (s) => {
      s.status = 'failed';
      if (!s.warnings.includes(NO_VIDEO_WARNING)) s.warnings.push(NO_VIDEO_WARNING);
    });
    return { id, dir, status: 'failed', events: 0 };
  }
  const verified = await inspectSavedMedia(video, session).catch(() => null);
  if (!verified) {
    await updateSession(dir, (s) => {
      s.status = 'failed';
      if (!s.warnings.includes(UNREADABLE_WARNING)) s.warnings.push(UNREADABLE_WARNING);
    });
    return { id, dir, status: 'failed', events: 0 };
  }
  const events = await writeRebasedTimeline(dir, startedAt, verified.durationSec ?? session.media.durationSec);
  await updateSession(dir, (s) => {
    s.status = 'recorded';
    s.media.mediaStartedAt ??= startedAt;
    s.media.hasAudio = verified.hasAudio;
    s.audioCheck = verified.check;
    s.media.durationSec ??= verified.durationSec;
    if (!s.warnings.includes(INTERRUPTED_WARNING)) s.warnings.push(INTERRUPTED_WARNING);
  });
  return { id, dir, status: 'recorded', events: events.length };
}

/** For callers that only have a directory (e.g. the CLI): finishes it if it was interrupted. */
export async function finishIfInterrupted(dir: string): Promise<FinishedRecording | null> {
  const s = await readSession(dir);
  if (s.status !== 'recording' && s.status !== 'interrupted') return null;
  return finishOne(s.id, dir);
}
