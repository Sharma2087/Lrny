// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Local knowledge intake and step references shared by the desktop, preview and agent exports.
import { z } from 'zod';
import { LearningStep, type Fact, type Project, type Workflow } from './schemas.ts';
import { applyReconcile, factState, type NewItem } from './knowledge.ts';
import { workflowSourcesInProject } from '../shared/project-scope.ts';
import { LOW_CONFIDENCE, structure, type StepItem } from './graph.ts';
import { whereOf } from './export/common.ts';
import { neutralize, oneLine } from './export/sanitize.ts';
import { operationNames, stepAccess } from './service-access.ts';
import { REDACTED } from './secrets.ts';

const clean = (s: string) => neutralize(oneLine(s)).replace(/[\u202a-\u202e\u2066-\u2069]/gu, '');
const wording = z.string().max(1200).transform(clean).pipe(z.string().min(8).max(900));
const observed = z.string().max(750).transform(clean).pipe(z.string().min(8).max(600));
export const RunLesson = z.object({
  step: LearningStep, lesson: wording, observation: observed, outcome: z.literal('success'),
}).strict();
export type RunLesson = z.infer<typeof RunLesson>;
export const RunReport = RunLesson.extend({ id: z.string().uuid(), at: z.string().datetime() });
export type RunReport = z.infer<typeof RunReport>;

const DocNote = z.object({
  kind: z.enum(['rule', 'fact', 'risk', 'decision']),
  source: z.string().max(240).transform(clean).pipe(z.string().min(1).max(220)),
  text: wording, step: LearningStep.nullable(),
}).strict();
export type DocNote = z.infer<typeof DocNote>;
export const Intake = z.discriminatedUnion('type', [
  z.object({ type: z.literal('documents'), notes: z.array(DocNote).min(1).max(25) }).strict(),
  z.object({ type: z.literal('run'), run: RunLesson }).strict(),
  z.object({ type: z.literal('report'), report: RunReport, action: z.enum(['accept','dismiss']) }).strict(),
]);
export type Intake = z.infer<typeof Intake>;
export type GuideStep = {
  ref: LearningStep; workflowTitle: string; number: string; title: string; where: string;
  branch: string; uncertain: boolean; expected: string; service: string; access: string; identities: string[];
};

export function sameStep(a?: LearningStep | null, b?: LearningStep | null): boolean {
  return a?.workflow === b?.workflow && a?.version === b?.version && a?.node === b?.node;
}

export function guideSteps(workflows: readonly Workflow[], members: ReadonlySet<string>): GuideStep[] {
  return [...workflows].sort((a,b) => a.slug.localeCompare(b.slug)).flatMap(w => {
    if (w.status !== 'approved' || !workflowSourcesInProject(w, members)) return [];
    const guide: GuideStep[] = [];
    const visit = (items: StepItem[], branch: string) => {
      for (const item of items) {
        if (item.kind === 'goto') continue;
        const n = item.node;
        const a = stepAccess(n);
        const title = clean(n.type === 'decision' && n.question ? n.question : n.title);
        const service = clean(a.service || n.app || '');
        const where = clean([whereOf(n), n.target?.label].filter(Boolean).join(' › '));
        const operation = a.alternatives.length ? 'Verify conflicting access' : a.operations.map(op => operationNames[op]).join(' + ');
        const access = clean([service && !where.includes(service) ? service : '', a.component, a.scope, operation].filter(Boolean).join(' · '));
        guide.push({
          ref: { workflow: w.slug, version: w.version, node: n.id }, workflowTitle: clean(w.title), number: item.number,
          title, where, branch, uncertain: !n.confirmed && n.confidence < LOW_CONFIDENCE,
          expected: clean(n.expect || ''), service, access, identities: a.alternatives.length ? [] : a.identities,
        });
        if (item.kind === 'decision') {
          for (const b of item.branches) visit(b.items, [branch, title + ' → ' + clean(b.label)].filter(Boolean).join(' / '));
        }
      }
    };
    visit(structure(w), '');
    return guide;
  });
}

export function currentStep(steps: GuideStep[], ref: LearningStep): GuideStep {
  const matches = steps.filter(s => sameStep(s.ref, ref));
  if (matches.length !== 1) throw new Error('The approved step changed or left this project. Reopen the project and check the new version.');
  return matches[0]!;
}

export function indexLessons(facts: Fact[]) {
  const byStep = new Map<string, Fact[]>();
  const key = (ref: LearningStep) => JSON.stringify([ref.workflow, ref.version, ref.node]);
  for (const f of facts) {
    if (f.status !== 'approved') continue;
    const ref = f.sources.find(s => s.learning?.step)?.learning?.step;
    if (!ref) continue;
    const id = key(ref);
    const bucket = byStep.get(id) ?? [];
    bucket.push(f);
    byStep.set(id, bucket);
  }
  return (ref: LearningStep) => byStep.get(key(ref)) ?? [];
}

export type StepNote = { node: string; id: string; text: string; verify: boolean };

/** Only the approved statements for this graph travel to its inspector. No report observations or draft text. */
export function stepNotes(w: Workflow, p: Project, members: ReadonlySet<string>): StepNote[] {
  if (w.status !== 'approved' || !workflowSourcesInProject(w, members)) return [];
  const ids = new Set(w.nodes.map(n => n.id));
  return p.facts.flatMap(f => {
    if (f.status !== 'approved') return [];
    const ref = f.sources.find(s => s.learning?.step)?.learning?.step;
    if (!ref || ref.workflow !== w.slug || ref.version !== w.version || !ids.has(ref.node)) return [];
    const state = factState(f);
    return [{ node: ref.node, id: f.id, text: f.text, verify: state.disputed || state.stale || state.changed }];
  });
}

export function guideLines(steps: GuideStep[], facts: Fact[], query = ''): string[] {
  const words = clean(query).toLowerCase().split(/\s+/).filter(Boolean);
  const forStep = indexLessons(facts);
  return steps.flatMap(step => {
    const related = forStep(step.ref);
    const labels = related.map(f => {
      const state = factState(f);
      return f.id + (state.disputed || state.stale || state.changed ? ' (verify with owner)' : '');
    });
    const line = clean([step.workflowTitle + ' (' + step.ref.workflow + ' v' + step.ref.version + ')',
      'Step ' + step.number + ' [' + step.ref.node + ']', step.branch, step.where, step.title,
      step.uncertain && 'Confirm this step with the owner',
      step.expected && 'Check: ' + step.expected, 'Access: ' + step.access, labels.length && 'Project facts: ' + labels.join(', ')].filter(Boolean).join(' · '));
    const hay = [line,step.service,...step.identities,...related.map(f => f.text)].join(' ').toLowerCase();
    return words.every(w => hay.includes(w)) ? ['- ' + line] : [];
  });
}

// Suggestions stay local. Keep paragraphs intact, omit fenced code, comments and
// front matter. Never infer a service from a URL or execute document markup.
export function documentNotes(name: string, raw: string): { notes: DocNote[]; omitted: number } {
  if (!/^[^/\\\r\n]{1,120}\.(md|markdown|txt)$/i.test(name) || raw.includes('\0') || raw.length > 1_048_576)
    throw new Error('Choose a UTF-8 Markdown or text file up to 1 MB.');
  const notes: DocNote[] = [];
  const lines = neutralize(raw.replace(/^\uFEFF/, '')).split(/\r?\n/);
  let heading = '', fence = '', start = 0, omitted = 0;
  let comment: { prefix: string; line: number } | null = null;
  let front = lines[0]?.trim() === '---';
  let paragraph: string[] = [];
  const flush = () => {
    if (!paragraph.length) return;
    const text = clean(paragraph.join(' ')); paragraph = [];
    if (text.length < 8 || text.length > 900 || notes.length >= 200 || text.includes(REDACTED)) { omitted++; return; }
    const tag = (heading + ' ' + text).toLowerCase();
    const kind = /\b(risks?|warning|caution|hazard)\b/.test(tag) ? 'risk' :
      /\b(decisions?|decided|agreed)\b/.test(tag) ? 'decision' :
      /\b(rules?|required|must|never|always|only|do not|policy)\b/.test(tag) ? 'rule' : 'fact';
    notes.push({ kind, text, source: clean(name) + (heading ? ' · ' + heading : '') + ' · L' + start, step: null });
  };
  for (const [index, line] of lines.entries()) {
    let s = line.trim(), lineNumber = index + 1;
    if (front) { if (index && /^(---|\.\.\.)$/.test(s)) front = false; continue; }
    if (fence) { if (s.startsWith(fence) && !s.replaceAll(fence[0]!, '').trim()) fence = ''; continue; }
    // Preserve visible text on either side, including qualifiers that wrap to
    // another line. A standalone comment does not end the current passage.
    if (comment || s.includes('<!--')) {
      let visible: string = comment?.prefix ?? '';
      let cursor = 0;
      if (comment) {
        const end = line.indexOf('-->');
        if (end < 0) continue;
        if (visible.trim()) lineNumber = comment.line;
        comment = null;
        cursor = end + 3;
      }
      for (let open = line.indexOf('<!--', cursor); open >= 0; open = line.indexOf('<!--', cursor)) {
        visible += line.slice(cursor, open);
        const end = line.indexOf('-->', open + 4);
        if (end < 0) { comment = { prefix: visible, line: lineNumber }; break; }
        cursor = end + 3;
      }
      if (comment) continue;
      s = (visible + line.slice(cursor)).trim();
      if (!s) continue;
    }
    const code = s.match(/^(\x60{3,}|~{3,})/);
    if (code) { flush(); fence = code[1]!; continue; }
    if (!s || /^#{1,6}\s/.test(s)) {
      flush();
      if (s) heading = clean(s.replace(/^#+\s*/, '')).slice(0, 78);
      continue;
    }
    const item = s.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    if (s !== item) flush();
    if (!paragraph.length) start = lineNumber;
    paragraph.push(item);
  }
  // An unfinished comment can hide a condition. Omit the incomplete passage.
  if (comment) omitted++;
  else flush();
  return { notes, omitted };
}

function noteKey(text: string, ref?: LearningStep | null) {
  // Document and run text can contain case-sensitive paths and literal punctuation.
  return JSON.stringify([clean(text).normalize('NFC'), ref?.workflow, ref?.version, ref?.node]);
}

export function knowledgeLookup(facts: Fact[]) {
  const keys = new Set(facts.filter(f => f.status !== 'rejected' && f.kind !== 'qa')
    .map(f => noteKey(f.text, f.sources.find(s => s.learning?.step)?.learning?.step)));
  return (text: string, step: LearningStep | null) => keys.has(noteKey(text, step));
}

/** The picker and the save operation must agree on how many drafts will be added. */
export function newPassages(notes: DocNote[], known: ReturnType<typeof knowledgeLookup>) {
  const seen = new Set<string>();
  return notes.filter(n => {
    const key = noteKey(n.text, n.step);
    if (known(n.text, n.step) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A location can have several unresolved versions. Compare each new draft with
// every live variant, including earlier drafts in this batch. Settling A vs B
// must not implicitly settle B vs C when the reviewer rejects A.
function compareRevisions(next: Project, first: number, at: string) {
  const facts = next.facts.slice();
  const flag = (i: number, other: Fact) => {
    const fact = facts[i]!;
    const note = 'This document location has different wording. Compare both versions.';
    facts[i] = { ...fact, updatedAt: at, flags: [...fact.flags, {
      kind: 'contradicts', factId: other.id, recordingId: '', note, at,
    }] };
  };
  for (let i = first; i < facts.length; i++) {
    const source = facts[i]!.sources[0]!;
    for (let j = 0; j < i; j++) {
      const prior = facts[j]!;
      if (prior.status === 'rejected' || !prior.sources.some(s => s.learning?.kind === 'document' &&
        s.recordingTitle === source.recordingTitle && sameStep(source.learning?.step, s.learning.step))) continue;
      flag(i, prior);
      flag(j, facts[i]!);
    }
  }
  return { ...next, facts };
}

export function addLearning(p: Project, steps: GuideStep[], input: Exclude<Intake, {type:'report'}>, now = new Date()) {
  const at = now.toISOString();
  const items: NewItem[] = [];
  const known = knowledgeLookup(p.facts);
  const data: DocNote[] = input.type === 'documents' ? input.notes :
    [{ kind:'fact', source:'Successful run (reported)', step: input.run.step, text: input.run.lesson }];
  for (const note of data) if (note.step) currentStep(steps, note.step);
  for (const note of newPassages(data, known)) {
    const id = 'N' + (items.length + 1);
    items.push({ id, text: note.text, kind: note.kind, owner: null, question: null, due: null, source: {
      recordingId: '', recordingTitle: note.source, recordedAt: at, quote: null, speaker: null, t: null,
      learning: { kind: input.type === 'run' ? 'run' : 'document', step: note.step,
        observation: input.type === 'run' ? input.run.observation : null },
    }});
  }
  if (!items.length) return p;
  const next = applyReconcile(p, items, [], now).project;
  return input.type === 'documents' ? compareRevisions(next, p.facts.length, at) : next;
}
