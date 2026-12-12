// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { join } from 'node:path';
import type { MeetingApi } from '../shared/api.ts';
import type { Settings } from '../core/schemas.ts';
import { listMeetings, importMeetingText, importMeetingFile, meetingFromRecording, storeMeeting, getMeeting, deleteMeeting, updateMeeting, meetingDir, previewHandoff, approveHandoff, getProjectHandoff, listHandoffs, copyHandoff } from '../core/meeting-store.ts';
import { addSuggestions, reviewItem, setItemAside, suggestOutcomes } from '../core/meeting-review.ts';
import { engineDestination } from '../core/llm/destination.ts';
import { createProvider } from '../core/llm/index.ts';
import { readSent, withAudit } from '../core/llm/audit.ts';
import { assertLocalOnly } from '../core/settings.ts';
import { meetingEngine } from '../core/meeting-engine.ts';
import { keyEnv } from './keychain.ts';

export function meetingApi(root: () => string, settings: () => Settings, pick: () => Promise<string | null>, changed: () => void): MeetingApi {
  const active = new Map<string, AbortController>();
  const consent = (allowed: boolean) => { if (allowed !== true) throw new Error('Confirm permission to use this transcript before importing.'); };
  return {
    listMeetings: () => listMeetings(root()),
    getMeeting: id => getMeeting(root(), id),
    importMeeting: async (allowed, keepSpeakers, dropped) => {
      consent(allowed);
      const library = root();
      if (dropped) return (await storeMeeting(library, importMeetingText(dropped.name, dropped.text, keepSpeakers === true))).id;
      const path = await pick();
      if (!path) return null;
      return (await storeMeeting(library, await importMeetingFile(path, keepSpeakers === true))).id;
    },
    reviewRecording: async (id, allowed, keepSpeakers) => {
      consent(allowed);
      const library = root();
      return (await storeMeeting(library, await meetingFromRecording(library, id, keepSpeakers === true))).id;
    },
    deleteMeeting: async (id, version) => {
      active.get(id)?.abort();
      await deleteMeeting(root(), id, version);
    },
    getMeetingSends: async id => readSent(join(await meetingDir(root(), id), 'sent.jsonl')),
    setMeetingItemAside: (id, version, item, aside, edits) => updateMeeting(root(), id, version, current => setItemAside(current, item, aside, edits)),
    saveMeetingItem: (id, version, item) => updateMeeting(root(), id, version, m => reviewItem(m, item)),
    getMeetingEngine: async () => meetingEngine(settings()),
    cancelMeetingAnalysis: async id => { active.get(id)?.abort(); },
    analyzeMeeting: async (id, version, token) => {
      const library = root();
      const guard = () => {
        const s = settings();
        const info = meetingEngine(s);
        if (root() !== library || !info.allowed || token !== info.token) throw new Error('The model destination changed or is unavailable. Review the current destination before sending.');
        assertLocalOnly(s, [s.engines.reasoning]);
        return s.engines.reasoning;
      };
      const cfg = guard();
      if (active.has(id)) throw new Error('This meeting is already being analyzed.');
      const controller = new AbortController();
      active.set(id, controller);
      try {
        const meeting = await getMeeting(library, id);
        if (meeting.version !== version) throw new Error('This meeting changed. Reopen the review.');
        const log = join(await meetingDir(library, id), 'sent.jsonl');
        const env = { ...process.env, ...await keyEnv([cfg]) };
        const audited = withAudit(createProvider(cfg, { env }), log, engineDestination(cfg));
        const suggestions = await suggestOutcomes(meeting, {
          ...audited, generate: req => {
            guard();
            return audited.generate(req);
          }
        }, controller.signal);
        controller.signal.throwIfAborted();
        return await updateMeeting(library, id, version, current => addSuggestions(current, suggestions));
      } finally { active.delete(id); }
    },
    previewMeetingHandoff: route => previewHandoff(root(), route),
    approveMeetingHandoff: async (route, token) => {
      const result = await approveHandoff(root(), route, token);
      changed();
      return result;
    },
    getProjectHandoff: (project, name) => getProjectHandoff(root(), project, name),
    listProjectHandoffs: project => listHandoffs(root(), project),
    copyProjectHandoff: (project, name, target, token) => copyHandoff(root(), project, name, target, token),
  };
}
