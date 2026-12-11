// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Errors from export and install carry a fix: the message says what went wrong and how to fix it.

export type ExportErrorCode =
  | 'invalid-workflow'
  | 'invalid-slug'
  | 'no-workflow'
  | 'not-exported'
  | 'draft'
  | 'conflict'
  | 'invalid-target';

export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly fix: string;
  constructor(code: ExportErrorCode, problem: string, fix: string) {
    super(`${problem} ${fix}`);
    this.name = 'ExportError';
    this.code = code;
    this.fix = fix;
  }
}
