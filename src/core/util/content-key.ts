// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

/** Equality for recorded language, distinct from loose search tokenization.
 * Keep scripts, combining marks, decimal points, signs, paths and comparison operators. */
export function contentKey(text: string | null | undefined): string {
  return (text ?? '').normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
    .replace(/[.!?。！？]+$/u, '').trim();
}
