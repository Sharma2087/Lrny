// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Route } from '../shared/routes.ts';
import { SETTINGS_SECTIONS } from '../shared/routes.ts';
import { videoTypes, transcriptTypes } from '../shared/import-formats.ts';
import { SECTION } from '../shared/settings-sections.ts';
import type { AskEntry } from './asks.ts';
import type { MeetingNotes, OwnerQuestion, Project, Session, Workflow } from './schemas.ts';
import { plainTitle, tokenize } from './search-text.ts';

export type SearchKind = 'action' | 'workflow' | 'step' | 'fact' | 'note' | 'recording' | 'question';

export interface SearchEntry {
  id: string;
  kind: SearchKind;
  title: string;
  detail: string;
  /** Project display names, joined when a workflow has sources in more than one project. */
  project: string | null;
  draft: boolean;
  route: Route;
  /** Other visible words from this item, such as the step's app, the fact's owner or a question's answer. */
  keywords?: string;
}

export interface SearchSource {
  recordings: readonly { session: Pick<Session, 'id' | 'title' | 'project' | 'notes'>; notes: MeetingNotes | null }[];
  workflows: readonly { workflow: Workflow; questions: readonly OwnerQuestion[] }[];
  projects: readonly { project: Pick<Project, 'slug' | 'title' | 'facts'>; asks: readonly Pick<AskEntry, 'id' | 'question' | 'answer' | 'by'>[] }[];
}

const joinText = (...words: (string | null | undefined)[]) => words.filter(Boolean).join(' ');
const key = (kind: SearchKind, ...parts: string[]) => [kind, ...parts.map(encodeURIComponent)].join(':');

export function searchActions(): SearchEntry[] {
  const action = (id: string, title: string, detail: string, route: Route, keywords = ''): SearchEntry =>
    ({ id: 'action:' + id, kind: 'action', title, detail, project: null, draft: false, route, keywords });
  return [
    action('record', 'Record', 'Capture a screen or window', { view: 'record', mode: 'screen' }),
    action('link', 'Record from a link', 'Open a meeting or video URL', { view: 'record', mode: 'link' }, 'paste'),
    action('meetings', 'Review meeting transcripts', 'Open private reviews or import a Zoom or Teams transcript', { view: 'meetings' }, transcriptTypes.join(' ')),
    action('teleprompter', 'Teleprompter', 'Read a script during a presentation', { view: 'teleprompter' }, 'notes meeting pace sections'),
    action('import', 'Import a video', 'Choose a video file', { view: 'import' }, videoTypes.join(' ')),
    ...SETTINGS_SECTIONS.map(section => action('settings-' + section, SECTION[section].label, 'Settings', { view: 'settings', section },
      joinText(SECTION[section].intro, SECTION[section].keywords))),
  ];
}

/** Local, human-facing catalog. The search process never needs a frame, transcript, source URL, or approval history. */
export function buildSearchIndex({ workflows, recordings, projects }: SearchSource): SearchEntry[] {
  const primary: SearchEntry[] = [];
  const content: SearchEntry[] = [];
  const projectNames = new Map(projects.map(({ project: p }) => [p.slug, p.title]));
  const recordingProject = new Map(recordings.map(({ session }) => [session.id, session.project ? projectNames.get(session.project) : null]));
  for (const { workflow: w, questions } of workflows) {
    const project = [...new Set(w.sources.map(s => recordingProject.get(s.recordingId)).filter(Boolean))].join(' · ') || null;
    const base = { project, draft: w.status === 'draft' };
    const owner = { view: 'workflow' as const, slug: w.slug };
    primary.push({ ...base, id: key('workflow', w.slug), kind: 'workflow', title: w.title, detail: w.summary || w.goal,
      keywords: joinText(w.goal, ...w.whenToUse, ...w.apps), route: { ...owner, tab: 'steps' } });
    for (const n of w.nodes) {
      if (n.type === 'start' || n.type === 'end') continue;
      content.push({ ...base, id: key('step', w.slug, n.id), kind: 'step', title: plainTitle(n.type === 'decision' ? n.question || n.title : n.title), detail: w.title,
        keywords: joinText(n.title, n.detail, n.app, n.screen, n.target?.label, n.why, n.expect),
        route: { ...owner, tab: 'steps', nodeId: n.id } });
    }
    for (const q of questions) {
      if (q.status === 'dismissed') continue;
      content.push({ ...base, id: key('question', 'workflow', w.slug, q.id), kind: 'question', title: q.question, detail: w.title,
        keywords: joinText(q.answer, q.assumption, q.why, q.by), route: { ...owner, tab: 'automation', questionId: q.id } });
    }
  }
  for (const { project: p, asks } of projects) {
    for (const f of p.facts) {
      if (f.status === 'rejected') continue;
      content.push({ id: key('fact', p.slug, f.id), kind: 'fact', title: f.question || f.text,
        detail: f.question ? f.text : f.kind, keywords: joinText(f.kind, f.owner, f.due),
        project: p.title, draft: f.status === 'draft', route: { view: 'project', slug: p.slug, tab: 'knowledge', factId: f.id } });
    }
    for (const ask of asks) {
      content.push({ id: key('question', 'project', p.slug, ask.id), kind: 'question', title: ask.question, detail: 'Ask history',
        project: p.title, draft: false, keywords: joinText(ask.answer, ask.by), route: { view: 'project', slug: p.slug, tab: 'ask', askId: ask.id } });
    }
  }
  for (const { session: s, notes } of recordings) {
    const base = { project: recordingProject.get(s.id) ?? null, draft: false };
    primary.push({ ...base, id: key('recording', s.id), kind: 'recording', title: s.title, detail: s.notes, route: { view: 'recording', id: s.id } });
    if (!notes) continue;
    const note = (noteId: string, kind: 'note' | 'question', title: string, label: string, keywords: string) => {
      content.push({ ...base, id: key(kind, 'recording', s.id, noteId), kind, title, detail: label + ' · ' + s.title,
        keywords, route: { view: 'recording', id: s.id, noteId } });
    };
    if (notes.summary || notes.topics.length) note('summary', 'note', notes.summary || notes.topics.join(', '), 'Meeting notes', notes.topics.join(' '));
    for (const d of notes.decisions) note('decision:' + d.id, 'note', d.text, 'Decision', joinText(d.madeBy));
    for (const a of notes.actions) note('action:' + a.id, 'note', a.text, 'Action item', joinText(a.owner, a.due));
    for (const f of notes.facts) note('fact:' + f.id, 'note', f.text, f.kind, joinText(f.speaker));
    for (const q of notes.qa) note('qa:' + q.id, 'question', q.question, 'Meeting question', joinText(q.answer, q.asker, q.answerer));
  }
  return [...primary, ...content];
}

interface Words { title: string; context: string; extra: string }
interface CachedWords { entry: SearchEntry; words: Words }

const folded = (value: string) => tokenize(value).join(' ');

/** Reuse normalized text between keystrokes, and release it when the palette drops this catalog. */
const wordsByEntry = new WeakMap<SearchEntry, CachedWords>();

function wordsFor(entry: SearchEntry): Words {
  const cached = wordsByEntry.get(entry);
  const prev = cached?.entry;
  if (cached && prev && prev.title === entry.title && prev.detail === entry.detail && prev.project === entry.project && prev.keywords === entry.keywords && prev.kind === entry.kind && prev.draft === entry.draft) return cached.words;
  const words = {
    title: folded(entry.title),
    context: folded(joinText(entry.kind, entry.kind + 's', entry.detail, entry.project, entry.draft ? 'draft' : null)),
    extra: folded(entry.keywords ?? ''),
  };
  wordsByEntry.set(entry, { entry: { ...entry }, words });
  return words;
}

/** A whole word outranks a word prefix. An interior match needs at least three letters. */
function match(field: string, word: string): number {
  const at = field.indexOf(word);
  if (at < 0) return 0;
  if (field === word || field.startsWith(word + ' ') || field.endsWith(' ' + word) || field.includes(' ' + word + ' ')) return 3;
  if (at === 0 || field.includes(' ' + word)) return 2;
  return word.length >= 3 ? 1 : 0;
}

/** All query terms must match. Within a score, preserve the catalog's original order. */
export function rankSearch(entries: readonly SearchEntry[], query: string, limit = 30): SearchEntry[] {
  const count = Math.max(0, Math.floor(limit));
  if (!count) return [];
  const phrase = folded(query);
  if (!phrase) return query.trim() ? [] : entries.slice(0, count);
  const terms = [...new Set(phrase.split(' '))];
  const hits: { entry: SearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const words = wordsFor(entry);
    let score = 0;
    for (const term of terms) {
      const value = Math.max(match(words.title, term) * 12, match(words.context, term) * 4, match(words.extra, term) * 2);
      if (!value) { score = 0; break; }
      score += value;
    }
    if (!score) continue;
    if (words.title === phrase) score += 150;
    else if (words.title.startsWith(phrase)) score += 60;
    else if (words.title.includes(phrase)) score += 35;
    hits.push({ entry, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, count).map(hit => hit.entry);
}
