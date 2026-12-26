// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Project knowledge: pure functions over a project's facts, shared by the pipeline, main, the MCP server and the
// renderer (so no Node imports here). A recording's notes become new items; the reconcile stage pairs them with the
// existing facts and applyReconcile() merges them: repeated facts gain a source, revised facts get a new version and a
// "changed" flag, conflicting facts are both flagged. Every merged or edited fact needs a person's approval again
// before agents rely on it.
import { speechCitation } from './transcript-speakers.ts';
import { contentKey } from './util/content-key.ts';
import { STALE_DAYS } from './constants.ts';
import type { Fact, FactFlag, FactKind, FactSource, MeetingNotes, Project, ReconcileResult, Session, TranscriptSegment } from './schemas.ts';

export type Now = Date | string | number;

function iso(now: Now = new Date()): string {
  return (now instanceof Date ? now : new Date(now)).toISOString();
}

const norm = (s: string | null | undefined) => (s ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

export const FACT_KIND_LABEL: Record<FactKind, string> = {
  decision: 'Decision',
  action: 'Action item',
  fact: 'Fact',
  rule: 'Rule',
  risk: 'Risk',
  qa: 'Answered question',
};

/** Section order wherever facts are listed. */
export const FACT_KIND_ORDER: readonly FactKind[] = ['decision', 'action', 'rule', 'fact', 'risk', 'qa'];

/** One item from a recording's notes, before it is merged into a project. */
export interface NewItem {
  /** N1, N2, … in notes order (stable for a given notes file). */
  id: string;
  kind: FactKind;
  text: string;
  question: string | null;
  owner: string | null;
  due: string | null;
  source: FactSource;
}

export function itemsFromNotes(notes: MeetingNotes, session: Pick<Session, 'id' | 'title' | 'createdAt'> & { recordedAt?: string | null }, transcript: readonly TranscriptSegment[] = []): NewItem[] {
  const out: NewItem[] = [];
  const src = (t: number | null, speaker: string | null, quote: string | null): FactSource => ({
    learning: null,
    recordingId: session.id,
    recordingTitle: session.title,
    recordedAt: session.recordedAt ?? session.createdAt,
    t,
    speaker,
    quote,
  });
  const push = (item: Omit<NewItem, 'id'>) => {
    if (item.text.trim()) out.push({ ...item, id: `N${out.length + 1}` });
  };
  for (const d of notes.decisions) push({ kind: 'decision', text: d.text, question: null, owner: null, due: null, source: src(d.t, d.madeBy, d.quote) });
  for (const a of notes.actions) {
    const speaker = a.quote && a.t !== null ? speechCitation(transcript, a.t, a.quote)?.speaker ?? null : null;
    push({ kind: 'action', text: a.text, question: null, owner: a.owner, due: a.due, source: src(a.t, speaker, a.quote) });
  }
  for (const f of notes.facts) push({ kind: f.kind, text: f.text, question: null, owner: null, due: null, source: src(f.t, f.speaker, f.quote) });
  for (const q of notes.qa) {
    if (!q.answer) continue;
    push({ kind: 'qa', text: q.answer, question: q.question, owner: null, due: null, source: src(q.answerT ?? q.t, q.answerer, null) });
  }
  return out;
}

function differsOnLimit(a: string, b: string): boolean {
  const limits = (s: string) => s.match(/(?:[<>]=?|[≤≥])\s*[+-]?\d+(?:[.,]\d+)?/gu)?.map(v => v.replace(/\s/g, '')).sort();
  const old = limits(a), next = limits(b);
  return !!old && !!next && JSON.stringify(old) !== JSON.stringify(next);
}

/** Facts a reconcile compares against and agents can see (everything not rejected). */
export function activeFacts(p: Project): Fact[] {
  return p.facts.filter((f) => f.status !== 'rejected');
}

export interface FactState {
  /** Another fact says otherwise; a person must settle it. */
  disputed: boolean;
  /** A later recording revised it; the new version waits for review. */
  changed: boolean;
  /** Approved, but nothing has confirmed it for STALE_DAYS. */
  stale: boolean;
  /** When it was last said (the newest source's recording date). */
  lastSeen: string | null;
}

export function factState(f: Fact, now: Now = new Date()): FactState {
  const lastSeen = f.sources.reduce<string | null>((max, s) => (!max || s.recordedAt > max ? s.recordedAt : max), null);
  const ageDays = lastSeen ? (new Date(iso(now)).getTime() - new Date(lastSeen).getTime()) / 86_400_000 : 0;
  return {
    disputed: f.flags.some((x) => x.kind === 'contradicts'),
    changed: f.flags.some((x) => x.kind === 'changed'),
    stale: f.status === 'approved' && ageDays > STALE_DAYS,
    lastSeen,
  };
}

/** Current facts that cite one recording. A repeated rule can have sources from several demos. */
export function recordingFacts(project: Project, recordingId: string) {
  const priority = (f: Fact) => f.flags.length ? 0 : f.status === 'draft' ? 1 : 2;
  return activeFacts(project)
    .filter(f => f.sources.some(s => s.recordingId === recordingId))
    .sort((a, b) => priority(a) - priority(b))
    .map(f => ({ id: f.id, title: f.question || f.text, status: f.flags.length ? 'flagged' as const : f.status }));
}

/** Drafts with no open flag: what "Approve all ready" approves. */
export function readyFacts(p: Project): Fact[] {
  return p.facts.filter((f) => f.status === 'draft' && !f.flags.length && !f.sources.some(s => s.learning));
}

export function nextFactId(p: Project): string {
  let max = 0;
  for (const f of p.facts) {
    const m = /^k(\d+)$/.exec(f.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `k${max + 1}`;
}

function sameSource(a: FactSource, b: FactSource): boolean {
  return a.recordingId === b.recordingId && a.t === b.t && a.speaker === b.speaker && contentKey(a.quote) === contentKey(b.quote);
}

function addSource(f: Fact, s: FactSource): FactSource[] {
  return f.sources.some((x) => sameSource(x, s)) ? f.sources : [...f.sources, s];
}

function createFact(id: string, item: NewItem, at: string, flags: FactFlag[] = []): Fact {
  return {
    id,
    kind: item.kind,
    text: item.text.trim(),
    question: item.question,
    owner: item.owner,
    due: item.due,
    status: 'draft',
    version: 1,
    history: [{ approvedAt: null, version: 1, text: item.text.trim(), owner: item.owner, due: item.due, at, recordingId: item.source.recordingId, change: 'created', note: null }],
    sources: [item.source],
    flags,
    createdAt: at,
    updatedAt: at,
    approvedAt: null,
  };
}

export interface ReconcileOutcome {
  project: Project;
  added: number;
  confirmed: number;
  updated: number;
  conflicts: number;
}

/** Discard a pairing when the wording the engine compared was edited in the meantime. An unpaired item becomes a separate draft. */
export function currentPairs(before: Project, latest: Project, pairs: ReconcileResult['pairs']): ReconcileResult['pairs'] {
  const compared = new Map(before.facts.map(f => [f.id, f.version]));
  const current = new Map(latest.facts.map(f => [f.id, f.version]));
  return pairs.filter(p => !p.existingId || (compared.has(p.existingId) && compared.get(p.existingId) === current.get(p.existingId)));
}

/**
 * Merges one recording's items into the project, following the model's pairing (`pairs`). Pairs that name an
 * unknown or rejected fact, and items without a pair, are added as new facts.
 */
export function applyReconcile(project: Project, items: readonly NewItem[], pairs: ReconcileResult['pairs'], now: Now = new Date()): ReconcileOutcome {
  const at = iso(now);
  const facts = project.facts.map((f) => ({ ...f }));
  const byId = new Map(facts.map((f) => [f.id, f] as const));
  const pairOf = new Map(pairs.map((p) => [p.newId, p] as const));
  const out = { added: 0, confirmed: 0, updated: 0, conflicts: 0 };
  let next = Number(nextFactId(project).slice(1));
  const freshId = () => `k${next++}`;

  for (const item of items) {
    const pair = pairOf.get(item.id);
    const candidate = pair?.existingId ? byId.get(pair.existingId) : undefined;
    // Model output can invent an ID that wasn't in the comparison. Never attach
    // a recording to a private import or to a lesson for a particular graph step.
    const excluded = item.source.recordingId && candidate?.sources.some(s => s.learning && (s.learning.step || candidate.status !== 'approved'));
    const existing = excluded ? undefined : candidate;
    let relation = existing && existing.status !== 'rejected' ? (pair?.relation ?? 'new') : 'new';
    // Only a fact of the same kind can be the same or revised; any kind can be contradicted.
    if (existing && existing.kind !== item.kind && relation !== 'contradicts') relation = 'new';
    // Matching words alone do not confirm a reassignment, deadline change
    // or an answer to a different question. Keep ambiguous matches for review.
    const changesContext = existing && (
      (item.owner && item.owner !== existing.owner) || (item.due && item.due !== existing.due) ||
      (item.kind === 'qa' && contentKey(item.question) !== contentKey(existing.question)));
    if (existing && relation === 'same') {
      if (item.kind === 'qa' && changesContext) relation = 'new';
      if (item.kind === 'action' && changesContext) {
        const conflicts = (item.owner && existing.owner && item.owner !== existing.owner) ||
          (item.due && existing.due && item.due !== existing.due);
        if (conflicts) relation = 'contradicts';
        else if (existing.status === 'approved') relation = 'new';
      }
      // An explicit comparison that changed is never evidence confirming the old limit.
      if (relation === 'same' && differsOnLimit(existing.text, item.text)) relation = 'contradicts';
    }
    // An older recording can't revise what a newer one said: a person decides which is right.
    if (existing && relation === 'updates' && item.source.recordedAt < (factState(existing).lastSeen ?? '')) relation = 'contradicts';
    if (!existing || relation === 'new') {
      const f = createFact(freshId(), item, at);
      facts.push(f);
      byId.set(f.id, f);
      out.added++;
      continue;
    }
    const note = pair?.note?.trim() || null;
    if (relation === 'same' || (relation === 'updates' && !changesContext && contentKey(existing.text) === contentKey(item.text))) {
      existing.sources = addSource(existing, item.source);
      // What agents see of an approved fact changes only through a person: only drafts get the missing details.
      if (existing.status !== 'approved') {
        existing.owner ??= item.owner;
        existing.due ??= item.due;
      }
      existing.updatedAt = at;
      out.confirmed++;
      continue;
    }
    if (relation === 'updates') {
      const version = existing.version + 1;
      existing.flags = [
        ...existing.flags.filter((x) => x.kind !== 'changed'),
        { kind: 'changed', factId: null, recordingId: item.source.recordingId, note: `Was: “${existing.text}”${note ? ` — ${note}` : ''}`, at },
      ];
      existing.history = [...recordApproval(existing), { approvedAt: null, version, text: item.text.trim(), owner: item.owner ?? existing.owner, due: item.due ?? existing.due, at, recordingId: item.source.recordingId, change: 'updated', note }];
      existing.version = version;
      existing.text = item.text.trim();
      existing.owner = item.owner ?? existing.owner;
      existing.due = item.due ?? existing.due;
      existing.question = item.question ?? existing.question;
      existing.sources = addSource(existing, item.source);
      existing.status = 'draft';
      existing.approvedAt = null;
      existing.updatedAt = at;
      out.updated++;
      continue;
    }
    // contradicts: both stay, both are flagged, a person settles it.
    const id = freshId();
    const f = createFact(id, item, at, [{ kind: 'contradicts', factId: existing.id, recordingId: item.source.recordingId, note: note ?? `Says otherwise than ${existing.id}.`, at }]);
    existing.flags = [...existing.flags, { kind: 'contradicts', factId: id, recordingId: item.source.recordingId, note: note ?? `A later recording says otherwise (${id}).`, at }];
    existing.updatedAt = at;
    facts.push(f);
    byId.set(id, f);
    out.added++;
    out.conflicts++;
  }
  return { project: { ...project, facts, updatedAt: at }, ...out };
}

/** A person's review of one fact. */
export type FactReview = { expectedUpdatedAt?: string; expectedOtherUpdatedAt?: string } & (
  | { type: 'approve' }
  | { type: 'reject' }
  /** Back to draft (from approved or rejected). */
  | { type: 'reopen' }
  | { type: 'edit'; text: string; owner: string | null; due: string | null; asDraft?: boolean }
  /** Settles a contradiction between this fact and `other`: keep this one, the other one, or both. */
  | { type: 'resolve'; other: string; keep: 'this' | 'other' | 'both' }
  /** Accepts a "changed" flag (the new version is right); the fact stays a draft until approved. */
  | { type: 'accept-change' }
);

function recordApproval(f: Fact, at = f.status === 'approved' ? f.approvedAt : null): Fact['history'] {
  if (!at) return f.history;
  return f.history.map(v => v.version === f.version ? { ...v, approvedAt: v.approvedAt ?? at } : v);
}

const trimOrNull = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);

/** Applies a review. Throws (with what to do instead) when the review isn't possible yet. */
export function reviewFact(project: Project, factId: string, review: FactReview, now: Now = new Date()): Project {
  const at = iso(now);
  const fact = project.facts.find((f) => f.id === factId);
  if (!fact) throw new Error(`There is no fact ${factId} in this project. Reload the project and try again.`);
  if (review.expectedUpdatedAt !== undefined && review.expectedUpdatedAt !== fact.updatedAt) throw new Error('This fact changed during review. Reload the project and check the new wording.');
  const set = (id: string, change: (f: Fact) => Fact) => (f: Fact) => (f.id === id ? { ...change(f), updatedAt: at } : f);
  const unlink = (f: Fact, other: string): Fact => {
    const flags = f.flags.filter(x => !(x.kind === 'contradicts' && x.factId === other));
    return flags.length === f.flags.length ? f : { ...f, flags, updatedAt: at };
  };
  let facts = project.facts;
  switch (review.type) {
    case 'approve':
      if (fact.flags.some((x) => x.kind === 'contradicts')) throw new Error('Settle the contradiction first: keep this fact, the other one, or both.');
      facts = facts.map(set(factId, (f) => ({ ...f, status: 'approved', approvedAt: at, history: recordApproval(f, at), flags: f.flags.filter((x) => x.kind !== 'changed') })));
      break;
    case 'reject':
      // Rejecting one side of a contradiction settles it for the other side too.
      facts = facts.map((f) => (f.id === factId ? { ...f, status: 'rejected' as const, history: recordApproval(f), approvedAt: null, flags: [], updatedAt: at } : unlink(f, factId)));
      break;
    case 'reopen':
      facts = facts.map(set(factId, (f) => ({ ...f, status: 'draft', history: recordApproval(f), approvedAt: null })));
      break;
    case 'accept-change':
      facts = facts.map(set(factId, (f) => ({ ...f, flags: f.flags.filter((x) => x.kind !== 'changed') })));
      break;
    case 'edit': {
      const text = review.text.trim();
      if (!text) throw new Error('A fact needs some text. To remove it, reject it instead.');
      const owner = trimOrNull(review.owner);
      const due = trimOrNull(review.due);
      if (text === fact.text && owner === fact.owner && due === fact.due) return project;
      const version = fact.version + 1;
      facts = facts.map(
        set(factId, (f) => ({
          ...f,
          ...(review.asDraft ? { status: 'draft' as const, approvedAt: null } : {}),
          text,
          owner,
          due,
          version,
          history: [...recordApproval(f), { approvedAt: !review.asDraft && f.status === 'approved' ? at : null, version, text, owner, due, at, recordingId: null, change: 'edited', note: null }],
        })),
      );
      break;
    }
    case 'resolve': {
      const other = project.facts.find((f) => f.id === review.other);
      if (!other) throw new Error(`There is no fact ${review.other} in this project. Reload the project and try again.`);
      if (!fact.flags.some((flag) => flag.kind === 'contradicts' && flag.factId === other.id)) throw new Error('This contradiction has already been settled. Reload the project to see the current facts.');
      if (review.expectedOtherUpdatedAt !== undefined && review.expectedOtherUpdatedAt !== other.updatedAt) throw new Error('The other fact changed during review. Reload the project and check both facts.');
      const rejectedId = review.keep === 'this' ? other.id : review.keep === 'other' ? factId : null;
      facts = facts.map((f) => {
        if (f.id === factId) return { ...unlink(f, review.other), ...(review.keep === 'other' ? { status: 'rejected' as const, history: recordApproval(f), approvedAt: null, flags: [] } : {}), updatedAt: at };
        if (f.id === review.other) return { ...unlink(f, factId), ...(review.keep === 'this' ? { status: 'rejected' as const, history: recordApproval(f), approvedAt: null, flags: [] } : {}), updatedAt: at };
        if (rejectedId && f.flags.some((flag) => flag.kind === 'contradicts' && flag.factId === rejectedId)) return { ...unlink(f, rejectedId), updatedAt: at };
        return f;
      });
      break;
    }
  }
  return { ...project, facts, updatedAt: at };
}

/** Approves every draft that has no open flag. */
/** Where a fact comes from when a person typed it into the app instead of saying it in a recording. */
export const OWNER_SOURCE_TITLE = 'Answered in Lrny';

/**
 * A question the person answered themselves in the app (Ask → "add what you know"): an approved fact from the start,
 * since a person stated it, with their name and the date as its source.
 */
export function addOwnerFact(project: Project, input: { question: string; answer: string; by: string | null }, now: Now = new Date()): { project: Project; factId: string } {
  const at = iso(now);
  let n = project.facts.length + 1;
  while (project.facts.some((f) => f.id === `k${n}`)) n++;
  const factId = `k${n}`;
  const text = input.answer.trim();
  const fact: Fact = {
    id: factId,
    kind: 'qa',
    text,
    question: input.question.trim() || null,
    owner: null,
    due: null,
    status: 'approved',
    version: 1,
    history: [{ approvedAt: at, version: 1, text, owner: null, due: null, at, recordingId: null, change: 'created', note: `Answered by ${input.by?.trim() || 'the owner'} in Lrny` }],
    sources: [{ learning: null, recordingId: '', recordingTitle: OWNER_SOURCE_TITLE, recordedAt: at, t: null, speaker: input.by?.trim() || null, quote: null }],
    flags: [],
    createdAt: at,
    updatedAt: at,
    approvedAt: at,
  };
  return { project: { ...project, facts: [...project.facts, fact], updatedAt: at }, factId };
}

/** Bind bulk approval to the drafts on screen, including their exact wording and source revisions. */
export function readySnapshot(project: Project): string {
  return JSON.stringify([project.slug, project.createdAt, readyFacts(project)]);
}

export function approveSnapshot(project: Project, expected: string): Project {
  if (readySnapshot(project) !== expected) throw new Error('The draft facts changed. Review the current list before approving.');
  return approveReady(project);
}

export function approveReady(project: Project, now: Now = new Date()): Project {
  const at = iso(now);
  const ready = new Set(readyFacts(project).map((f) => f.id));
  if (!ready.size) return project;
  return { ...project, updatedAt: at, facts: project.facts.map((f) => (ready.has(f.id) ? { ...f, status: 'approved', approvedAt: at, updatedAt: at } : f)) };
}

export interface FactCounts {
  total: number;
  approved: number;
  needsReview: number;
  flagged: number;
  stale: number;
}

export function factCounts(project: Project, now: Now = new Date()): FactCounts {
  const active = activeFacts(project);
  return {
    total: active.length,
    approved: active.filter((f) => f.status === 'approved').length,
    needsReview: active.filter((f) => f.status === 'draft').length,
    flagged: active.filter((f) => f.flags.length > 0).length,
    stale: active.filter((f) => factState(f, now).stale).length,
  };
}

/** Facts whose words match every word of the query (any field); an empty query matches all. */
export function searchFacts(facts: readonly Fact[], query: string | null | undefined): Fact[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return [...facts];
  return facts.filter((f) => {
    const hay = norm([f.text, f.question, f.owner, f.due, f.kind, ...f.sources.map((s) => `${s.speaker ?? ''} ${s.recordingTitle} ${s.quote ?? ''}`)].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** Scope remains explicit even when the source workflow is later moved or replaced. */
export function factScope(f: Fact): string {
  const ref = f.sources.find(s => s.learning?.step)?.learning?.step;
  return ref ? 'Only for ' + ref.workflow + ' v' + ref.version + ', step ' + ref.node + '. Verify the branch and version before use.' : '';
}

/** "k3 [decision] Raise the memory limit to 4096 MB (owner: Maya)" — the lines a reconcile prompt lists. */
export function factLine(f: Pick<Fact, 'id' | 'kind' | 'text' | 'question' | 'owner' | 'due'>): string {
  const extra = [f.owner ? `owner: ${f.owner}` : null, f.due ? `due: ${f.due}` : null].filter(Boolean).join(', ');
  const body = f.kind === 'qa' && f.question ? `Q: ${f.question} A: ${f.text}` : f.text;
  return `${f.id} [${f.kind}] ${body}${extra ? ` (${extra})` : ''}`;
}
