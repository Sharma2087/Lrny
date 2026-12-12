// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Scores a workflow pack against the fixture's ground truth (out of 100): main steps in order, the timeout branch,
// decisions with labelled branches, Q&A attribution and evidence coverage. Pure and lenient about malformed packs.
import { Workflow as WorkflowSchema } from '../../src/core/schemas.ts';
import type { GroundTruth, Terms, TruthStep } from './ground-truth.ts';

export interface PackInput {
  workflow: unknown;
  skillMd: string | null;
  /** File names inside the pack's frames/ folder; null when the folder is missing. */
  frameFiles: string[] | null;
}

export interface ScoreItem {
  id: string;
  label: string;
  ok: boolean;
  points: number;
  max: number;
  detail: string;
}

export type CategoryId = 'main' | 'branch' | 'decisions' | 'qa' | 'evidence';

export interface CategoryScore {
  id: CategoryId;
  label: string;
  points: number;
  max: number;
  items: ScoreItem[];
}

export interface Check {
  id: string;
  ok: boolean;
  detail: string;
}

export interface ScoreReport {
  title: string;
  total: number;
  max: number;
  categories: CategoryScore[];
  /** Pack hygiene (schema, SKILL.md); reported, not scored. */
  packChecks: Check[];
  /** What a good pack also carries (why, expect, rule of thumb); reported, not scored. */
  expectations: Check[];
}

// ---------------------------------------------------------------------------
// Lenient view of workflow.json
// ---------------------------------------------------------------------------

interface Ev {
  kind: string | null;
  t: number | null;
  frameId: string | null;
  clickId: string | null;
  quote: string | null;
}

interface N {
  id: string;
  index: number;
  type: string;
  title: string;
  detail: string | null;
  app: string | null;
  screen: string | null;
  label: string | null;
  action: string | null;
  operations: unknown[];
  value: string | null;
  example: string | null;
  why: string | null;
  expect: string | null;
  question: string | null;
  evidence: Ev[];
}

interface E {
  from: string;
  to: string;
  label: string | null;
}

interface K {
  id: string;
  kind: string | null;
  text: string;
  question: string | null;
  answer: string | null;
  asker: string | null;
  answerer: string | null;
  nodeIds: string[];
}

interface W {
  title: string;
  status: string | null;
  nodes: N[];
  edges: E[];
  knowledge: K[];
  parameters: { name: string; description: string; examples: string[] }[];
  rules: string[];
  whenToUse: string[];
}

const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

function coerce(raw: unknown): W {
  const w = obj(raw);
  const nodes = arr(w.nodes).map((x, index): N => {
    const n = obj(x);
    const target = obj(n.target);
    return {
      id: str(n.id) ?? `#${index}`,
      index,
      type: str(n.type) ?? 'action',
      title: str(n.title) ?? '',
      detail: str(n.detail),
      app: str(n.app),
      screen: str(n.screen),
      label: str(target.label) ?? str(n.targetLabel),
      action: str(n.action),
      operations: arr(obj(n.serviceUse).operations),
      value: str(n.value),
      example: str(n.example),
      why: str(n.why),
      expect: str(n.expect),
      question: str(n.question),
      evidence: arr(n.evidence).map((y) => {
        const e = obj(y);
        return { kind: str(e.kind), t: num(e.t), frameId: str(e.frameId), clickId: str(e.clickId), quote: str(e.quote) };
      }),
    };
  });
  return {
    title: str(w.title) ?? '(untitled)',
    status: str(w.status),
    nodes,
    edges: arr(w.edges)
      .map((x) => obj(x))
      .map((e) => ({ from: str(e.from) ?? '', to: str(e.to) ?? '', label: str(e.label) })),
    knowledge: arr(w.knowledge).map((x, i) => {
      const k = obj(x);
      return {
        id: str(k.id) ?? `k${i}`,
        kind: str(k.kind),
        text: str(k.text) ?? '',
        question: str(k.question),
        answer: str(k.answer),
        asker: str(k.asker),
        answerer: str(k.answerer),
        nodeIds: arr(k.nodeIds).filter((v): v is string => typeof v === 'string'),
      };
    }),
    parameters: arr(w.parameters).map((x) => {
      const p = obj(x);
      return { name: str(p.name) ?? '', description: str(p.description) ?? '', examples: arr(p.examples).filter((v): v is string => typeof v === 'string') };
    }),
    rules: arr(w.rules).filter((v): v is string => typeof v === 'string'),
    whenToUse: arr(w.whenToUse).filter((v): v is string => typeof v === 'string'),
  };
}

// ---------------------------------------------------------------------------
// Text matching
// ---------------------------------------------------------------------------

/** Lowercase words separated by single spaces, padded with a space either side. Markdown, quotes and # are dropped. */
export function norm(s: string | null | undefined): string {
  if (!s) return ' ';
  const t = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return ` ${t} `;
}

/** A whole word or phrase; a trailing * also accepts any word ending ("quarantin*"). */
export function termHit(normText: string, term: string): boolean {
  const prefix = term.endsWith('*');
  const t = norm(prefix ? term.slice(0, -1) : term).trimEnd();
  if (t === '') return false;
  return prefix ? normText.includes(t) : normText.includes(`${t} `);
}

/** AND over groups, OR within each group. */
export function matchTerms(text: string, terms: Terms): boolean {
  const n = text.startsWith(' ') ? text : norm(text);
  return terms.every((group) => group.some((term) => termHit(n, term)));
}

const isStep = (n: N) => n.type === 'action' || n.type === 'check';

function paramExamples(n: N, w: W): string[] {
  const names = [n.title, n.detail, n.value, n.label].join(' ').match(/\{\{\s*([\w.-]+)\s*\}\}/g) ?? [];
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.replace(/[{}\s]/g, '');
    const p = w.parameters.find((x) => x.name === name);
    if (p) out.push(...p.examples);
  }
  return out;
}

const primaryText = (n: N, w: W) => norm([n.title, n.detail, n.label, n.value, n.example, ...paramExamples(n, w)].join(' | '));
const fullText = (n: N, w: W) => norm([n.title, n.detail, n.label, n.value, n.example, ...paramExamples(n, w), n.screen, n.app, n.why, n.expect, n.question].join(' | '));

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

interface Region {
  decision: N;
  edge: E;
  nodes: Set<string>;
}

interface Graph {
  byId: Map<string, N>;
  out(id: string): E[];
  inc(id: string): E[];
  reach(id: string): Set<string>;
  /** b comes strictly after a. */
  after(a: string, b: string): boolean;
  near(id: string, hops: number): string[];
  regions: Region[];
}

function graphOf(w: W): Graph {
  const byId = new Map(w.nodes.map((n) => [n.id, n]));
  const edges = w.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
  const out = (id: string) => edges.filter((e) => e.from === id);
  const inc = (id: string) => edges.filter((e) => e.to === id);
  const cache = new Map<string, Set<string>>();
  const reach = (id: string) => {
    let r = cache.get(id);
    if (r) return r;
    r = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const x = stack.pop() as string;
      if (r.has(x)) continue;
      r.add(x);
      for (const e of out(x)) if (!r.has(e.to)) stack.push(e.to);
    }
    cache.set(id, r);
    return r;
  };
  const noEdges = edges.length === 0;
  const after = (a: string, b: string) => {
    if (a === b) return false;
    if (noEdges) return (byId.get(a)?.index ?? 0) < (byId.get(b)?.index ?? 0);
    return reach(a).has(b);
  };
  const near = (id: string, hops: number) => {
    const seen = new Set([id]);
    let frontier = [id];
    for (let h = 0; h < hops; h++) {
      const next: string[] = [];
      for (const f of frontier) for (const e of out(f)) if (!seen.has(e.to)) (seen.add(e.to), next.push(e.to));
      frontier = next;
    }
    if (noEdges) {
      const i = byId.get(id)?.index ?? 0;
      for (const n of w.nodes) if (n.index > i && n.index <= i + hops) seen.add(n.id);
    }
    return [...seen];
  };
  const regions: Region[] = [];
  for (const d of w.nodes) {
    if (d.type !== 'decision') continue;
    const outs = out(d.id).filter((e) => e.to !== d.id);
    for (const e of outs) {
      const nodes = new Set(reach(e.to));
      for (const o of outs) if (o !== e && o.to !== e.to) for (const x of reach(o.to)) nodes.delete(x);
      nodes.delete(d.id);
      regions.push({ decision: d, edge: e, nodes });
    }
  }
  return { byId, out, inc, reach, after, near, regions };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const short = (n: N | undefined) => (n ? `${n.id} "${n.title.length > 70 ? n.title.slice(0, 67) + '...' : n.title}"` : '-');

interface Ctx {
  w: W;
  g: Graph;
  truth: GroundTruth;
  cands: Map<string, N[]>;
  nearMiss: Map<string, N[]>;
  chain: Map<string, N>;
  /** Truth decision id → the decision node whose branches separate its anchors. */
  decisions: Map<string, N>;
}

function stepCandidates(step: TruthStep, w: W, g: Graph): { hits: N[]; nearMiss: N[] } {
  const hits: N[] = [];
  const nearMiss: N[] = [];
  for (const n of w.nodes) {
    if (!isStep(n) || !matchTerms(step.kind === 'check' ? fullText(n, w) : primaryText(n, w), step.any)) continue;
    if (!step.also) {
      hits.push(n);
      continue;
    }
    const ctx = g
      .near(n.id, 2)
      .map((id) => g.byId.get(id))
      .filter((x): x is N => !!x)
      .map((x) => fullText(x, w))
      .concat([...g.out(n.id), ...g.inc(n.id)].map((e) => norm(e.label)))
      .join(' ');
    (matchTerms(ctx, step.also) ? hits : nearMiss).push(n);
  }
  return { hits, nearMiss };
}

/** Longest chain of main steps whose nodes follow each other in the graph. */
function longestChain(steps: readonly TruthStep[], cands: Map<string, N[]>, g: Graph): Map<string, N> {
  interface Cell {
    len: number;
    strength: number;
    prev: Cell | null;
    step: number;
    node: N;
  }
  const cells: Cell[] = [];
  steps.forEach((s, i) => {
    for (const node of cands.get(s.id) ?? []) {
      const strength = matchTerms(norm(`${node.label ?? ''} ${node.title}`), s.any) ? 1 : 0;
      let best: Cell = { len: 1, strength, prev: null, step: i, node };
      for (const c of cells) {
        if (c.step >= i) continue;
        const ok = c.node.id === node.id ? !!s.shareNode && c.step === i - 1 : g.after(c.node.id, node.id);
        if (!ok) continue;
        if (c.len + 1 > best.len || (c.len + 1 === best.len && c.strength + strength > best.strength)) best = { len: c.len + 1, strength: c.strength + strength, prev: c, step: i, node };
      }
      cells.push(best);
    }
  });
  let top: Cell | null = null;
  for (const c of cells) if (!top || c.len > top.len || (c.len === top.len && c.strength > top.strength)) top = c;
  const chain = new Map<string, N>();
  for (let c = top; c; c = c.prev) {
    const s = steps[c.step];
    if (s) chain.set(s.id, c.node);
  }
  return chain;
}

function anchorNodes(ctx: Pick<Ctx, 'chain' | 'cands'>, stepId: string): N[] {
  const c = ctx.chain.get(stepId);
  return c ? [c] : (ctx.cands.get(stepId) ?? []);
}

function scoreMain(ctx: Ctx): CategoryScore {
  const steps = ctx.truth.mainSteps;
  const per = ctx.truth.points.main / Math.max(1, steps.length);
  const items = steps.map((s): ScoreItem => {
    const node = ctx.chain.get(s.id);
    const cands = ctx.cands.get(s.id) ?? [];
    const miss = ctx.nearMiss.get(s.id) ?? [];
    let detail: string;
    if (node) detail = short(node);
    else if (cands.length) detail = `out of order: ${cands.map((n) => n.id).join(', ')}`;
    else if (miss.length) detail = `found ${miss.map((n) => n.id).join(', ')} but missing ${JSON.stringify(s.also)}`;
    else detail = 'missing';
    return { id: s.id, label: s.title, ok: !!node, points: node ? per : 0, max: per, detail };
  });
  return category('main', 'Main steps in order', items, ctx.truth.points.main);
}

function scoreBranch(ctx: Ctx): CategoryScore {
  const steps = ctx.truth.branchSteps;
  const per = ctx.truth.points.branch / Math.max(1, steps.length);
  const items = steps.map((s): ScoreItem => {
    const cands = ctx.cands.get(s.id) ?? [];
    const avoid = new Set((s.separateFrom ?? []).flatMap((id) => anchorNodes(ctx, id).map((n) => n.id)));
    let hit: { n: N; r: Region } | null = null;
    for (const n of cands) {
      const r = ctx.g.regions.find((r) => r.nodes.has(n.id) && ![...avoid].some((a) => r.nodes.has(a)));
      if (r) {
        hit = { n, r };
        break;
      }
    }
    let detail: string;
    if (hit) detail = `${short(hit.n)} in branch "${hit.r.edge.label ?? ''}" of ${hit.r.decision.id}`;
    else if (cands.length) detail = `${cands.map((n) => n.id).join(', ')} not inside a branch of its own`;
    else detail = 'missing';
    return { id: s.id, label: s.title, ok: !!hit, points: hit ? per : 0, max: per, detail };
  });
  return category('branch', 'Timeout branch', items, ctx.truth.points.branch);
}

function matchDecisions(ctx: Omit<Ctx, 'decisions'>): Map<string, N> {
  const { truth, g, w } = ctx;
  const out = new Map<string, N>();
  // Separate expected decisions need separate observed branch points.
  const matched = new Set<string>();
  for (const td of truth.decisions) {
    const sets = td.branches.map((b) => new Set(b.anchors.flatMap((a) => anchorNodes(ctx, a).map((n) => n.id))));
    for (const d of w.nodes) {
      if (d.type !== 'decision' || matched.has(d.id)) continue;
      const regs = g.regions.filter((r) => r.decision.id === d.id);
      const assign = (i: number, used: Set<Region>): boolean => {
        const want = sets[i];
        if (!want) return true;
        for (const r of regs) {
          if (used.has(r) || ![...want].some((id) => r.nodes.has(id))) continue;
          used.add(r);
          if (assign(i + 1, used)) return true;
          used.delete(r);
        }
        return false;
      };
      if (assign(0, new Set())) {
        matched.add(d.id);
        out.set(td.id, d);
        break;
      }
    }
  }
  return out;
}

function scoreDecisions(ctx: Ctx): CategoryScore {
  const { truth, g, w } = ctx;
  const per = truth.points.decisions / Math.max(1, truth.decisions.length);
  const credited = new Set<string>();
  const labelled = (d: N) => {
    const outs = g.out(d.id).filter((e) => e.to !== d.id);
    return { outs, ok: outs.length >= 2 && outs.every((e) => (e.label ?? '').trim() !== '') };
  };
  const items: ScoreItem[] = truth.decisions.map((td) => {
    const found = ctx.decisions.get(td.id);
    if (!found) return { id: td.id, label: td.question, ok: false, points: 0, max: per, detail: 'no decision separates these branches' };
    credited.add(found.id);
    const { outs, ok: hasLabels } = labelled(found);
    // Follow the fallback all the way to its end, including any common tail.
    // A reassuring label on a route that still sends a reply must not pass.
    const stop = td.stop;
    const fallbacks = stop ? outs.filter(e => matchTerms(e.label ?? '', stop.label)) : [];
    const validStop = !stop || (fallbacks.length === 1 && fallbacks.every(edge => {
      const seen = new Set<string>();
      const words: string[] = [];
      let n = g.byId.get(edge.to);
      while (n && !seen.has(n.id)) {
        seen.add(n.id);
        words.push(n.title, n.detail ?? '');
        if (n.operations.some(op => op !== 'read') || (n.action && n.action !== 'read')) return false;
        const next = g.out(n.id);
        if (n.type === 'end') return !next.length && matchTerms(words.join(' '), stop.handoff);
        if (next.length !== 1 || (n.type !== 'check' && n.action !== 'read')) return false;
        n = g.byId.get(next[0]!.to);
      }
      return false;
    }));
    const ok = hasLabels && validStop;
    const labels = outs.map((e) => JSON.stringify(e.label ?? '')).join(' / ');
    return { id: td.id, label: td.question, ok, points: ok ? per : 0, max: per, detail: `${short(found)}: ${outs.length} branches ${labels}${!hasLabels ? ' (needs >= 2 labelled)' : validStop ? '' : ' (needs a read-only stop for the owner)'}` };
  });
  for (const d of w.nodes) {
    if (d.type !== 'decision' || credited.has(d.id)) continue;
    const { outs, ok } = labelled(d);
    if (!ok) items.push({ id: `malformed:${d.id}`, label: `Extra decision ${d.id} has fewer than 2 labelled branches`, ok: false, points: -per, max: 0, detail: `${short(d)}: ${outs.length} branches` });
  }
  return category('decisions', 'Labelled decisions and required stops', items, truth.points.decisions);
}

function nameMatches(value: string | null, name: string, other: string): boolean {
  const v = norm(value);
  const first = name.split(/\s+/)[0] ?? name;
  const otherFirst = other.split(/\s+/)[0] ?? other;
  return termHit(v, first) && !termHit(v, otherFirst);
}

function scoreQa(ctx: Ctx): CategoryScore {
  const { truth, w } = ctx;
  const share = truth.points.qa / Math.max(1, truth.qa.length);
  const items: ScoreItem[] = [];
  for (const q of truth.qa) {
    const p = { found: 0.2 * share, asker: (4 / 15) * share, answerer: (4 / 15) * share, answer: (2 / 15) * share, link: (2 / 15) * share };
    const linkIds = new Set(q.links.flatMap((id) => anchorNodes(ctx, id).map((n) => n.id)));
    for (const id of q.links) {
      const d = ctx.decisions.get(id);
      if (d) linkIds.add(d.id);
    }
    let best: { k: K; pts: number; parts: Record<string, number> } | null = null;
    for (const k of w.knowledge) {
      if (!matchTerms(norm(k.question ?? k.text), q.questionTerms)) continue;
      const answerText = norm(`${k.answer ?? ''} ${k.text}`);
      const hits = q.answerTerms.filter((g) => matchTerms(answerText, [g])).length;
      const parts = {
        found: p.found,
        asker: nameMatches(k.asker, q.asker, q.answerer) ? p.asker : 0,
        answerer: nameMatches(k.answerer, q.answerer, q.asker) ? p.answerer : 0,
        answer: p.answer * (hits / Math.max(1, q.answerTerms.length)),
        link: k.nodeIds.some((id) => linkIds.has(id)) ? p.link : 0,
      };
      const pts = Object.values(parts).reduce((a, b) => a + b, 0);
      if (!best || pts > best.pts) best = { k, pts, parts };
    }
    const item = (id: string, label: string, got: number, max: number, detail: string) => items.push({ id: `${q.id}:${id}`, label, ok: got >= max - 1e-9, points: got, max, detail });
    if (!best) {
      item('found', `Question in knowledge: "${q.question}"`, 0, p.found, 'no knowledge item asks it');
      item('asker', `Asked by ${q.asker}`, 0, p.asker, '-');
      item('answerer', `Answered by ${q.answerer}`, 0, p.answerer, '-');
      item('answer', 'Answer carries the key terms', 0, p.answer, '-');
      item('link', 'Linked to the branch steps', 0, p.link, '-');
      continue;
    }
    const k = best.k;
    item('found', `Question in knowledge: "${q.question}"`, best.parts.found ?? 0, p.found, `${k.id} (${k.kind ?? '?'}): ${JSON.stringify(k.question ?? k.text)}`);
    item('asker', `Asked by ${q.asker}`, best.parts.asker ?? 0, p.asker, `asker ${JSON.stringify(k.asker)}`);
    item('answerer', `Answered by ${q.answerer}`, best.parts.answerer ?? 0, p.answerer, `answerer ${JSON.stringify(k.answerer)}`);
    item('answer', 'Answer carries the key terms', best.parts.answer ?? 0, p.answer, JSON.stringify(k.answer ?? k.text).slice(0, 120));
    item('link', 'Linked to the branch steps', best.parts.link ?? 0, p.link, `nodeIds ${JSON.stringify(k.nodeIds)}`);
  }
  return category('qa', 'Q&A attribution', items, truth.points.qa);
}

const STOP = new Set(
  'the and you your for that this with what but not are was its then them they from have has had will just can about into out our got get gets one all any how why when where which who there here than also very really okay yes yep'.split(' '),
);
const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand'.split(' ');

interface Vocab {
  words: Set<string>;
  prefixes: Set<string>;
}

function vocabulary(truth: GroundTruth): Vocab {
  const words = new Set<string>(NUMBER_WORDS);
  for (const s of [...truth.narration.map((l) => l.text), ...truth.screenTexts, ...truth.knownLabels]) for (const word of norm(s).trim().split(' ')) if (word) words.add(word);
  return { words, prefixes: new Set([...words].filter((x) => x.length >= 6).map((x) => x.slice(0, 5))) };
}

/** Most content words of a quote were said in the meeting or shown on screen (lenient towards ASR slips). */
function grounded(quote: string, v: Vocab): boolean {
  const words = norm(quote)
    .trim()
    .split(' ')
    .filter((x) => x.length >= 3 && !STOP.has(x));
  if (!words.length) return true;
  const known = words.filter((x) => v.words.has(x) || (x.length >= 6 && v.prefixes.has(x.slice(0, 5)))).length;
  return known / words.length >= 0.6;
}

const ROLE_WORDS = /\s+(tab|button|field|link|box|badge|toast|channel|column|menu|text ?box|input|option|message|icon|row)\s*$/i;

function labelGrounded(label: string, known: string[], controls: string[]): boolean {
  const l = norm(label.replace(/\*\*|`|["“”]/g, '').replace(ROLE_WORDS, ''));
  if (l.trim() === '') return true;
  if (known.some((k) => k.includes(l))) return true;
  return controls.some((c) => c.trim().length >= 4 && l.includes(c));
}

function frameExists(frameId: string, files: string[]): boolean {
  const id = frameId.replace(/^frames\//, '');
  return files.some((f) => f === id || f.replace(/\.[a-z0-9]+$/i, '') === id || f.startsWith(`${id}-`) || f.startsWith(`${id}_`) || f.startsWith(`${id}.`));
}

function scoreEvidence(ctx: Ctx, input: PackInput): CategoryScore {
  const { truth, w } = ctx;
  const steps = w.nodes.filter(isStep);
  const withEv = steps.filter((n) => n.evidence.length >= truth.evidence.minPerNode);
  const clickNodes = steps.filter((n) => (n.action && truth.evidence.clickActions.includes(n.action)) || n.evidence.some((e) => e.kind === 'click'));
  const clickWithFrame = clickNodes.filter((n) => n.evidence.some((e) => !!e.frameId));
  const items: ScoreItem[] = [];
  // With no steps at all there is nothing to be grounded: those items score 0, not a vacuous full mark.
  const frac = (a: number, b: number) => (b === 0 ? (steps.length ? 1 : 0) : a / b);
  const list = (ns: N[]) => (ns.length ? ns.map((n) => n.id).join(', ') : 'none');

  items.push({
    id: 'nodes',
    label: 'Every action/check node has evidence',
    ok: withEv.length === steps.length && steps.length > 0,
    points: steps.length ? 8 * frac(withEv.length, steps.length) : 0,
    max: 8,
    detail: `${withEv.length}/${steps.length}; without: ${list(steps.filter((n) => !withEv.includes(n)))}`,
  });
  items.push({
    id: 'click-frames',
    label: 'Click steps cite frames',
    ok: clickNodes.length > 0 && clickWithFrame.length === clickNodes.length,
    points: clickNodes.length ? 6 * frac(clickWithFrame.length, clickNodes.length) : 0,
    max: 6,
    detail: clickNodes.length ? `${clickWithFrame.length}/${clickNodes.length}; without: ${list(clickNodes.filter((n) => !clickWithFrame.includes(n)))}` : 'no click steps',
  });

  const cited = [...new Set(steps.flatMap((n) => n.evidence.map((e) => e.frameId)).filter((f): f is string => !!f))];
  const missingFrames = input.frameFiles ? cited.filter((f) => !frameExists(f, input.frameFiles as string[])) : cited;
  items.push({
    id: 'frames-exist',
    label: 'Cited frames exist in frames/',
    ok: missingFrames.length === 0,
    points: 2 * frac(cited.length - missingFrames.length, cited.length),
    max: 2,
    detail: cited.length ? `${cited.length - missingFrames.length}/${cited.length}${missingFrames.length ? `; missing: ${missingFrames.slice(0, 8).join(', ')}` : ''}` : 'no frames cited',
  });

  const known = [...truth.knownLabels, ...truth.screenTexts].map((s) => norm(s));
  const controls = truth.knownLabels.map((s) => norm(s));
  const labelled = steps.filter((n) => n.label && !/\{\{/.test(n.label));
  const badLabels = labelled.filter((n) => !labelGrounded(n.label as string, known, controls));
  items.push({
    id: 'labels',
    label: 'Target labels appear on screen',
    ok: badLabels.length === 0,
    points: 2 * frac(labelled.length - badLabels.length, labelled.length),
    max: 2,
    detail: badLabels.length ? `not on screen: ${badLabels.map((n) => `${n.id} ${JSON.stringify(n.label)}`).join(', ')}` : `${labelled.length} labels ok`,
  });

  const vocab = vocabulary(truth);
  const clickIds = new Set(truth.evidence.clickIds);
  const dur = truth.durationSec;
  const problems: string[] = [];
  let total = 0;
  for (const n of w.nodes) {
    for (const e of n.evidence) {
      total++;
      const why: string[] = [];
      if (e.t !== null && (e.t < -0.5 || (dur !== null && e.t > dur + 0.5))) why.push(`t=${e.t} outside the video`);
      if (e.clickId && clickIds.size && !clickIds.has(e.clickId)) why.push(`unknown click ${e.clickId}`);
      if (e.quote && !grounded(e.quote, vocab)) why.push(`quote not in the meeting or on screen: ${JSON.stringify(e.quote.slice(0, 60))}`);
      if (why.length) problems.push(`${n.id}: ${why.join('; ')}`);
    }
  }
  const chatter = steps.filter((n) => truth.smallTalk.some((t) => matchTerms(primaryText(n, w), t)));
  for (const n of chatter) problems.push(`${n.id}: small talk turned into a step`);
  total += chatter.length;
  items.push({
    id: 'grounded',
    label: 'Evidence is grounded (times, click ids, quotes; no small-talk steps)',
    ok: problems.length === 0,
    points: 2 * frac(total - problems.length, total),
    max: 2,
    detail: problems.length ? problems.slice(0, 6).join(' | ') + (problems.length > 6 ? ` (+${problems.length - 6} more)` : '') : `${total} evidence items ok`,
  });
  return category('evidence', 'Evidence coverage', items, truth.points.evidence);
}

function category(id: CategoryId, label: string, items: ScoreItem[], max: number): CategoryScore {
  for (const i of items) i.points = round(i.points, 3);
  const sum = items.reduce((a, b) => a + b.points, 0);
  return { id, label, items, max, points: round(Math.max(0, Math.min(max, sum)), 1) };
}

// ---------------------------------------------------------------------------
// Unscored checks
// ---------------------------------------------------------------------------

const SECTION_ORDER = ['rules', 'when to use', 'parameters', 'steps', 'flow', 'tips', 'q a', 'resources'];

export function skillChecks(md: string | null, w: W, truth: GroundTruth): Check[] {
  if (md === null) return [{ id: 'skill-md', ok: false, detail: 'SKILL.md is missing' }];
  const out: Check[] = [];
  const fm = /^---\n([\s\S]*?)\n---/.exec(md);
  const field = (k: string) => (fm?.[1] ?? '').match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.trim().replace(/^["']|["']$/g, '') ?? null;
  const name = field('name');
  const desc = field('description');
  out.push({ id: 'skill-name', ok: !!name && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64, detail: `name: ${JSON.stringify(name)}` });
  out.push({ id: 'skill-description', ok: !!desc && desc.length <= 1024 && !/[<>]/.test(desc), detail: desc ? `${desc.length} characters` : 'missing' });
  const headings = [...md.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => norm(m[1]).trim());
  const found = SECTION_ORDER.map((s) => headings.findIndex((h) => h.startsWith(s)));
  const present = found.filter((i) => i >= 0);
  const inOrder = present.every((v, i) => i === 0 || v > (present[i - 1] ?? -1));
  const missing = SECTION_ORDER.filter((_, i) => (found[i] ?? -1) < 0 && SECTION_ORDER[i] !== 'flow' && SECTION_ORDER[i] !== 'tips');
  out.push({ id: 'skill-sections', ok: inOrder && missing.length === 0, detail: `${inOrder ? 'in order' : 'out of order'}${missing.length ? `; missing: ${missing.join(', ')}` : ''}` });
  if (w.status === 'draft') out.push({ id: 'skill-draft-line', ok: /draft\s*[–—-]\s*not yet reviewed/i.test(md), detail: 'draft line under the title' });
  const unsafe = /!`|^```!|\$ARGUMENTS|\$\{|\$1\b/m.exec(md);
  out.push({ id: 'skill-neutralised', ok: !unsafe, detail: unsafe ? `contains ${JSON.stringify(unsafe[0])}` : 'no live shell or argument syntax' });
  const qa = truth.qa[0];
  if (qa) {
    const first = (s: string) => s.split(' ')[0] ?? s;
    const hasBoth = termHit(norm(md), first(qa.asker)) && termHit(norm(md), first(qa.answerer));
    out.push({ id: 'skill-qa', ok: hasBoth, detail: `Q&A names ${first(qa.asker)} and ${first(qa.answerer)}` });
  }
  return out;
}

function graphChecks(raw: unknown, w: W, g: Graph): Check[] {
  const out: Check[] = [];
  const parsed = WorkflowSchema.safeParse(raw);
  out.push({
    id: 'schema',
    ok: parsed.success,
    detail: parsed.success ? 'visuallearner/workflow@1' : parsed.error.issues.slice(0, 4).map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
  });
  const starts = w.nodes.filter((n) => n.type === 'start');
  const ends = w.nodes.filter((n) => n.type === 'end');
  out.push({ id: 'start-end', ok: starts.length === 1 && ends.length >= 1, detail: `${starts.length} start, ${ends.length} end` });
  const dangling = w.edges.filter((e) => !g.byId.has(e.from) || !g.byId.has(e.to));
  out.push({ id: 'edges', ok: dangling.length === 0, detail: dangling.length ? `${dangling.length} dangling` : `${w.edges.length} edges` });
  const start = starts[0];
  if (start) {
    const r = g.reach(start.id);
    const unreachable = w.nodes.filter((n) => !r.has(n.id));
    out.push({ id: 'reachable', ok: unreachable.length === 0, detail: unreachable.length ? `unreachable: ${unreachable.map((n) => n.id).join(', ')}` : 'all nodes reachable' });
  }
  return out;
}

function expectationChecks(w: W, truth: GroundTruth): Check[] {
  return truth.expectations.map((x) => {
    const texts: string[] = [];
    for (const where of x.where) {
      if (where === 'why' || where === 'expect' || where === 'detail') for (const n of w.nodes) texts.push(n[where] ?? '');
      if (where === 'rules') texts.push(...w.rules);
      if (where === 'whenToUse') texts.push(...w.whenToUse);
      if (where === 'knowledge') for (const k of w.knowledge) texts.push(`${k.text} ${k.answer ?? ''}`);
      if (where === 'parameters') for (const p of w.parameters) texts.push(`${p.name} ${p.description} ${p.examples.join(' ')}`);
    }
    const hit = texts.find((t) => t && matchTerms(norm(t), x.terms));
    return { id: x.id, ok: !!hit, detail: hit ? `${x.description}: ${JSON.stringify(hit.slice(0, 90))}` : x.description };
  });
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export function scorePack(input: PackInput, truth: GroundTruth): ScoreReport {
  const w = coerce(input.workflow);
  const g = graphOf(w);
  const cands = new Map<string, N[]>();
  const nearMiss = new Map<string, N[]>();
  for (const s of [...truth.mainSteps, ...truth.branchSteps]) {
    const r = stepCandidates(s, w, g);
    cands.set(s.id, r.hits);
    nearMiss.set(s.id, r.nearMiss);
  }
  const chain = longestChain(truth.mainSteps, cands, g);
  const base = { w, g, truth, cands, nearMiss, chain };
  const ctx: Ctx = { ...base, decisions: matchDecisions(base) };
  const categories = [scoreMain(ctx), scoreBranch(ctx), scoreDecisions(ctx), scoreQa(ctx), scoreEvidence(ctx, input)];
  return {
    title: w.title,
    total: round(categories.reduce((a, c) => a + c.points, 0), 1),
    max: categories.reduce((a, c) => a + c.max, 0),
    categories,
    packChecks: [...graphChecks(input.workflow, w, g), ...skillChecks(input.skillMd, w, truth)],
    expectations: expectationChecks(w, truth),
  };
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function formatReport(r: ScoreReport, packDir = ''): string {
  const lines: string[] = [];
  lines.push(`Score ${fmt(r.total)}/${r.max}  ${r.title}${packDir ? `  (${packDir})` : ''}`);
  for (const c of r.categories) {
    lines.push('');
    lines.push(`${c.label.padEnd(40)} ${fmt(c.points).padStart(4)}/${c.max}`);
    for (const i of c.items) {
      const mark = i.ok ? '  ok  ' : '  --  ';
      const pts = i.max ? `${fmt(round(i.points, 1))}/${fmt(round(i.max, 1))}` : fmt(round(i.points, 1));
      lines.push(`${mark}${i.label.slice(0, 64).padEnd(64)} ${pts.padStart(9)}  ${i.detail}`);
    }
  }
  lines.push('');
  lines.push('Pack checks (not scored)');
  for (const c of r.packChecks) lines.push(`${c.ok ? '  ok  ' : '  --  '}${c.id.padEnd(20)} ${c.detail}`);
  lines.push('');
  lines.push('Also expected (not scored)');
  for (const c of r.expectations) lines.push(`${c.ok ? '  ok  ' : '  --  '}${c.id.padEnd(20)} ${c.detail}`);
  return lines.join('\n');
}
