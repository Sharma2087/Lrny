// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { withWriteLock } from './util/write-lock.ts';

export function withRecordingWrite<T>(dir: string, apply: () => Promise<T>): Promise<T> {
  return withWriteLock(dir, 'session', apply);
}
