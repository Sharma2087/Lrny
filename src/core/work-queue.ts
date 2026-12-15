// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT


/** One processing child at a time. A live capture holds subsequent work until its file is closed. */
export class WorkQueue {
  private jobs = new Map<string, () => void>();
  private current: string | null = null;
  private held = false;

  hold(value: boolean) { this.held = value; this.drain(); }
  cancel(id: string) { return this.jobs.delete(id); }
  enqueue(id: string, run: () => void) {
    if (this.current === id || this.jobs.has(id)) return;
    this.jobs.set(id, run);
    this.drain();
  }
  finish(id: string) {
    if (id !== this.current) return;
    this.current = null;
    this.drain();
  }
  private drain() {
    if (this.current || this.held) return;
    const next = this.jobs.entries().next().value;
    if (!next) return;
    const [id, run] = next;
    this.current = id;
    this.jobs.delete(id);
    run();
  }
}
