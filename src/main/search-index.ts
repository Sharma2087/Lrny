// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { readFile, stat } from 'node:fs/promises';
import { foldAsks, ASKS_FILE } from '../core/asks.ts';
import { foldQuestions, QUESTIONS_FILE } from '../core/questions.ts';
import { MeetingNotes, Project, Session, Workflow } from '../core/schemas.ts';
import { buildSearchIndex, type SearchEntry } from '../core/search.ts';
import { mapLimit } from '../core/util/abort.ts';
import { parseJsonl } from '../core/util/fs.ts';
import { openLibrary, safeName, type LibraryFs } from '../mcp/safe-fs.ts';

async function collection<T>(fs: LibraryFs, folder: string, load: (name: string) => Promise<T>): Promise<T[]> {
  if (!(await fs.exists(folder))) return [];
  const rows = await mapLimit(await fs.list(folder), 8, async (name) => {
    try { return [await load(safeName(name))]; }
    catch { return []; } // Skip a damaged record or a link outside the library.
  });
  return rows.flat();
}

async function localText(fs: LibraryFs, ...segments: string[]): Promise<string> {
  // Resolve inside the library. The owner's local project can outgrow the MCP limit for a file sent to an agent.
  const path = await fs.resolve(...segments);
  if (!(await stat(path)).isFile()) throw new Error('This library entry is not a regular file.');
  return readFile(path, 'utf8');
}

async function optionalText(fs: LibraryFs, ...segments: string[]): Promise<string> {
  try { return await localText(fs, ...segments); } catch { return ''; }
}

/** Read the local catalog on demand. Read only named data files and keep links contained inside the selected library. */
export async function readSearchIndex(library: string): Promise<SearchEntry[]> {
  const fs = await openLibrary(library);
  const [workflows, projects, recordings] = await Promise.all([
    collection(fs, 'workflows', async slug => {
      const workflow = Workflow.parse(JSON.parse(await localText(fs, 'workflows', slug, 'workflow.json')));
      const events = await optionalText(fs, 'workflows', slug, QUESTIONS_FILE);
      return { workflow: { ...workflow, slug }, questions: foldQuestions(parseJsonl(events)) };
    }),
    collection(fs, 'projects', async slug => {
      const project = Project.parse(JSON.parse(await localText(fs, 'projects', slug, 'project.json')));
      const events = await optionalText(fs, 'projects', slug, ASKS_FILE);
      return { project: { ...project, slug }, asks: foldAsks(parseJsonl(events)) };
    }),
    collection(fs, 'recordings', async id => {
      const session = Session.parse(JSON.parse(await localText(fs, 'recordings', id, 'session.json')));
      const text = await optionalText(fs, 'recordings', id, 'notes.json');
      let notes = null;
      if (text) {
        try { notes = MeetingNotes.safeParse(JSON.parse(text)).data ?? null; } catch { /* A recording can still be found without its notes. */ }
      }
      return { session: { ...session, id }, notes };
    }),
  ]);
  workflows.sort((a, b) => b.workflow.updatedAt.localeCompare(a.workflow.updatedAt));
  recordings.sort((a, b) => b.session.createdAt.localeCompare(a.session.createdAt));
  return buildSearchIndex({ workflows, recordings, projects });
}
