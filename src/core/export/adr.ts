// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A project's approved decisions as MADR-style files (docs/adr/0001-short-title.md) in a folder the person chose.
// Every file carries a marker comment under its title; a file without our marker is somebody's own ADR and is never
// touched. Only what the recordings say goes in: consequences nobody stated stay "Not recorded."
import { lstat, mkdir, open, readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { scopeProjectEvidence } from '../../shared/project-scope.ts';
import { projectRecordingIds, readProject } from '../projects.ts';
import { factScope, factState } from '../knowledge.ts';
import type { Fact, FactSource, FactVersion, Project } from '../schemas.ts';
import { hashValue, slugify, writeFileAtomic } from '../util/fs.ts';
import { isSafeSegment, sentence } from './common.ts';
import { ExportError } from './errors.ts';
import { sourceLine } from './project.ts';
import { ZW, neutralize, oneLine } from './sanitize.ts';

export interface AdrFile {
  /** 0001-short-title.md */
  name: string;
  factId: string;
  content: string;
}

const DEFAULT_DIR = 'docs/adr';
const TITLE_MAX = 90;
const SLUG_MAX = 48;
/** The marker sits within the first lines; nothing more of a file is read to decide whose it is. */
const HEAD_BYTES = 4096;
const MARKER = /^<!-- visuallearner:adr project=([A-Za-z0-9._-]+) fact=([A-Za-z0-9._-]+) v=(\d{1,9})(?: body=([a-f0-9]{64}))? -->$/;

// A comment opened by recorded text would hide what follows it from a reader, or pose as our marker.
const safe = (s: string | null | undefined) => neutralize(oneLine(s)).replace(/<!--/g, `<${ZW}!--`);
/** A paragraph of its own: text that would open a heading, list, quote, fence or rule is escaped so it stays a sentence. */
const para = (s: string | null | undefined) => safe(s).replace(/^(\d+)([.)])/, '$1\\$2').replace(/^([#>\-+*=|~`<])/, '\\$1');
const day = (iso: string | null | undefined) => safe((iso ?? '').slice(0, 10));
const token = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_') || '_';
const versionOf = (f: Fact) => (Number.isSafeInteger(f.version) && f.version >= 0 ? f.version : 0);
const byTime = (a: FactSource, b: FactSource) => a.recordedAt.localeCompare(b.recordedAt) || (a.t ?? 0) - (b.t ?? 0);

function decisions(project: Project): Fact[] {
  return project.facts.filter((f) => f.kind === 'decision' && f.status === 'approved');
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '');
  const space = cut.lastIndexOf(' ');
  return (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–—-]+$/, '') + '…';
}

function adrName(n: number, f: Fact): string {
  const full = slugify(f.text, 200);
  // slugify falls back to "workflow" when nothing is left of the text.
  let slug = full === 'workflow' && !/workflow/i.test(f.text) ? 'decision' : full;
  if (slug.length > SLUG_MAX) {
    const cut = slug.slice(0, SLUG_MAX);
    const dash = cut.lastIndexOf('-');
    slug = (dash > SLUG_MAX / 2 ? cut.slice(0, dash) : cut).replace(/-+$/, '');
  }
  return `${String(n).padStart(4, '0')}-${slug}.md`;
}

function marker(project: Project, f: Fact): string {
  return `<!-- visuallearner:adr project=${token(project.slug)} fact=${token(f.id)} v=${versionOf(f)} -->`;
}

function adrContent(project: Project, f: Fact, now: Date): string {
  const st = factState(f, now);
  const sources = [...f.sources].sort(byTime);
  // Earlier draft wording is private even when the final decision is approved.
  const history = f.history.filter(h => h.approvedAt || h.version === f.version).sort((a, b) => a.version - b.version);
  const earlier = history.filter((h) => h.version < f.version);
  const evidence = (s: FactSource) => `${safe(sourceLine(s))}${s.quote?.trim() ? ` – “${safe(s.quote)}”` : ''}`;

  let status = st.disputed ? 'Disputed' : 'Accepted';
  if (earlier.length) status += ` (version ${f.version}; supersedes the earlier wording under “Previous versions”)`;
  if (st.disputed) status += '. Ask a person before relying on it.';

  const deciders: string[] = [];
  const same = (a: string, b: string) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
  for (const s of sources) if (s.speaker?.trim() && !deciders.some((d) => same(d, s.speaker ?? ''))) deciders.push(s.speaker);
  const owner = f.owner?.trim() ? f.owner : null;
  const people = deciders.map((d) => `${safe(d)}${owner && same(d, owner) ? ' (owner)' : ''}`);
  if (owner && !deciders.some((d) => same(d, owner))) people.push(`${safe(owner)} (owner)`);

  const lines = [`# ${safe(clip(oneLine(f.text).replace(/[.\s]+$/, ''), TITLE_MAX)) || 'Decision'}`, marker(project, f), ''];
  lines.push(`- Status: ${status}`, `- Date: ${day(sources[0]?.recordedAt ?? f.createdAt)}`, `- Deciders: ${people.join(', ') || 'Not recorded'}`);
  if (st.lastSeen) lines.push(`- Last confirmed: ${day(st.lastSeen)}${st.stale ? ` – possibly out of date as of ${now.toISOString().slice(0, 10)}; check with a person` : ''}`);
  if (st.changed) lines.push('- Changed by a later recording. Check the latest wording in Lrny.');
  lines.push('');

  lines.push('## Context', '', `Project “${safe(project.title)}”${project.description.trim() ? `: ${sentence(safe(project.description))}` : '.'}`, '');
  if (factScope(f)) lines.push(safe(factScope(f)), '');
  const quoted = sources.filter((s) => s.quote?.trim());
  if (quoted.length) lines.push('What was said:', '', ...quoted.map((s) => `- “${safe(s.quote)}” — ${safe(sourceLine(s))}`), '');
  else lines.push('No quote was recorded for this decision.', '');

  lines.push('## Decision', '', para(f.text), '');
  const who = [owner ? `- Owner: ${safe(owner)}` : '', f.due?.trim() ? `- Due: ${safe(f.due)}` : ''].filter(Boolean);
  if (who.length) lines.push(...who, '');

  lines.push('## Evidence', '');
  if (sources.length) lines.push(...sources.map((s) => `- ${evidence(s)}`), '');
  else lines.push('Not recorded.', '');

  // Nobody states consequences in a meeting as such. Risks raised in the same recording are the nearest thing on
  // record; they are listed as what they are, not as consequences.
  const recordings = new Set(f.sources.map((s) => s.recordingId).filter(Boolean));
  const risks = project.facts.filter((x) => x.kind === 'risk' && x.status === 'approved' && x.sources.some((s) => recordings.has(s.recordingId)));
  lines.push('## Consequences', '');
  if (risks.length) {
    lines.push('Not recorded as such. Risks raised in the same recording, for a person to weigh:', '');
    for (const r of risks) {
      const shared = [...r.sources].sort(byTime).find((s) => recordings.has(s.recordingId));
      lines.push(`- ${safe(r.text)} (${safe(r.id)})${shared ? ` — ${safe(sourceLine(shared))}` : ''}`);
    }
    lines.push('');
  } else lines.push('Not recorded.', '');

  if (earlier.length) {
    lines.push('## Previous versions', '');
    for (const h of earlier) lines.push(`- ${previousVersion(h, history.find((x) => x.version > h.version), sources)}`);
    lines.push('');
  }
  lines.push('## About this file', '', `Written by Lrny from the project “${safe(project.title)}”. To change this decision, change it in Lrny: this file is rewritten when the decision gets a new version.`, '');
  return lines.join('\n');
}

function previousVersion(h: FactVersion, next: FactVersion | undefined, sources: readonly FactSource[]): string {
  // A version brought by a recording is dated by that recording, not by when it was processed.
  const dateOf = (v: FactVersion) => day(sources.find((s) => s.recordingId === v.recordingId)?.recordedAt ?? v.at);
  const extra = [h.owner ? `owner: ${safe(h.owner)}` : '', h.due ? `due: ${safe(h.due)}` : ''].filter(Boolean).join(', ');
  const by = next ? ` on ${dateOf(next)} by ${next.change === 'edited' ? 'a person’s edit' : 'a later recording'}` : ' by the current wording';
  return `Version ${h.version}, ${dateOf(h)}: “${safe(h.text)}”${extra ? ` (${extra})` : ''}. Superseded${by}.`;
}

/** One file per approved decision, numbered from `startAt` (default 1) in the project's own order. */
export function renderAdrs(project: Project, opts: { now?: Date; startAt?: number } = {}): AdrFile[] {
  const now = opts.now ?? new Date();
  const first = Math.max(1, Math.floor(opts.startAt ?? 1) || 1);
  return decisions(project).map((f, i) => ({ name: adrName(first + i, f), factId: f.id, content: adrContent(project, f, now) }));
}

async function readMarker(file: string): Promise<{ project: string; fact: string; version: number; checksum?: string } | null> {
  let text: string;
  try {
    const fh = await open(file, 'r');
    try {
      const { buffer, bytesRead } = await fh.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
      text = buffer.toString('utf8', 0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
  // The line under the title; a formatter may have put a blank line between them.
  const line = text.split(/\r?\n/).slice(1).find((l) => l.trim() !== '');
  const m = MARKER.exec(line?.trim() ?? '');
  return m ? { project: m[1] as string, fact: m[2] as string, version: Number(m[3]), checksum: m[4] } : null;
}

function dirSegments(dir: string): string[] {
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || isAbsolute(dir) || !parts.every(isSafeSegment)) {
    throw new ExportError('invalid-target', `“${dir}” is not a folder inside the project folder.`, 'Use a plain path such as docs/adr.');
  }
  return parts;
}

/** The desktop always starts with the current review and the current recording audience. */
export async function writeProjectAdrs(library: string, slug: string, folder: string, now = new Date()) {
  const load = async () => {
    const [project, ids] = await Promise.all([readProject(library, slug), projectRecordingIds(library, slug)]);
    if (project.slug !== slug) throw new ExportError('conflict', 'This project file has a different identity.', 'Reload the project before publishing.');
    return { original: project, scoped: scopeProjectEvidence(project, ids) };
  };
  const { original, scoped } = await load();
  const snapshot = hashValue(renderAdrs(scoped, { now }));
  const validate = async () => {
    if (hashValue(renderAdrs((await load()).scoped, { now })) !== snapshot) {
      throw new ExportError('conflict', 'The decisions or their recording assignments changed.', 'Review the project and write its decision records again.');
    }
  };
  return writeAdrs(folder, scoped, { now, publication: { original, validate } });
}

/**
 * Writes the decisions into `<folder>/docs/adr`. Numbers continue after the highest NNNN- name already there. A
 * decision that already has a file (found by its marker) keeps that file's name: it is rewritten when the decision
 * has a new version and left alone (`kept`) otherwise. Returns file names, in the project's order.
 */
export async function writeAdrs(folder: string, project: Project, opts: { now?: Date; dir?: string; publication?: { original: Project; validate(): Promise<void> } } = {}): Promise<{ written: string[]; kept: string[] }> {
  const now = opts.now ?? new Date();
  const segments = dirSegments(opts.dir ?? DEFAULT_DIR);
  const again = 'Choose the project folder again in Lrny.';
  if (!isAbsolute(folder)) throw new ExportError('invalid-target', `“${folder}” is not a full path to a folder.`, again);
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new ExportError('invalid-target', `The folder ${folder} does not exist, or is not a folder.`, again);

  // Every level that exists must be a real folder: a link could send the files anywhere on this computer.
  let dir = folder;
  const missing: string[] = [];
  for (const seg of segments) {
    dir = join(dir, seg);
    const st = missing.length ? null : await lstat(dir).catch(() => null);
    if (!st) missing.push(dir);
    else if (st.isSymbolicLink()) throw new ExportError('conflict', `${dir} is a link to another place, not a folder.`, 'Lrny writes decision files only into a real folder: replace the link with a folder, then try again.');
    else if (!st.isDirectory()) throw new ExportError('conflict', `${dir} is a file, not a folder.`, 'Move or rename it, then try again.');
  }

  let highest = 0;
  const ours = new Map<string, { name: string; version: number; checksum?: string }>();
  if (!missing.length) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const n = /^(\d{4,9})-/.exec(e.name);
      if (n) highest = Math.max(highest, Number(n[1]));
      // Regular files only: a link named like an ADR is never read as ours, so never written through.
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      const m = await readMarker(join(dir, e.name));
      if (m && m.project === token(project.slug) && !ours.has(m.fact)) ours.set(m.fact, { name: e.name, version: m.version, checksum: m.checksum });
    }
  }

  const kept: string[] = [];
  const todo: { name: string; content: string }[] = [];
  for (const f of decisions(project)) {
    const have = ours.get(token(f.id));
    if (!opts.publication && have && have.version === versionOf(f)) {
      kept.push(have.name);
      continue;
    }
    let content = adrContent(project, f, now);
    if (opts.publication) {
      const checksum = hashValue(content);
      if (have?.checksum === checksum) {
        kept.push(have.name);
        continue;
      }
      if (have) {
        const disk = await readFile(join(dir, have.name), 'utf8');
        const old = opts.publication.original.facts.find(item => item.id === f.id);
        const verified = have.checksum
          ? hashValue(disk.replace(/ body=[a-f0-9]{64}(?= -->$)/m, '')) === have.checksum
          : disk === content || (old && disk === adrContent(opts.publication.original, old, now));
        if (!verified) throw new ExportError('conflict', `Review ${have.name} before publishing. It contains edits or an older, unverifiable copy that may include past source details.`, 'Move that file aside, then write a fresh decision record.');
      }
      const originalMarker = marker(project, f);
      content = content.replace(originalMarker, originalMarker.replace(' -->', ` body=${checksum} -->`));
    }
    todo.push({ name: have?.name ?? adrName(++highest, f), content });
  }
  // One level at a time (never recursive), and only when there is something to write.
  if (todo.length) for (const d of missing) await mkdir(d);
  await opts.publication?.validate();
  for (const [index, t] of todo.entries()) {
    if (index > 0) await opts.publication?.validate();
    await writeFileAtomic(join(dir, t.name), t.content);
  }
  return { written: todo.map((t) => t.name), kept };
}
