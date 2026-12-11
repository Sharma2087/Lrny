// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Hash routes: #/library, #/recording/<id>, #/workflow/<slug>[/<tab>], #/project/<slug>[/<tab>], #/record, #/import,
// #/settings[/<section>].

export type LibraryCollection = 'workflows' | 'projects' | 'recordings';
export type WorkflowTab = 'steps' | 'knowledge' | 'automation' | 'files';
export type ProjectTab = 'knowledge' | 'ask' | 'questions' | 'automation' | 'agents' | 'recordings';
export type SettingsSection = 'engines' | 'privacy' | 'recording' | 'agents' | 'library' | 'advanced' | 'policy';
export type NavItem = 'library' | 'record' | 'import' | 'meetings' | 'teleprompter' | 'settings';

export type RecordMode = 'screen' | 'link';
export type ReviewFlow = 'review' | 'answer';
export type AnswerScope = 'questions' | 'assumptions';
export type FactScope = 'flagged' | 'drafts';

export type Route =
  | { view: 'library'; collection?: LibraryCollection }
  | { view: 'recording'; id: string; noteId?: string }
  | { view: 'workflow'; slug: string; tab: WorkflowTab; flow?: ReviewFlow; scope?: AnswerScope; nodeId?: string; questionId?: string }
  | { view: 'project'; slug: string; tab: ProjectTab; flow?: ReviewFlow; scope?: FactScope | AnswerScope; factId?: string; askId?: string }
  | { view: 'record'; mode?: RecordMode }
  | { view: 'meetings'; id?: string }
  | { view: 'teleprompter' }
  | { view: 'import' }
  | { view: 'settings'; section: SettingsSection };

const TABS: readonly WorkflowTab[] = ['steps', 'knowledge', 'automation', 'files'];
const PROJECT_TABS: readonly ProjectTab[] = ['knowledge', 'ask', 'questions', 'automation', 'agents', 'recordings'];
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['engines', 'privacy', 'recording', 'agents', 'library', 'advanced', 'policy'];
/** Section names from earlier versions, so old links still land in the right place. */
const SETTINGS_ALIASES: Record<string, SettingsSection> = { speech: 'recording', capture: 'recording', integrations: 'agents' };

export function parseHash(hash: string): Route {
  const [path = '', query] = hash.split('?');
  const params = new URLSearchParams(query);
  const request = params.get('flow');
  const scope = params.get('scope');
  const answer = request === 'answer' && (scope === 'questions' || scope === 'assumptions') ? { scope: scope as AnswerScope } : {};
  const facts = request === 'review' && (scope === 'flagged' || scope === 'drafts') ? { scope: scope as FactScope } : {};
  const flow = request === 'review' || request === 'answer' ? { flow: request as ReviewFlow } : {};
  let parts: string[];
  try {
    parts = path.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  } catch {
    return { view: 'library' };
  }
  const [head, a, b] = parts;
  const noteId = params.get('note');
  const nodeId = !request && (!b || b === 'steps') && params.get('step');
  const questionId = !request && b === 'automation' && params.get('question');
  const askId = !request && b === 'ask' && params.get('ask');
  const factId = !request && (!b || b === 'knowledge') && params.get('fact');
  const mode = params.get('mode');
  switch (head) {
    case 'library':
      return a === 'workflows' || a === 'recordings' || a === 'projects' ? { view: 'library', collection: a } : { view: 'library' };
    case 'recording':
      return a ? { view: 'recording', id: a, ...(noteId ? { noteId } : {}) } : { view: 'library' };
    case 'workflow':
      return a ? { view: 'workflow', slug: a, tab: TABS.includes(b as WorkflowTab) ? (b as WorkflowTab) : 'steps', ...flow, ...answer, ...(nodeId ? { nodeId } : {}), ...(questionId ? { questionId } : {}) } : { view: 'library' };
    case 'project':
      return a ? { view: 'project', slug: a, tab: PROJECT_TABS.includes(b as ProjectTab) ? (b as ProjectTab) : 'knowledge', ...flow, ...answer, ...facts, ...(factId ? { factId } : {}), ...(askId ? { askId } : {}) } : { view: 'library' };
    case 'record':
      return mode === 'link' || mode === 'screen' ? { view: 'record', mode } : { view: 'record' };
    case 'meetings':
      return a ? { view: 'meetings', id: a } : { view: 'meetings' };
    case 'teleprompter':
      return { view: 'teleprompter' };
    case 'import':
      return { view: 'import' };
    case 'settings':
      return { view: 'settings', section: SETTINGS_SECTIONS.includes(a as SettingsSection) ? (a as SettingsSection) : (SETTINGS_ALIASES[a ?? ''] ?? 'engines') };
    default:
      return { view: 'library' };
  }
}

function query(fields: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value) params.set(name, value);
  return params.size ? '?' + params.toString() : '';
}

export function routeHash(r: Route): string {
  const enc = encodeURIComponent;
  switch (r.view) {
    case 'library':
      return r.collection ? '#/library/' + r.collection : '#/library';
    case 'recording':
      return `#/recording/${enc(r.id)}${query({ note: r.noteId })}`;
    case 'workflow':
      return `#/workflow/${enc(r.slug)}${r.tab === 'steps' ? '' : `/${r.tab}`}${query({ flow: r.flow, scope: r.scope, step: r.nodeId, question: r.questionId })}`;
    case 'project':
      return `#/project/${enc(r.slug)}${r.tab === 'knowledge' ? '' : `/${r.tab}`}${query({ flow: r.flow, scope: r.scope, fact: r.factId, ask: r.askId })}`;
    case 'meetings':
      return '#/meetings' + (r.id ? '/' + enc(r.id) : '');
    case 'record':
      return '#/record' + query({ mode: r.mode });
    case 'settings':
      return `#/settings${r.section === 'engines' ? '' : `/${r.section}`}`;
    default:
      return `#/${r.view}`;
  }
}

export function navItemOf(r: Route): NavItem {
  if (r.view === 'recording' || r.view === 'workflow' || r.view === 'project') return 'library';
  return r.view;
}
