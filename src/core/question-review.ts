// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Pure review model. Screens, quotes and agent replies are evidence, never authorization.
import type { Fact, Knowledge, OwnerQuestion, Project, Workflow, WorkflowNode } from './schemas.ts';
import { activeFacts, addOwnerFact, factState } from './knowledge.ts';
import { confirmNode, issuesByNode, touch } from './review.ts';
import { stepAccess } from './service-access.ts';
import { neutralize, oneLine } from './export/sanitize.ts';

export const questionLimits = { questions: 200, frames: 12 } as const;

export interface ReviewQuestion {
  key: string;
  text: string;
  nodes: string[];
  quote: string | null;
  recommendation: string | null;
  why: string | null;
}
export interface Passage { label: string; text: string }
export interface CheckInput { question: string; steps: string[]; sources: Passage[] }
export interface CheckReply { answer: string | null; source: string | null; missing: string | null }
export interface CheckRoute { label: string; local: boolean; token: string; allowed: boolean }
export interface QuestionExport { slug: string; version: number; keys: string[]; frames: string[] }

export function openQuestions(wf: Workflow, owner: readonly OwnerQuestion[]): ReviewQuestion[] {
  const recorded = wf.knowledge.flatMap(k => k.question?.trim() && !k.answer?.trim() ? [{
    key: 'recorded:' + k.id, text: k.question, nodes: k.nodeIds, quote: k.quote, recommendation: null, why: null,
  }] : []);
  return [...recorded, ...owner.filter(q => q.status === 'open').map(q => ({
    key: 'owner:' + q.id, text: q.question, nodes: q.nodeId ? [q.nodeId] : [], quote: null, recommendation: q.assumption, why: q.why,
  }))];
}

/** Reuse an explicitly saved answer as a project draft, without changing existing facts. */
export function proposeAnswer(project: Project, wf: Workflow, id: string) {
  const found = wf.knowledge.filter(k => k.id === id);
  const k = found[0];
  if (wf.status !== 'approved' || found.length !== 1 || !k?.question || !k.answer?.trim() || !k.answerer)
    throw new Error('Choose a saved answer on an approved workflow.');
  if (activeFacts(project).some(f => f.question && exact(f.question) === exact(k.question!)))
    throw new Error('This project already has that question. Check the existing fact before changing it.');
  const added = addOwnerFact(project, { question: neutralize(k.question), answer: neutralize(k.answer), by: neutralize(k.answerer) });
  const fact = added.project.facts.find(f => f.id === added.factId)!;
  fact.status = 'draft';
  fact.approvedAt = null;
  fact.history[0]!.approvedAt = null;
  fact.history[0]!.note = 'Proposed from ' + neutralize(wf.slug) + ' · version ' + wf.version + ' · ' + neutralize(k.id);
  return added.project;
}

export function answerRecorded(wf: Workflow, key: string, answer: string, by: string | null): Workflow {
  const matches = wf.knowledge.filter(k => 'recorded:' + k.id === key);
  const k = matches[0];
  if (matches.length !== 1 || !k?.question || k.answer?.trim() || !answer.trim()) throw new Error('This question changed. Reopen the review.');
  const update: Knowledge = { ...k, kind: 'qa', answer: answer.trim(), text: answer.trim(), answerer: by?.trim() || 'Reviewer' };
  return touch({ ...wf, knowledge: wf.knowledge.map(item => item === k ? update : item) });
}

const exact = (s: string) => s.normalize('NFC').trim();
function usable(f: Fact): boolean {
  const { stale, lastSeen } = factState(f);
  return f.status === 'approved' && !stale && !!lastSeen && Number.isFinite(Date.parse(lastSeen)) &&
    !f.flags.length && !f.text.includes('[secret removed]') && !!f.text.trim() && f.text === neutralize(f.text);
}

// Keep identifiers, punctuation, capitalization and operators intact. A close match is never an answer.
export function projectEvidence(project: Project | null) {
  const groups = new Map<string, Fact[]>();
  for (const f of project ? activeFacts(project) : []) {
    if (!f.question) continue;
    const key = exact(f.question);
    const group = groups.get(key) ?? [];
    group.push(f);
    groups.set(key, group);
  }
  const safe = (f: Fact) => usable(f) && (!f.question || groups.get(exact(f.question))!.every(other =>
    other.kind === 'qa' && usable(other) && exact(other.text) === exact(f.text)));
  const facts = project ? activeFacts(project).filter(safe) : [];
  const match = (q: ReviewQuestion, wf: Workflow) => {
    const f = groups.get(exact(q.text))?.[0];
    if (!f || !safe(f) || f.kind !== 'qa' || q.recommendation && exact(q.recommendation) !== exact(f.text)) return null;
    if (wf.knowledge.some(k => k.question && exact(k.question) === exact(q.text) && k.answer && exact(k.answer) !== exact(f.text))) return null;
    if (/\b(allow|permission|approved?|authorize|access|credentials?|password|token|grant|confirm|can I|may I|should I)\b/i.test(q.text)) return null;
    if (q.nodes.some(id => {
      const n = wf.nodes.find(n => n.id === id);
      return !n || n.type === 'decision' || n.serviceAlternatives?.length || stepAccess(n).operations.some(op => op !== 'read');
    })) return null;
    return f;
  };
  return { facts, match };
}

function related(wf: Workflow, q: ReviewQuestion) {
  return wf.nodes.filter(n => q.nodes.includes(n.id));
}

const clean = (text: string) => oneLine(neutralize(text));
const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu)?.filter(w =>
  !/^(the|what|where|how|when|which|this|for|and|who|why|are|does|can|that|from|only|there|these|was|with|any|our|will|not|should|has|have|had|use|could|would|about|all|into|may)$/.test(w)) ?? []);

/** One user-selected document. Rank passages locally, with no execution, crawling or background submission. */
export function indexNotes(raw: string) {
  if (raw.length > 1_000_000 || raw.includes('\0') || !raw.trim()) throw new Error('Choose a nonempty plain text or Markdown file up to 1 MB.');
  const passages = neutralize(raw).replace(/\r\n?/g, '\n').split(/\n(?:[ \t]*\n|(?=#{1,6} ))/u)
    .flatMap(p => p.match(/[\s\S]{1,600}/gu) ?? []).map(p => clean(p)).filter(Boolean)
    .map(text => ({ text, terms: words(text) }));
  return (question: string) => {
    const query = [...words(question)].slice(0, 40);
    if (!query.length) return [];
    const phrase = clean(question);
    return passages.map(({ text, terms }) => ({
      text, score: query.reduce((n, w) => n + Number(terms.has(w)), 0) + (text.includes(phrase) ? 10 : 0),
    })).filter(p => p.score >= Math.min(2, query.length))
      .sort((a, b) => b.score - a.score || a.text.length - b.text.length).slice(0, 3).map(p => p.text);
  };
}

export function checkInput(wf: Workflow, q: ReviewQuestion, facts: Fact[], excerpt = ''): CheckInput {
  const nodes = related(wf, q);
  const steps = nodes.slice(0, 4).map(n => clean([n.app, n.title].filter(Boolean).join(' · ')).slice(0, 300));
  const sources: Passage[] = [];
  const add = (label: string, text?: string | null) => {
    const line = clean(text || '');
    if (line && line.length <= 2000 && line !== clean(q.text) && !sources.some(p => p.text === line)) sources.push({ label, text: line });
  };
  add('Project excerpt', excerpt);
  add('Recorded question', q.quote);
  for (const n of nodes) {
    for (const e of n.evidence) {
      if (sources.length >= 6) break;
      if (e.grade !== 'low') add('Step citation' + (e.t === null ? '' : ' · ' + Math.floor(e.t) + ' s'), e.quote);
    }
  }
  const terms = words(q.text);
  const ranked = facts.filter(f => f.sources.every(s => {
    const ref = s.learning?.step;
    return !ref || (ref.workflow === wf.slug && ref.version === wf.version && nodes.some(n => n.id === ref.node));
  })).map(f => {
    const bag = words((f.question ?? '') + ' ' + f.text);
    return { f, score: [...terms].filter(w => bag.has(w)).length + (f.question && exact(f.question) === exact(q.text) ? 100 : 0) };
  }).filter(o => o.score).sort((a,b) => b.score - a.score);
  for (const { f } of ranked.slice(0, 4)) add('Approved fact · ' + clean(f.id).slice(0, 80), [f.question, f.text].filter(Boolean).join(' '));
  return { question: clean(q.text).slice(0, 1200), steps, sources };
}

export function citedFrames(wf: Workflow, q: ReviewQuestion) {
  const ids = new Set(wf.sources.map(s => s.recordingId));
  const frames = new Set<string>();
  for (const n of related(wf, q)) for (const e of n.evidence) {
    const id = e.recordingId ?? (ids.size === 1 ? wf.sources[0]?.recordingId : null);
    if (e.frameId && id && ids.has(id) && !id.includes('/') && !e.frameId.includes('/')) frames.add(id + '/' + e.frameId);
  }
  return [...frames];
}

export function reviewFrame(wf: Workflow, n: WorkflowNode, frames: Record<string, string>) {
  for (const e of n.evidence) {
    const id = e.recordingId ?? (wf.sources.length === 1 ? wf.sources[0]?.recordingId : null);
    if (e.kind !== 'screen' || e.grade !== 'high' || !e.frameId || !id || !wf.sources.some(s => s.recordingId === id)) continue;
    const url = frames[id + '/' + e.frameId];
    if (url) return url;
  }
  return null;
}

// An optional compact review for straightforward, well evidenced reads. Never infer consent for a change.
export function groupedReads(wf: Workflow, open: ReviewQuestion[], frames: Record<string, string>): WorkflowNode[] {
  if (wf.status !== 'draft') return [];
  const flags = issuesByNode(wf);
  return wf.nodes.filter(n => {
    if (n.type !== 'action' || n.action !== 'read' || n.confirmed || n.confidence < 0.9 || n.question || n.value ||
        flags.has(n.id) || open.some(q => q.nodes.includes(n.id)) || wf.knowledge.some(k => k.nodeIds.includes(n.id) && k.question) ||
        wf.edges.filter(e => e.from === n.id).length !== 1 || wf.edges.some(e => (e.from === n.id || e.to === n.id) && e.label)) return false;
    const access = stepAccess(n);
    if (!n.serviceUse?.operations.includes('read') || access.operations.some(op => op !== 'read') || access.unknowns.length) return false;
    return !!reviewFrame(wf, n, frames);
  });
}

export function confirmReads(wf: Workflow, questions: ReviewQuestion[], frames: Record<string, string>, ids: string[]) {
  const eligible = new Set(groupedReads(wf, questions, frames).map(n => n.id));
  if (!ids.length || ids.some(id => !eligible.has(id))) throw new Error('These steps changed. Review the latest steps.');
  return ids.reduce((next, id) => confirmNode(next, id), wf);
}

export interface CheckRequest { slug: string; version: number; key: string; excerpt: string }
export interface CheckPreview { input: CheckInput; route: CheckRoute }
export interface AgentSuggestion { key: string; answer: string | null; source: string | null; next: string | null }

/** Agent replies are untrusted proposals. A missing source cannot fill an answer. */
export function readSuggestions(text: string, wf: Workflow, questions: ReviewQuestion[]): AgentSuggestion[] {
  if (wf.status !== 'approved' || text.length > 200_000) throw new Error('Use a reply under 200,000 characters for an approved workflow.');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Paste only the JSON reply from your agent.'); }
  if (data?.workflow !== wf.slug || data.version !== wf.version || !Array.isArray(data.items) || !data.items.length || data.items.length > questionLimits.questions)
    throw new Error('Check the workflow and version. This reply must refer to the current review.');
  const remaining = new Set(questions.map(q => q.key));
  const field = (s: unknown) => {
    if (s === null) return null;
    if (typeof s !== 'string' || s.length > 2000 || s !== neutralize(s)) throw new Error('Remove sensitive or unsupported text from the reply.');
    return oneLine(s) || null;
  };
  return data.items.map((item: AgentSuggestion) => {
    if (!remaining.delete(item?.key)) throw new Error('A question is unknown, repeated or already answered.');
    const answer = field(item.answer), source = field(item.source), next = field(item.next);
    if ((answer && !source) || (!answer && !next)) throw new Error('Each proposal needs a citation or a next check for an open question.');
    return { key: item.key, answer, source, next };
  });
}
