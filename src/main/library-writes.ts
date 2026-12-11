// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

/** Serialize changes to the same library resource, including recording edits and the start of processing. */
export class LibraryWrites {
  private pending = new Map<string, Promise<unknown>>();

  async run<T>(key: string, write: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key);
    const next = previous ? previous.then(write, write) : Promise.resolve().then(write);
    this.pending.set(key, next);
    try {
      return await next;
    } finally {
      if (this.pending.get(key) === next) this.pending.delete(key);
    }
  }
}
