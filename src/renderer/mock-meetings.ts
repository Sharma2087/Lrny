// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { AgentFolderLink, MeetingApi } from '../shared/api.ts';
import type { MeetingReview, TranscriptSegment } from '../core/schemas.ts';
import { parseSubtitles } from '../core/asr/subtitles.ts';
import { renderHandoff } from '../core/export/meeting-handoff.ts';
import { LIBRARY, REVIEW_SAMPLE } from './mock-data.ts';

export function mockMeetings(empty: boolean, folders: (slug: string) => AgentFolderLink[], source: (id: string) => { title: string; cues: TranscriptSegment[] }, changed: () => void): MeetingApi {
  const reviews = new Map<string, MeetingReview>();
  const files = new Map<string, Map<string, { title: string; markdown: string }>>();
  if (!empty) reviews.set(REVIEW_SAMPLE.id, structuredClone(REVIEW_SAMPLE));
  const get = (id: string, version?: number) => {
    const m = reviews.get(id);
    if (!m || (version !== undefined && version !== m.version)) throw new Error('Reopen the current meeting review.');
    return m;
  };
  const start = (allowed: boolean, names: boolean, title: string, cues: TranscriptSegment[]) => {
    if (!allowed) throw new Error('Permission is required.');
    const m = structuredClone(REVIEW_SAMPLE);
    m.id = crypto.randomUUID();
    m.createdAt = new Date().toISOString();
    m.title = title;
    m.items = [];
    m.transcript.segments = cues.map(s => ({ ...s, speaker: names ? s.speaker : null }));
    reviews.set(m.id, m);
    return m.id;
  };
  const preview: MeetingApi['previewMeetingHandoff'] = async r => {
    const m = get(r.id, r.version);
    const item = m.items.find(i => i.id === r.item && !i.savedTo && !m.setAside?.includes(i.id));
    if (!item) throw new Error('Choose a private outcome.');
    const { name, markdown } = renderHandoff(item);
    return { name, markdown, path: LIBRARY + '/projects/' + r.project + '/handoffs/' + name + '/SKILL.md', token: JSON.stringify(r) };
  };
  return {
    listMeetings: async () => [...reviews.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(({ id, title, createdAt }) => ({ id, title, createdAt })),
    importMeeting: async (c, n, d) => d ? start(c, n, d.name, parseSubtitles(d.text, d.name)) : start(c, n, REVIEW_SAMPLE.title, REVIEW_SAMPLE.transcript.segments),
    reviewRecording: async (id, c, n) => {
      const r = source(id);
      return start(c, n, r.title, r.cues);
    },
    getMeeting: async id => structuredClone(get(id)),
    deleteMeeting: async (id, v) => {
      get(id, v);
      reviews.delete(id);
    },
    getMeetingSends: async () => ({ requests: 0, failed: 0, images: 0, characters: 0, where: [], first: null, last: null }),
    setMeetingItemAside: async (id, v, item, aside, edits) => {
      const m = get(id, v);
      const index = m.items.findIndex(row => row.id === item && !row.savedTo);
      if (index < 0 || (edits && (!aside || edits.id !== item))) throw new Error('Choose a private outcome to set aside.');
      if (edits) m.items[index] = structuredClone({ ...edits, savedTo: null });
      const ids = new Set(m.setAside);
      if (aside) ids.add(item); else ids.delete(item);
      m.setAside = [...ids];
      m.version++;
      return structuredClone(m);
    },
    saveMeetingItem: async (id, v, item) => {
      const m = get(id, v);
      const i = m.items.findIndex(row => row.id === item.id);
      if (i < 0) m.items.push(structuredClone(item)); else m.items[i] = structuredClone(item);
      m.version++;
      return structuredClone(m);
    },
    getMeetingEngine: async () => ({ token: 'preview', label: 'Preview model · on this computer', local: true, allowed: true }),
    analyzeMeeting: async (id, v) => {
      const m = get(id, v);
      if (!m.items.length && m.transcript.segments.length === REVIEW_SAMPLE.transcript.segments.length) m.items = structuredClone(REVIEW_SAMPLE.items);
      m.version++;
      return structuredClone(m);
    },
    cancelMeetingAnalysis: async () => { },
    previewMeetingHandoff: preview,
    approveMeetingHandoff: async (r, token) => {
      const p = await preview(r);
      if (token !== p.token) throw new Error('Preview again.');
      const m = get(r.id, r.version);
      const item = m.items.find(i => i.id === r.item)!;
      item.savedTo = r.project;
      const dest = files.get(r.project) ?? new Map();
      dest.set(p.name, { title: item.title, markdown: p.markdown });
      files.set(r.project, dest);
      m.version++;
      changed();
      return structuredClone(m);
    },
    getProjectHandoff: async (project, name) => {
      const f = files.get(project)?.get(name);
      if (!f) throw new Error('Missing handoff.');
      return { name, markdown: f.markdown, path: LIBRARY + '/projects/' + project + '/handoffs/' + name + '/SKILL.md', token: 'preview' };
    },
    listProjectHandoffs: async project => [...(files.get(project) ?? [])].map(([name, f]) => ({ name, title: f.title })),
    copyProjectHandoff: async (project, name, t, token) => {
      if (!folders(project).some(f => f.path === t.folder && f.options[t.agent])) throw new Error('Choose a linked folder.');
      const f = files.get(project)?.get(name);
      if (!f) throw new Error('Missing file.');
      const path = t.folder + '/.' + t.agent + '/skills/' + name + '/SKILL.md';
      if (token !== undefined && token !== path) throw new Error('Preview again.');
      return { name, markdown: f.markdown, path, token: path };
    }
  };
}
