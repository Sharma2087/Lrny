// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { join } from 'node:path';
import { loadPack, openLibrary, safeName } from '../mcp/safe-fs.ts';
import { readSession, readWorkflow, writeWorkflowJson } from '../core/library.ts';
import { readQuestions, recordAnswer, withAnswer } from '../core/questions.ts';
import { reviewAfterEdit } from '../core/workflow-review.ts';
import { redactDeep } from '../core/secrets.ts';
import { readProject, withProjectWrite, writeProject } from '../core/projects.ts';
import { checkInput, proposeAnswer, openQuestions, projectEvidence, type CheckRequest, type CheckPreview } from '../core/question-review.ts';
import { checkQuestion } from '../core/question-check.ts';
import { neutralize, oneLine } from '../core/export/sanitize.ts';
import { hashValue } from '../core/util/fs.ts';
import { rec } from '../core/paths.ts';
import { Transcript, type Settings, type Workflow } from '../core/schemas.ts';
import { engineDestination, claudeCodeCloud } from '../core/llm/destination.ts';
import { withAudit } from '../core/llm/audit.ts';
import { createProvider } from '../core/llm/index.ts';
import { assertLocalOnly } from '../core/settings.ts';

/** Caller holds the workflow write lock. A failed workflow write must leave the question open. */
export async function saveOwnerAnswer(root: string, before: Workflow, id: string, answer: string, by: string | null, expectedVersion?: number) {
  const question = (await readQuestions(root, before.slug)).find(q => q.id === id);
  if (!question || (expectedVersion !== undefined && (before.version !== expectedVersion || question.status !== 'open')))
    throw new Error('This workflow or question changed. Reopen the review.');
  if (!answer.trim()) throw new Error('Type an answer first.');
  const next = withAnswer(before, question, answer, by);
  const item = redactDeep(next.knowledge.at(-1)!);
  // If an earlier save was interrupted between files, repeating the same answer
  // only needs to finish the question log. A different answer remains a new fact.
  const previous = before.knowledge.at(-1);
  const repeated = question.status === 'open' && previous?.kind === 'qa' &&
    previous.question === item.question && previous.answer === item.answer &&
    previous.asker === item.asker && previous.answerer === item.answerer &&
    JSON.stringify(previous.nodeIds) === JSON.stringify(item.nodeIds);
  let wf = before;
  if (!repeated) {
    next.knowledge[next.knowledge.length - 1] = item;
    wf = reviewAfterEdit(before, next);
    await writeWorkflowJson(root, wf);
  }
  try {
    await recordAnswer(root, before.slug, id, item.answer!, by);
  } catch {
    throw new Error('The workflow contains your answer, but the question log could not be updated. Reopen the workflow and retry the same answer.');
  }
  return wf;
}

export async function proposeProjectAnswer(root: string, project: string, slug: string, version: number, id: string) {
  const fs = await openLibrary(root);
  await fs.resolve('projects', safeName(project), 'project.json');
  return withProjectWrite(root, project, async () => {
    const wf = await loadPack(fs, slug);
    const p = await readProject(root, project);
    if (p.slug !== project || version !== wf.version || !wf.sources.length) throw new Error('Reopen the latest workflow.');
    for (const source of wf.sources) {
      const rid = safeName(source.recordingId);
      await fs.resolve('recordings', rid, 'session.json');
      if ((await readSession(join(fs.root, 'recordings', rid))).project !== project)
        throw new Error('All source recordings must belong to the same project.');
    }
    await writeProject(root, proposeAnswer(p, wf, id));
  });
}

export function questionRoute(settings: Settings, scope: unknown) {
  const cfg = settings.engines.reasoning;
  const dest = engineDestination(cfg, process.env);
  let allowed = cfg.provider !== 'handoff' && cfg.provider !== 'fake' &&
    (cfg.provider !== 'claude-code' || !!claudeCodeCloud(process.env)) && (!settings.localOnly || dest.local);
  if (cfg.provider === 'openai' && !cfg.model?.trim()) allowed = false;
  if (cfg.baseUrl && (cfg.provider === 'anthropic' || cfg.provider === 'openai')) {
    try {
      const url = new URL(cfg.baseUrl);
      allowed &&= !url.username && !url.password && !url.search && !url.hash &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && dest.local));
    } catch { allowed = false; }
  }
  const label = allowed ? [dest.engine, cfg.model, dest.where].filter(Boolean).join(' · ') :
    'Choose an available reasoning engine in Settings or review the evidence yourself.';
  return { allowed, local: dest.local, label, token: hashValue([cfg, settings.localOnly, dest, scope]) };
}

/** The renderer may select one open question and supply an excerpt, never a path or an arbitrary engine prompt. */
export async function questionContext(root: string, request: CheckRequest) {
  const { slug, version, key, excerpt } = request;
  if (typeof excerpt !== 'string' || excerpt.length > 2000) throw new Error('Use a project excerpt of up to 2,000 characters.');
  const fs = await openLibrary(root);
  await fs.resolve('workflows', safeName(slug), 'workflow.json');
  const wf = await readWorkflow(root, slug);
  const found = openQuestions(wf, await readQuestions(root, slug)).filter(q => q.key === key);
  const q = found[0];
  if (!q || found.length !== 1 || wf.version !== version || wf.slug !== slug) throw new Error('Reopen this question on the latest workflow.');
  const ids = [...new Set(wf.sources.map(s => safeName(s.recordingId)))];
  const memberships = new Set<string | null>();
  const dirs = new Map<string, string>();
  for (const id of ids) {
    const path = ['recordings', id];
    if (!await fs.exists(...path, 'session.json')) { memberships.add(null); continue; }
    const dir = await fs.resolve(...path);
    if (dir !== join(fs.root, ...path)) throw new Error('Choose a recording in this library.');
    await fs.resolve(...path, 'session.json');
    memberships.add((await readSession(dir)).project);
    dirs.set(id, dir);
  }
  const projectId = memberships.size === 1 ? [...memberships][0] : null;
  // A removed or unresolvable project contributes no evidence. Never reuse a
  // preview from before it went offline or follow a linked library entry.
  const project = projectId && await fs.exists('projects', safeName(projectId), 'project.json')
    ? await readProject(root, projectId) : null;
  if (project && project.slug !== projectId) throw new Error('Reopen the current project.');
  const input = checkInput(wf, q, projectEvidence(project).facts, excerpt);

  // Revisit the actual cues around this question, including the next speaker's response.
  // Do not submit the full transcript or recompute the recording.
  const k = wf.knowledge.find(k => 'recorded:' + k.id === key);
  const citations = [...(k ? [k] : []), ...wf.nodes.filter(n => q.nodes.includes(n.id)).flatMap(n => n.evidence)];
  const windows: { id: string; t: number }[] = [];
  for (const e of citations) {
    const id = e.recordingId ?? (ids.length === 1 ? ids[0] : null);
    const t = e.t;
    if (!id || !dirs.has(id) || t === null || windows.some(w => w.id === id && Math.abs(w.t - t) <= 12)) continue;
    windows.push({ id, t });
    if (windows.length >= 2) break;
  }
  for (const id of new Set(windows.map(w => w.id))) {
    const path = ['recordings', id, '.vl', 'transcribe.json'];
    if (!await fs.exists(...path)) continue;
    if (await fs.resolve(...path) !== join(fs.root, ...path)) throw new Error('The transcript must belong to this recording.');
    const transcript = Transcript.safeParse(JSON.parse(await fs.readText(...path)));
    if (!transcript.success) continue;
    for (const { t } of windows.filter(w => w.id === id)) {
      const cues = transcript.data.segments.filter(s => s.end >= t - 4 && s.start <= t + 16).slice(0, 8);
      // Keep adjacent cues together. Timestamps in the middle of a sentence
      // can hide qualifications or prevent an intact sentence from matching.
      const text = oneLine(neutralize(cues.map(s => s.text).join(' ')));
      if (text && text.length <= 2000) input.sources.push({ label: 'Transcript near ' + Math.floor(t) + ' s', text });
    }
  }
  const dir = dirs.get(windows[0]?.id ?? '') ?? [...dirs.values()][0];
  if (!dir) throw new Error('The original recording is unavailable. Review the question locally.');
  return { input, scope: [root, slug, version, key, projectId, !!project, input], log: rec.sent(dir) };
}

export function questionChecks(root: () => string, settings: () => Settings, keys: (cfg: Settings['engines']['reasoning']) => Promise<Record<string, string>>) {
  const active = new Map<string, AbortController>();
  return {
    previewQuestion: async (request: CheckRequest): Promise<CheckPreview> => {
      const { input, scope } = await questionContext(root(), request);
      return { input, route: questionRoute(settings(), scope) };
    },
    cancelQuestionCheck: async (token: string) => { active.get(token)?.abort(); },
    recheckQuestion: async (request: CheckRequest, token: string) => {
      if (active.has(token)) throw new Error('This check is already running.');
      const controller = new AbortController();
      active.set(token, controller);
      try {
        const library = root();
        const { input, scope, log } = await questionContext(library, request);
        const guard = () => {
          controller.signal.throwIfAborted();
          const current = settings(), route = questionRoute(current, scope);
          if (root() !== library || !route.allowed || route.token !== token) throw new Error('The evidence or destination changed. Preview this question again.');
          assertLocalOnly(current, [current.engines.reasoning]);
          return current.engines.reasoning;
        };
        const cfg = guard();
        const env = { ...process.env, ...await keys(cfg) };
        guard();
        const provider = withAudit(createProvider(cfg, { env }), log, engineDestination(cfg, env));
        const result = await checkQuestion(input, provider, AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]));
        controller.signal.throwIfAborted();
        return result;
      } catch (error) {
        if (controller.signal.aborted) throw new Error('Check stopped. No answer was saved.');
        throw error;
      } finally { active.delete(token); }
    },
  };
}
