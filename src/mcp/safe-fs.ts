// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Read-only access to files inside the library. Every path is resolved to its real path (symlinks followed)
// and rejected unless it stays inside the library's real path.
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { Workflow, type Workflow as WorkflowT } from '../core/schemas.ts';

const MAX_FILE_BYTES = 20 * 1024 * 1024;

export class AccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccessError';
  }
}

function within(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

/** Rejects anything but a plain name: no separators, no "..", no hidden names, no NUL. */
export function safeName(name: string, what = 'name'): string {
  if (typeof name !== 'string' || !name || name.length > 200 || /[/\\\u0000]/.test(name) || name === '.' || name === '..' || name.startsWith('.')) {
    throw new AccessError(`“${String(name).slice(0, 80)}” is not a valid ${what}.`);
  }
  return name;
}

export interface LibraryFs {
  /** Real path of the library. */
  root: string;
  /** Resolves a path inside the library to its real path; throws when it is missing or leads outside. */
  resolve(...segments: string[]): Promise<string>;
  exists(...segments: string[]): Promise<boolean>;
  readText(...segments: string[]): Promise<string>;
  readBytes(...segments: string[]): Promise<Buffer>;
  /** Plain names of the entries of a folder inside the library. */
  list(...segments: string[]): Promise<string[]>;
}

export async function openLibrary(library: string): Promise<LibraryFs> {
  let root: string;
  try {
    root = await realpath(resolve(library));
  } catch {
    throw new AccessError(`The library ${library} does not exist. Record or import something in Lrny first, or set VL_LIBRARY.`);
  }
  const res = async (...segments: string[]): Promise<string> => {
    for (const s of segments) if (isAbsolute(s) || s.includes('\u0000')) throw new AccessError('Only paths inside the library can be read.');
    const lexical = resolve(root, ...segments);
    if (!within(root, lexical)) throw new AccessError('Only paths inside the library can be read.');
    let real: string;
    try {
      real = await realpath(lexical);
    } catch {
      throw new AccessError(`${relative(root, lexical) || '.'} does not exist in the library.`);
    }
    if (relative(root, real).split(sep)[0]?.toLowerCase() === '.meeting-reviews') throw new AccessError('Private meeting reviews are not served to agents.');
    if (!within(root, real)) throw new AccessError('That path leads outside the library, so it is not served.');
    if (real !== lexical) throw new AccessError('Linked library entries cannot be served to agents.');
    return real;
  };
  const readChecked = async (segments: string[]): Promise<string> => {
    const real = await res(...segments);
    const st = await stat(real);
    if (!st.isFile()) throw new AccessError(`${segments.join('/')} is not a file.`);
    if (st.size > MAX_FILE_BYTES) throw new AccessError(`${segments.join('/')} is too large to serve.`);
    return real;
  };
  return {
    root,
    resolve: res,
    async exists(...segments) {
      try {
        await res(...segments);
        return true;
      } catch {
        return false;
      }
    },
    async readText(...segments) {
      return readFile(await readChecked(segments), 'utf8');
    },
    async readBytes(...segments) {
      return readFile(await readChecked(segments));
    },
    async list(...segments) {
      const real = await res(...segments);
      if (!(await lstat(real)).isDirectory()) return [];
      return (await readdir(real)).filter((n) => !n.startsWith('.'));
    },
  };
}

export interface PackEntry {
  slug: string;
  workflow: WorkflowT;
}

/** Every readable pack in the library (packs whose folder leads outside the library are skipped). */
export async function loadPacks(fs: LibraryFs): Promise<PackEntry[]> {
  if (!(await fs.exists('workflows'))) return [];
  const out: PackEntry[] = [];
  for (const name of await fs.list('workflows')) {
    try {
      const wf = Workflow.safeParse(JSON.parse(await fs.readText('workflows', safeName(name), 'workflow.json')));
      if (wf.success && wf.data.slug === name && wf.data.status === 'approved') out.push({ slug: name, workflow: wf.data });
    } catch {
      // not a pack, unreadable, or outside the library
    }
  }
  return out;
}

export async function loadPack(fs: LibraryFs, slug: string): Promise<WorkflowT> {
  safeName(slug, 'workflow slug');
  let text: string;
  try {
    text = await fs.readText('workflows', slug, 'workflow.json');
  } catch (err) {
    if (err instanceof AccessError && /outside/.test(err.message)) throw err;
    throw new AccessError(`There is no workflow “${slug}”. Call search_workflows to find the right slug.`);
  }
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    // reported below
  }
  const wf = Workflow.safeParse(data);
  if (!wf.success || wf.data.slug !== slug) throw new AccessError(`The workflow “${slug}” is damaged (workflow.json does not validate). Open it in Lrny, or process its recording again.`);
  if (wf.data.status !== 'approved') throw new AccessError('This workflow is waiting for review in Lrny.');
  return wf.data;
}

export function packPath(slug: string, ...rest: string[]): string[] {
  return ['workflows', slug, ...rest];
}

