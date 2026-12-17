// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readSession, writeSession } from '../core/library.ts';
import { readProject } from '../core/projects.ts';
import { withRecordingWrite } from '../core/recording-write.ts';
import { editRecordingDetails, type RecordingDetails } from '../core/recording-details.ts';
import { openLibrary, safeName } from '../mcp/safe-fs.ts';

/** Called in the same per-recording queue as processing startup. Only session.json is changed by an edit. */
export async function saveRecordingDetails(library: string, id: string, fields: Partial<RecordingDetails>, expected?: RecordingDetails, isProcessing: () => boolean = () => false, linkOnly = false) {
  const fs = await openLibrary(library);
  const dir = await fs.resolve('recordings', safeName(id, 'recording ID'));
  const file = join(dir, 'session.json');
  if (!(await lstat(file)).isFile()) throw new Error('The recording details must be saved in a regular session file inside the library.');
  return withRecordingWrite(dir, async () => {
    const before = await readSession(dir);
    if (linkOnly && (before.project !== null || !fields.project)) throw new Error('This recording’s project changed. Reopen the review.');
    const after = editRecordingDetails(before, fields, expected, isProcessing());
    const projectChanged = before.project !== after.project;
    if (projectChanged && after.project) {
      await fs.resolve('projects', safeName(after.project, 'project'), 'project.json');
      await readProject(library, after.project);
    }
    if (after !== before) await writeSession(dir, after);
    return { changed: before !== after, projectChanged, merge: !linkOnly && projectChanged && after.project !== null && after.status === 'processed' };
  });
}
