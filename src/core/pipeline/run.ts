// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The processing pipeline: prepare → transcribe → keyframes → frames → perceive → evidence → segment → notes →
// extract → verify → assemble → export → automate → knowledge. Each stage is cached under a key of its inputs (LLM
// stages include PROMPT_VERSION); on cancel, finished stages are kept and a rerun resumes from them. Notes, automate
// and knowledge add to the workflows: when one of them fails, the run warns and the workflows still count.
import { withRecordingWrite } from '../recording-write.ts';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { transcribeCacheKey, transcribeRecording, type SpeechOptions } from '../asr/index.ts';
import { withWorkflowWrite } from '../workflow-write.ts';
import { publishAutomation, publishProcessedPack } from './publish.ts';
import { writeLibraryIndex } from '../export/index-files.ts';
import { installWorkflow } from '../export/install.ts';
import { type PackRecording } from '../export/pack.ts';
import { renderNotesMd } from '../export/project.ts';
import { applyReconcile, currentPairs, itemsFromNotes } from '../knowledge.ts';
import { listRecordings, listWorkflows, readSession, readTimeline, readWorkflow, recordingDir, uniqueSlug, updateSession, writeSession, type WorkflowEntry } from '../library.ts';
import { rec } from '../paths.ts';
import { mergeCandidates, projectWorkflows, readProject, withProjectWrite, writeProject } from '../projects.ts';
import { readQuestions } from '../questions.ts';
import { withAudit } from '../llm/audit.ts';
import { withCache } from '../llm/cache.ts';
import { engineDestination } from '../llm/destination.ts';
import { createProvider } from '../llm/index.ts';
import { EngineError, type LLMProvider } from '../llm/types.ts';
import { renderFrames } from '../media/frames.ts';
import { IDLE_MINUTES } from '../../shared/capture-idle.ts';
import { selectKeyframes } from '../media/keyframes.ts';
import { expectsAudio } from '../media/inspect.ts';
import { prepareMedia } from '../media/prepare.ts';
import { loadOrScan } from '../media/scan.ts';
import type { Automation, ClickEvent, EngineConfig, FocusEvent, FrameInfo, FramePerception, Keyframe, NotesResult, ProgressEvent, RunConfig, RunSummary, SegmentResult, StageName, Transcript, VerifyChange, Workflow } from '../schemas.ts';
import type { DraftWorkflow } from '../schemas.ts';
import { CancelledError, isCancelled, mapLimit } from '../util/abort.ts';
import { ensureDir, hashValue, readJson, writeFileAtomic, writeJson } from '../util/fs.ts';
import { evidenceTranscript } from '../transcript-speakers.ts';
import { assembleWorkflow } from './assemble.ts';
import { AUTOMATE_VERSION, automateWorkflow } from './automate.ts';
import { addUsage, cachedStage, matchesStage, stageFile, workDir, type PipelineContext } from './context.ts';
import { writeTasks } from './write-tasks.ts';
import { RebuildRequired, previousRun, trackAttempt } from './resume.ts';
import { buildEvidence, renderLine, type EvidenceLog } from './evidence.ts';
import { SPAN_PAD, extractionRequest, taskInputs, verifyTask } from './extract.ts';
import { alignWorkflows, mergeWorkflows } from './merge.ts';
import { meetingNotes, writeNotes } from './notes.ts';
import { perceiveFrames } from './perceive.ts';
import { PROMPT_VERSION } from './prompts.ts';
import { reconcileItems } from './reconcile.ts';
import { SEGMENT_MERGE_VERSION, segmentRecording } from './segment.ts';

const EMPTY_NOTES: NotesResult = { summary: '', topics: [], decisions: [], actions: [], facts: [] };

/** A workflow's content without its timestamps, so a rewrite of the same workflow keeps the automate cache. */
const workflowContent = (wf: Workflow) => hashValue({ ...wf, createdAt: null, updatedAt: null, approvedAt: null });

const MEDIA_VERSION = 'media-3';
const KEYFRAME_VERSION = 'keyframes-2';
const ASSEMBLE_VERSION = 'assemble-5';

export interface RunOptions {
  speech?: SpeechOptions;
  /** The user explicitly accepted running invalidated dependencies again. */
  allowRebuild?: boolean;
  signal?: AbortSignal;
  emit?: (event: ProgressEvent) => void;
  /** Injected providers (tests); otherwise built from config.engines. */
  providers?: { perception: LLMProvider; reasoning: LLMProvider };
  env?: NodeJS.ProcessEnv;
}

export interface RunOutcome {
  workflows: string[];
  summary: RunSummary;
}

interface PreparedMedia {
  path: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
}

interface TaskDraft {
  taskId: string;
  draft: DraftWorkflow;
  changes: VerifyChange[];
  verified: boolean;
}

export async function runPipeline(config: RunConfig, opts: RunOptions = {}): Promise<RunOutcome> {
  const signal = opts.signal ?? new AbortController().signal;
  const notify = opts.emit ?? (() => {});
  const env = opts.env ?? process.env;
  const dir = config.recordingDir;
  const work = await ensureDir(workDir(dir));
  const initial = await withRecordingWrite(dir, async () => {
    const current = await readSession(dir);
    const resume = config.fresh.length ? null : previousRun(current);
    current.status = 'processing';
    await writeSession(dir, current);
    return { session: current, resume };
  });
  let { session } = initial;
  const { resume } = initial;
  const protectedRetry = !!resume && !opts.allowRebuild;
  // An increased frame limit applies to new work. Never silently exceed a newly reduced limit.
  const savedLimit = resume?.resume?.frameLimit;
  const frameLimit = protectedRetry && savedLimit && savedLimit > 0 && savedLimit < config.maxFrames ? savedLimit : config.maxFrames;
  const attempt = trackAttempt(dir, resume, frameLimit, notify, protectedRetry);
  const { usage, emit } = attempt;
  if (resume) notify({ type: 'usage', ...usage });
  const cacheDir = join(work, 'llm-cache');
  // --fresh asks the engine again: stages run again are not answered from the response cache.
  const engine = (cfg: EngineConfig, injected?: LLMProvider) => withAudit(withCache(injected ?? createProvider(cfg, { env }), cacheDir, { reuse: config.fresh.length === 0 }), rec.sent(dir), engineDestination(cfg, env));
  const providers = {
    perception: engine(config.engines.perception, opts.providers?.perception),
    reasoning: engine(config.engines.reasoning, opts.providers?.reasoning),
  };
  const ctx: PipelineContext = {
    config,
    dir,
    work,
    session,
    signal,
    perception: providers.perception,
    reasoning: providers.reasoning,
    usage,
    protect: protectedRetry ? attempt.protect : undefined,
    emit,
    warn: (stage, message, fix) => emit({ type: 'warning', stage, message, ...(fix ? { fix } : {}) }),
  };

  try {
    // 1. prepare
    const videoFile = join(dir, session.media.file);
    if (!existsSync(videoFile)) throw new EngineError(`The recording's video (${session.media.file}) is missing.`, 'Re-import the video or record again.');
    const st = statSync(videoFile);
    const prep = await cachedStage<PreparedMedia>(ctx, 'prepare', { MEDIA_VERSION, file: session.media.file, size: st.size, mtime: st.mtimeMs }, async () => {
      const r = await prepareMedia(videoFile, work, { signal });
      for (const w of r.warnings) ctx.warn('prepare', w);
      return { path: r.path, durationSec: r.durationSec, width: r.probe.width, height: r.probe.height, hasAudio: r.probe.hasAudio };
    }, stored => typeof stored.path === 'string' && existsSync(stored.path));
    const hasAudio = expectsAudio(session) && prep.value.hasAudio;
    if (session.media.hasAudio !== hasAudio || session.media.durationSec !== prep.value.durationSec || !session.audioCheck) {
      session = await withRecordingWrite(dir, () => updateSession(dir, (s) => {
        s.media.durationSec = prep.value.durationSec;
        s.media.hasAudio = hasAudio;
        if (!expectsAudio(s)) s.audioCheck = 'off';
        else if (!hasAudio) s.audioCheck = 'missing';
        else if (!s.audioCheck || s.audioCheck === 'missing') s.audioCheck = 'unverified';
        s.media.width ??= prep.value.width;
        s.media.height ??= prep.value.height;
      }));
      ctx.session = session;
    }
    const duration = prep.value.durationSec ?? 0;

    // 2. transcribe
    const tr = await cachedStage<Transcript>(
      ctx,
      'transcribe',
      { prep: prep.key, asr: transcribeCacheKey(dir, session, { speech: opts.speech, modelsDir: config.modelsDir, modelId: config.speechModel, mediaFile: prep.value.path }) },
      () =>
        transcribeRecording(dir, session, {
          speech: opts.speech,
          modelsDir: config.modelsDir,
          modelId: config.speechModel,
          signal,
          mediaFile: prep.value.path,
          onProgress: (p) => emit({ type: 'progress', stage: 'transcribe', done: Math.round(p.done), total: Math.round(p.total), message: p.message }),
          onWarning: (w) => ctx.warn('transcribe', w.message, w.fix),
        }),
    );
    if (tr.value.source === 'asr' && tr.value.segments.length && session.audioCheck !== 'signal') {
      session = await withRecordingWrite(dir, () => updateSession(dir, s => { s.audioCheck = 'signal'; }));
      ctx.session = session;
    }
    const transcript = evidenceTranscript(tr.value);

    // 3. keyframes
    const timeline = await readTimeline(dir);
    const clicks = timeline.filter((e): e is ClickEvent => e.type === 'click');
    const focus = timeline.filter((e): e is FocusEvent => e.type === 'focus');
    const timelineHash = hashValue(timeline);
    // Older recordings may have no live idle check. A transcript gap is only a candidate:
    // the frame selector must independently verify that the whole ending is stationary.
    const lastLine = transcript.reduce((end, cue) => Math.max(end, cue.end), 0);
    const lastInput = timeline.reduce((end, e) => e.type === 'focus' ? end : Math.max(end, e.t), 0);
    const after = Math.max(lastLine, lastInput, session.idleEnding ? duration - session.idleEnding.seconds : 0);
    const tail = (lastLine || session.idleEnding) && duration - after >= IDLE_MINUTES * 60 ? { quietAfterSec: after } : {};
    const basePlan = { MEDIA_VERSION, KEYFRAME_VERSION, prep: prep.key, clicks: hashValue(clicks), maxFrames: frameLimit };
    const legacyPlan = protectedRetry && tail.quietAfterSec !== undefined && await matchesStage(work, 'keyframes', basePlan);
    const plan = legacyPlan ? basePlan : { ...basePlan, ...tail };
    const kf = await cachedStage<Keyframe[]>(ctx, 'keyframes', plan, async () => {
      const { scan } = await loadOrScan(prep.value.path, join(work, 'scan.bin'), {
        signal,
        durationSec: duration || null,
        onProgress: (doneSec, totalSec) => emit({ type: 'progress', stage: 'keyframes', done: Math.round(doneSec), total: Math.round(totalSec ?? duration) }),
      });
      return selectKeyframes(scan, clicks, { durationSec: duration, maxFrames: frameLimit, ...tail });
    });

    // 4. frames
    const fr = await cachedStage<FrameInfo[]>(ctx, 'frames', { MEDIA_VERSION, kf: kf.key, timelineHash }, async () => {
      const r = await renderFrames(prep.value.path, kf.value, {
        workDir: work,
        durationSec: duration,
        clicks,
        focus,
        width: prep.value.width,
        height: prep.value.height,
        signal,
        onProgress: (done: number, total: number) => emit({ type: 'progress', stage: 'frames', done, total }),
      });
      for (const w of r.warnings) ctx.warn('frames', w);
      return r.frames;
    }, saved => Array.isArray(saved) && saved.every(f =>
      f && typeof f.file === 'string' && existsSync(join(work, f.file)) &&
      (!f.zoomFile || (typeof f.zoomFile === 'string' && existsSync(join(work, f.zoomFile))))));
    const frames = fr.value;

    // 5. perceive
    const pc = await cachedStage<FramePerception[]>(
      ctx,
      'perceive',
      { v: PROMPT_VERSION.perceive, sourceLabels: 1, frames: fr.key, tr: tr.key, engine: [providers.perception.id, providers.perception.model], title: session.title, notes: session.notes },
      () => perceiveFrames(ctx, providers.perception, frames, transcript),
    );
    const perceptions = new Map(pc.value.map((p) => [p.frameId, p] as const));

    // 6. evidence
    const ev = await cachedStage<EvidenceLog>(ctx, 'evidence', { pc: pc.key, tr: tr.key, timelineHash }, async () => buildEvidence(transcript, timeline, frames, pc.value));
    await ensureDir(work);
    const evidenceText = ev.value.lines.map(renderLine);

    // 7. segment
    const sg = await cachedStage<SegmentResult>(
      ctx,
      'segment',
      { v: PROMPT_VERSION.segment, merge: SEGMENT_MERGE_VERSION, ev: ev.key, engine: [providers.reasoning.id, providers.reasoning.model], title: session.title, notes: session.notes, people: session.participants },
      () => segmentRecording(ctx, providers.reasoning, ev.value.lines, transcript),
    );
    if (!sg.value.tasks.length) ctx.warn('segment', 'No repeatable task was found in this recording.', 'Add a note saying what the recording is about, or record the task again while narrating each step.');

    // 8. notes: decisions, action items, facts
    let notes = EMPTY_NOTES;
    try {
      const nt = await cachedStage<NotesResult>(
        ctx,
        'notes',
        { v: PROMPT_VERSION.notes, sg: sg.key, ev: ev.key, engine: [providers.reasoning.id, providers.reasoning.model], title: session.title, notes: session.notes, people: session.participants },
        () => writeNotes(ctx, providers.reasoning, ev.value.lines, sg.value, transcript),
      );
      notes = nt.value;
    } catch (err) {
      if (isCancelled(err) || signal.aborted) throw err;
      if (err instanceof RebuildRequired) throw err;
      ctx.warn('notes', `The meeting notes could not be written: ${(err as Error).message}`, 'The workflows are not affected. Process the recording again to retry.');
    }

    // 9. extract
    const reasoningLimit = Math.max(1, Math.min(2, providers.reasoning.capabilities.concurrency));
    const ex = await cachedStage<{ tasks: TaskDraft[] }>(ctx, 'extract', { v: PROMPT_VERSION.extract, sg: sg.key, engine: [providers.reasoning.id, providers.reasoning.model] }, async () => {
      const drafts = await writeTasks(ctx, sg.value.tasks, reasoningLimit, task =>
        extractionRequest(ctx, providers.reasoning, taskInputs(task, ev.value.lines, clicks, frames, sg.value.qa), perceptions),
        resume, protectedRetry);
      return { tasks: drafts.map((draft, i) => ({ taskId: sg.value.tasks[i]!.id, draft, changes: [], verified: false })) };
    });

    // 10. verify (critic)
    const vf = await cachedStage<{ tasks: TaskDraft[] }>(ctx, 'verify', { v: PROMPT_VERSION.verify, ex: ex.key, engine: [providers.reasoning.id, providers.reasoning.model] }, async () => {
      let done = 0;
      if (ex.value.tasks.length) emit({ type: 'progress', stage: 'verify', done, total: ex.value.tasks.length });
      const tasks = await mapLimit(
        ex.value.tasks,
        reasoningLimit,
        async (t) => {
          const task = sg.value.tasks.find((x) => x.id === t.taskId);
          if (!task) return t;
          try {
            const r = await verifyTask(ctx, providers.reasoning, t.draft, taskInputs(task, ev.value.lines, clicks, frames, sg.value.qa), perceptions);
            emit({ type: 'progress', stage: 'verify', done: ++done, total: ex.value.tasks.length, message: `${task.title}: ${r.changes.length} change(s)` });
            return { taskId: t.taskId, draft: r.draft, changes: r.changes, verified: true };
          } catch (err) {
            if (isCancelled(err) || signal.aborted) throw err;
            ctx.warn('verify', `The critic pass failed for “${task.title}”: ${(err as Error).message}`, 'The unverified draft is used; rerun processing to retry the check.');
            return t;
          }
        },
        signal,
      );
      return { tasks };
    });

    // 11. assemble
    const existing = await listWorkflows(config.library);
    const asm = await cachedStage<{ workflows: Workflow[]; fixes: string[] }>(ctx, 'assemble', { ASSEMBLE_VERSION, vf: vf.key, recordingId: session.id }, async () => {
      const taken = new Set<string>();
      const workflows: Workflow[] = [];
      const fixes: string[] = [];
      for (const t of vf.value.tasks) {
        const task = sg.value.tasks.find((x) => x.id === t.taskId);
        if (!task) continue;
        const prior = existing.find((w) => w.workflow.sources.some((s) => s.recordingId === session.id && s.taskId === task.id));
        const slug = prior?.slug ?? uniqueSlug(config.library, t.draft.title || task.title, taken);
        taken.add(slug);
        // Only evidence available to this task can corroborate its instructions.
        const scoped = taskInputs(task, [], clicks, frames, sg.value.qa);
        const r = assembleWorkflow({
          recordingId: session.id, recordingTitle: session.title, task, draft: t.draft, slug,
          clicks: scoped.clicks, frames: scoped.frames, qa: scoped.qa, focus,
          transcript: transcript.filter(s => s.start >= task.start - SPAN_PAD && s.start <= task.end + SPAN_PAD),
        });
        workflows.push(r.workflow);
        fixes.push(...r.fixes.map((f) => `${slug}: ${f}`));
        if (r.dropped) fixes.push(`${slug}: dropped ${r.dropped} duplicate, unverified or out-of-scope citation(s)`);
      }
      return { workflows, fixes };
    });
    for (const f of asm.value.fixes) emit({ type: 'log', message: `assemble: ${f}` });

    // 12. export (always runs: writes the packs and the recording's notes into the library)
    emit({ type: 'stage', stage: 'export', status: 'start' });
    const exportStarted = Date.now();
    const current = { id: session.id, dir, frames, transcript, evidenceLog: evidenceText };
    const slugs: string[] = [];
    // A recording filed under a project may be another take of a task the project already has: try merging into the
    // project's workflows with similar titles (the model decides; a different task stays a workflow of its own).
    const projectPacks = session.project ? projectWorkflows(existing, await listRecordings(config.library), session.project) : [];
    for (let wf of asm.value.workflows) {
      const taskId = wf.sources.find((s) => s.recordingId === session.id)?.taskId;
      const isMine = (w: WorkflowEntry) => w.workflow.sources.some((s) => s.recordingId === session.id && s.taskId === taskId);
      const withOthers = (w: WorkflowEntry) => w.workflow.sources.some((s) => s.recordingId !== session.id);
      // Where this task already lives — a workflow it was merged into, else its own earlier draft. The assemble cache
      // can still name an older slug, so the library decides, not the cache.
      const home = existing.find((w) => isMine(w) && withOthers(w)) ?? existing.find(isMine);
      if (home && home.slug !== wf.slug) wf = { ...wf, slug: home.slug };
      let prior = existing.find((w) => w.slug === wf.slug);
      // A cached slug that another recording's workflow took meanwhile (this run stopped after assemble, or two ran at
      // once) is never written over: this task gets a new one.
      if (prior && !isMine(prior)) {
        wf = { ...wf, slug: uniqueSlug(config.library, wf.title, new Set([...slugs, ...existing.map((w) => w.slug)])) };
        prior = undefined;
      }
      if (prior && (prior.workflow.status === 'approved' || prior.workflow.version > 1)) {
        const why = withOthers(prior) ? 'it also comes from other recordings' : prior.workflow.status === 'approved' ? 'you approved it' : 'you edited it';
        emit({ type: 'log', message: `Kept “${prior.workflow.title}” (${wf.slug}) as it is: ${why}.` });
        slugs.push(wf.slug);
        continue;
      }
      // Merge into an existing workflow of the same task when asked to. Comparing needs the engine: if that fails,
      // the workflow still lands on its own (with a warning) rather than failing the run.
      const separateDraft = wf;
      let mergeMessage: string | null = null;
      let mergedInto: Workflow | null = null;
      const targets = [...new Set([...config.mergeInto, ...mergeCandidates(projectPacks, session.id, wf.title)])];
      for (const target of targets) {
        if (target === wf.slug) continue;
        const base = await readWorkflow(config.library, target).catch(() => null);
        if (!base) {
          ctx.warn('export', `Workflow “${target}” to merge into was not found.`, 'Check the slug with `visuallearner list`.');
          continue;
        }
        // Already merged (an explicit --merge on a rerun): counting this recording again would inflate support.
        if (base.sources.some((s) => s.recordingId === session.id)) continue;
        try {
          const a = await alignWorkflows(providers.reasoning, base, wf, signal);
          addUsage(usage, a.inputTokens, a.outputTokens, a.cached);
          emit({ type: 'usage', ...usage });
          if (!a.align.sameTask) continue;
          const merged = mergeWorkflows(base, wf, a.align);
          mergeMessage = `Merged into “${base.title}”: ${merged.matched} matched, ${merged.added.length} new step(s)${merged.notPlaced ? `, ${merged.notPlaced} step(s) this take did differently kept as notes` : ''}${merged.changedAnswers ? `, ${merged.changedAnswers} question(s) answered differently than before — review them in Knowledge` : ''}.`;
          if (prior && prior.slug !== base.slug) emit({ type: 'log', message: `The earlier draft “${prior.workflow.title}” (${prior.slug}) from this recording is no longer needed; delete it from the Library.` });
          wf = merged.workflow;
          mergedInto = base;
          break;
        } catch (err) {
          if (isCancelled(err) || signal?.aborted) throw err;
          ctx.warn('export', `Couldn't compare “${wf.title}” with “${base.title}”: ${(err as Error).message}`, 'It was kept as a workflow of its own. Process the recording again to retry the merge.');
        }
      }
      // A merged workflow's timeline and transcript cover every take, not just this one.
      const others = mergedInto ? [...new Set(wf.sources.map((s) => s.recordingId))].filter((id) => id !== session.id) : [];
      const earlier = (await Promise.all(others.map((id) => packRecordingFrom(config.library, id)))).filter((r): r is PackRecording => r !== null);
      let result = await publishProcessedPack(config.library, wf, mergedInto ?? prior?.workflow ?? null, { recordings: [current, ...earlier] });
      if (!result.saved && mergedInto) {
        ctx.warn('export', 'The workflow changed while this recording was being compared.', 'Your review is preserved. This recording has its own draft in the Library.');
        wf = separateDraft;
        mergeMessage = null;
        result = await publishProcessedPack(config.library, wf, prior?.workflow ?? null, { recordings: [current] });
      }
      if (!result.saved && prior) {
        // A user may have removed the earlier draft while this recording was processing.
        if (result.current) slugs.push(result.current.slug);
        emit({ type: 'log', message: 'Kept the workflow change made while this recording was being processed.' });
        continue;
      }
      while (!result.saved) {
        if (result.current?.sources.some(s => s.recordingId === session.id && s.taskId === taskId)) break;
        wf = { ...wf, slug: uniqueSlug(config.library, wf.title, new Set(slugs)) };
        result = await publishProcessedPack(config.library, wf, null, { recordings: [current] });
      }
      if (!result.saved) {
        if (result.current) slugs.push(result.current.slug);
        continue;
      }
      if (mergeMessage) emit({ type: 'log', message: mergeMessage });
      slugs.push(wf.slug);
      if (config.install.length) {
        try {
          await withWorkflowWrite(config.library, wf.slug, () => installWorkflow(config.library, wf.slug, config.install, { env }));
          emit({ type: 'log', message: `Installed ${wf.slug} to ${config.install.join(', ')}.` });
        } catch (err) {
          ctx.warn('export', `Could not install ${wf.slug}: ${(err as Error).message}`);
        }
      }
    }
    const workflows = [...new Set(slugs)];
    const notesFile = meetingNotes(session, notes, sg.value, transcript, workflows);
    await writeJson(rec.notes(dir), notesFile);
    await writeFileAtomic(rec.notesMd(dir), renderNotesMd(notesFile, session.title));
    await writeLibraryIndex(config.library);
    emit({ type: 'stage', stage: 'export', status: 'done', seconds: (Date.now() - exportStarted) / 1000 });

    // 13. automate: a brief and a dry run per workflow; gaps become questions for the owner
    const finals: Workflow[] = [];
    for (const slug of workflows) {
      const wf = await readWorkflow(config.library, slug).catch(() => null);
      if (wf) finals.push(wf);
    }
    try {
      const au = await cachedStage<{ automations: Automation[] }>(
        ctx,
        'automate',
        { v: AUTOMATE_VERSION, engine: [providers.reasoning.id, providers.reasoning.model], workflows: finals.map(workflowContent) },
        async () => {
          let done = 0;
          if (finals.length) emit({ type: 'progress', stage: 'automate', done, total: finals.length });
          const automations = await mapLimit(
            finals,
            reasoningLimit,
            async (wf) => {
              const asked = (await readQuestions(config.library, wf.slug)).filter((q) => q.status !== 'answered').map((q) => q.question);
              const r = await automateWorkflow(providers.reasoning, wf, { signal, asked, onWarning: (m) => ctx.warn('automate', m, 'The brief is kept. Update it from the workflow’s Automation tab to retry the dry run.') });
              usage.calls += r.usage.calls;
              usage.cachedCalls += r.usage.cachedCalls;
              usage.inputTokens += r.usage.inputTokens;
              usage.outputTokens += r.usage.outputTokens;
              emit({ type: 'usage', ...usage });
              emit({ type: 'progress', stage: 'automate', done: ++done, total: finals.length, message: wf.title });
              return r.automation;
            },
            signal,
          );
          return { automations };
        },
      );
      for (const a of au.value.automations) {
        const wf = finals.find((w) => w.slug === a.slug);
        if (!wf) continue;
        const added = await publishAutomation(config.library, wf, a);
        if (added === null) {
          ctx.warn('automate', 'The workflow changed while its brief was being drafted.', 'The latest edits are preserved. Update the brief from the Automation tab.');
          continue;
        }
        emit({ type: 'log', message: `Automation brief for “${wf.title}”: dry run ${a.dryRun?.verdict ?? 'not run'}${added ? `, ${added} new question(s) for you` : ''}.` });
      }
    } catch (err) {
      if (isCancelled(err) || signal.aborted) throw err;
      ctx.warn('automate', `The automation brief could not be written: ${(err as Error).message}`, 'The workflows are ready. Write the brief later from the workflow’s Automation tab.');
    }

    // 14. knowledge: merge the notes into the recording's project
    if (!session.project) {
      emit({ type: 'stage', stage: 'knowledge', status: 'skipped', detail: 'Not filed under a project.' });
    } else {
      const started = Date.now();
      const slug = session.project;
      try {
        const items = itemsFromNotes(notesFile, session, transcript);
        const key = hashValue({ v: PROMPT_VERSION.reconcile, items });
        const before = await readProject(config.library, slug);
        if (before.merged.some((m) => m.recordingId === session.id && m.key === key)) {
          emit({ type: 'stage', stage: 'knowledge', status: 'cached' });
        } else {
          emit({ type: 'stage', stage: 'knowledge', status: 'start' });
          const call = await reconcileItems(providers.reasoning, before, items, session.title, signal);
          if (call.called) {
            addUsage(usage, call.inputTokens, call.outputTokens, call.cached);
            emit({ type: 'usage', ...usage });
          }
          await withProjectWrite(config.library, slug, () => withRecordingWrite(dir, async () => {
            const latest = await readProject(config.library, slug);
            const current = await readSession(dir);
            if (signal.aborted) throw new CancelledError();
            if (current.id !== session.id || current.project !== slug || latest.createdAt !== before.createdAt || latest.slug !== slug) {
              throw new Error('The recording or its project changed during processing. Check its destination before retrying.');
            }
            if (latest.merged.some(m => m.recordingId === session.id && m.key === key)) return;
            const r = applyReconcile(latest, items, currentPairs(before, latest, call.pairs));
            const at = new Date().toISOString();
            await writeProject(config.library, { ...r.project, merged: [...latest.merged.filter((m) => m.recordingId !== session.id), { recordingId: session.id, key, at }] });
            emit({ type: 'log', message: `Project “${latest.title}”: ${r.added} new, ${r.confirmed} confirmed, ${r.updated} changed, ${r.conflicts} contradiction(s) to review.` });
          }));
          emit({ type: 'stage', stage: 'knowledge', status: 'done', seconds: (Date.now() - started) / 1000 });
        }
      } catch (err) {
        if (isCancelled(err) || signal.aborted) throw err;
        emit({ type: 'stage', stage: 'knowledge', status: 'failed', seconds: (Date.now() - started) / 1000 });
        ctx.warn('knowledge', `Project “${slug}” could not be updated: ${(err as Error).message}`, 'Process the recording again to retry, or file it under another project.');
      }
    }

    await attempt.drain();
    const done = attempt.summary(true);
    session = await withRecordingWrite(dir, () => updateSession(dir, (s) => {
      s.status = 'processed';
      s.workflows = workflows;
      s.lastRun = done;
    }));
    notify({ type: 'usage', ...usage });
    emit({ type: 'result', workflows: slugs, summary: done });
    return { workflows: slugs, summary: done };
  } catch (err) {
    const cancelled = isCancelled(err) || signal.aborted;
    const message = cancelled ? 'Processing was cancelled.' : (err as Error).message;
    const fix = cancelled ? 'Process it again to resume from the last finished stage.' : err instanceof EngineError ? err.fix : 'Process it again to resume from the last finished stage; if it keeps failing, run `visuallearner doctor`.';
    await attempt.drain();
    const s = attempt.summary(true, message, fix, err instanceof RebuildRequired ? err.stage : null);
    await withRecordingWrite(dir, () => updateSession(dir, (x) => {
      x.status = cancelled ? 'cancelled' : 'failed';
      x.lastRun = s;
    })).catch(() => {});
    emit({ type: 'error', message, fix, summary: s });
    if (cancelled && !(err instanceof CancelledError)) throw new CancelledError();
    throw err;
  }
}

export type { StageName };

/** What a pack needs from an earlier recording, read from its finished stages; null when they're gone. */
async function packRecordingFrom(library: string, id: string): Promise<PackRecording | null> {
  const dir = recordingDir(library, id);
  const work = rec.work(dir);
  try {
    const [tr, frames, ev] = await Promise.all([
      readJson<Transcript>(stageFile(work, 'transcribe')),
      readJson<FrameInfo[]>(stageFile(work, 'frames')),
      readJson<EvidenceLog>(stageFile(work, 'evidence')),
    ]);
    return { id, dir, frames, transcript: evidenceTranscript(tr), evidenceLog: ev.lines.map(renderLine) };
  } catch {
    return null;
  }
}
