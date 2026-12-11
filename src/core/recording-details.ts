// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Session } from './schemas.ts';

export type RecordingDetails = Pick<Session, 'title' | 'notes' | 'project'>;

export function sameRecordingDetails(a: RecordingDetails, b: RecordingDetails): boolean {
  return a.title === b.title && a.notes === b.notes && a.project === b.project;
}

/** Edit only the owner's metadata. The recording's ID, media and already-published evidence remain stable. */
export function editRecordingDetails(session: Session, fields: Partial<RecordingDetails>, expected?: RecordingDetails, processing = false): Session {
  if (session.status === 'recording' || session.status === 'processing' || processing) {
    throw new Error('This recording is still being recorded or processed. Edit its details when it finishes.');
  }
  if (fields.title !== undefined && (typeof fields.title !== 'string' || !fields.title.trim())) throw new Error('Give the recording a title.');
  if (fields.notes !== undefined && typeof fields.notes !== 'string') throw new Error('Use plain text for the recording description.');
  if (fields.project !== undefined && fields.project !== null && (typeof fields.project !== 'string' || !fields.project.trim())) throw new Error('Choose a project from the list.');
  const updated = { ...session, title: fields.title?.trim() ?? session.title, notes: fields.notes?.trim() ?? session.notes, project: fields.project === undefined ? session.project : fields.project };
  if (sameRecordingDetails(session, updated)) return session;
  if (expected && !sameRecordingDetails(expected, session)) throw new Error('The recording details changed while you were editing. Reopen the editor to see the latest details.');
  return updated;
}
