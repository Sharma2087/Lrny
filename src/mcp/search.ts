// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Ranks workflows and knowledge for a free-text query: title, when-to-use (error text), apps, summary, step titles
// and knowledge, weighted in that order; approved workflows rank slightly higher.
import { tokenize } from '../core/search-text.ts';
export { tokenize };
import { LOW_CONFIDENCE } from '../core/graph.ts';
import { workflowStats } from '../core/export/common.ts';
import type { Knowledge, Workflow } from '../core/schemas.ts';

const STOP = new Set(
  'a an and are as at be by can do does for from how i if in into is it its me my of on or our so that the their then there this to was we what when where which who why will with you your'.split(' '),
);

function queryTokens(query: string): string[] {
  return [...new Set(tokenize(query).filter((t) => !STOP.has(t)))];
}

interface Field {
  name: string;
  weight: number;
  tokens: Set<string>;
  text: string;
}

function field(name: string, weight: number, parts: readonly (string | null | undefined)[]): Field {
  const text = parts.filter(Boolean).join(' \n ');
  return { name, weight, tokens: new Set(tokenize(text)), text: text.toLowerCase() };
}

function tokenScore(q: string, f: Field): number {
  if (f.tokens.has(q)) return f.weight;
  if (q.length >= 3) for (const t of f.tokens) if (t.startsWith(q)) return f.weight * 0.6;
  if (q.length >= 4) for (const t of f.tokens) if (t.includes(q)) return f.weight * 0.3;
  return 0;
}

function score(fields: Field[], tokens: string[], phrase: string): { score: number; matched: string[] } {
  let total = 0;
  let hit = 0;
  const matched = new Set<string>();
  for (const q of tokens) {
    let best = 0;
    for (const f of fields) {
      const s = tokenScore(q, f);
      if (s > 0) {
        total += s;
        matched.add(f.name);
        best = Math.max(best, s);
      }
    }
    if (best > 0) hit++;
  }
  if (!hit) return { score: 0, matched: [] };
  if (phrase.length >= 4) {
    for (const f of fields) {
      if (f.weight >= 2 && f.text.includes(phrase)) {
        total += f.weight;
        matched.add(f.name);
      }
    }
  }
  return { score: total * (hit / tokens.length), matched: [...matched] };
}

export interface SearchHit {
  slug: string;
  title: string;
  status: 'draft' | 'approved';
  score: number;
  summary: string;
  whenToUse: string[];
  apps: string[];
  steps: number;
  decisions: number;
  lowConfidence: number;
  matched: string[];
}

function workflowFields(wf: Workflow): Field[] {
  const steps = wf.nodes.filter((n) => n.type !== 'start' && n.type !== 'end');
  return [
    field('title', 5, [wf.title, wf.slug.replace(/-/g, ' ')]),
    field('whenToUse', 4, wf.whenToUse),
    field('apps', 3, wf.apps),
    field('summary', 2, [wf.summary, wf.goal]),
    field('steps', 1.5, steps.flatMap((n) => [n.title, n.target?.label, n.screen, n.question, n.app])),
    field('knowledge', 1, wf.knowledge.flatMap((k) => [k.text, k.question, k.answer])),
    field('parameters', 1, wf.parameters.flatMap((p) => [p.name, p.description])),
  ];
}

export function searchWorkflows(packs: readonly { slug: string; workflow: Workflow }[], query: string, limit = 5): SearchHit[] {
  const tokens = queryTokens(query);
  const phrase = tokenize(query).join(' ');
  const hits: SearchHit[] = [];
  for (const { slug, workflow: wf } of packs) {
    const r = tokens.length ? score(workflowFields(wf), tokens, phrase) : { score: 1, matched: [] };
    if (r.score <= 0) continue;
    const stats = workflowStats(wf, LOW_CONFIDENCE);
    hits.push({
      slug,
      title: wf.title,
      status: wf.status,
      score: Math.round(r.score * (wf.status === 'approved' ? 1.15 : 1) * 100) / 100,
      summary: wf.summary,
      whenToUse: wf.whenToUse,
      apps: wf.apps,
      steps: stats.steps,
      decisions: stats.decisions,
      lowConfidence: stats.lowConfidence,
      matched: r.matched,
    });
  }
  const updated = new Map(packs.map((p) => [p.slug, p.workflow.updatedAt]));
  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (a.status === b.status ? 0 : a.status === 'approved' ? -1 : 1) ||
      (updated.get(b.slug) ?? '').localeCompare(updated.get(a.slug) ?? ''),
  );
  return hits.slice(0, Math.max(1, Math.min(50, Math.floor(limit) || 5)));
}

/** Knowledge items matching a query, best first; all of them when the query is empty. */
export function searchKnowledge(items: readonly Knowledge[], query: string | null | undefined): Knowledge[] {
  const tokens = queryTokens(query ?? '');
  if (!tokens.length) return [...items];
  const phrase = tokenize(query).join(' ');
  return items
    .map((k) => ({ k, s: score([field('text', 2, [k.text, k.question, k.answer, k.quote]), field('who', 1, [k.asker, k.answerer, k.kind])], tokens, phrase).score }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.k);
}
