// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Library reads and review edits for the renderer. Frames and videos are served through the vl-file:// protocol,
// which only serves files inside the library.
import { net, protocol } from 'electron';
import { REMUX_NAME } from '../core/media/prepare.ts';
import { localVideoResponse, videoContentType } from './local-video.ts';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getWorkspaceStarter, linkAgentFolder, readAgentFolders, syncAgentFolders, syncLinkedProjects, unlinkAgentFolder, unlinkAllAgentFolders } from '../core/agent-folders.ts';
import { readAsks, resolveAsk } from '../core/asks.ts';
import type { AgentFolderOptions } from '../core/export/agent-folder.ts';
import { writeProjectAdrs } from '../core/export/adr.ts';
import { readAutomation, refreshAutomationMd, refreshReviewedAutomation, writeAutomation } from '../core/export/automation.ts';
import { projectKnowledgeFile } from '../core/project-knowledge-file.ts';
import { autoInstallApproved, installWorkflow, installedTargets, refreshInstalled, uninstallWorkflow } from '../core/export/install.ts';
import { writeLibraryIndex } from '../core/export/index-files.ts';
import { isSafeSegment, layoutSteps } from '../core/export/common.ts';
import { readReviewChanges, refreshPack } from '../core/export/pack.ts';
import { renderSkillPreview } from '../core/export/skill.ts';
import { workflowOverview } from '../shared/workflow-preview.ts';
import { nodeById, validateGraph } from '../core/graph.ts';
import { legacyAudio } from '../core/media/inspect.ts';
import { recordingCovers } from '../core/recording-covers.ts';
import { listInbox } from '../core/inbox.ts';
import { readInboxWorkflows } from '../core/ready.ts';
import { approveSnapshot, factCounts, recordingFacts, reviewFact, type FactReview } from '../core/knowledge.ts';
import { WORKFLOW_CHANGED } from '../shared/api.ts';
import { deleteRecording, deleteWorkflow, listRecordings, listWorkflows, readSession, readTimeline, readWorkflow, recordingDir, workflowDir, writeWorkflowJson, type RecordingEntry } from '../core/library.ts';
import { readSent } from '../core/llm/audit.ts';
import { lib, rec } from '../core/paths.ts';
import { createProject, deleteProject, listProjects, projectDir, projectRecordings, projectWorkflows, readProject, updateProject, workflowProject } from '../core/projects.ts';
import { askQuestion, dismissQuestion, readQuestions, recordAnswer } from '../core/questions.ts';
import { guideSteps, stepNotes } from '../core/project-learning.ts';
import { inboxForReview } from '../core/learning-store.ts';
import { saveOwnerAnswer } from './question-review.ts';
import { understand, understandProject, workflowReadiness } from '../core/understanding.ts';
import { approveReviewedWorkflow, reviewAfterEdit, reviewSpeakers } from '../core/workflow-review.ts';
import { summarizeSpeakers, transcriptPage, evidenceTranscript } from '../core/transcript-speakers.ts';
import { openLibrary, safeName } from '../mcp/safe-fs.ts';
import { MeetingNotes, Workflow, type InstallTarget, type Project, type Transcript, type Workflow as WorkflowT } from '../core/schemas.ts';
import { readJsonIfExists } from '../core/util/fs.ts';
import type { LibrarySnapshot, ProjectDetail, ProjectSummary, RecordingDetail, RecordingSummary, SettleAssumption, WorkflowDetail, WorkflowFile, WorkflowSummary } from '../shared/api.ts';
import type { ProcessManager } from './processing.ts';

export const FILE_SCHEME = 'vl-file';

export function registerFileScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
}

/** vl-file://lib/<path inside the library> → the file, or 404/403. */
export function handleFileScheme(getLibrary: () => string): void {
  protocol.handle(FILE_SCHEME, (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const root = safeReal(getLibrary());
    const target = resolve(root, rel);
    if (!existsSync(target)) return new Response('Not found', { status: 404 });
    const real = safeReal(target);
    if (relative(root, real).split(sep)[0]?.toLowerCase() === '.meeting-reviews') return new Response('Forbidden', { status: 403 });
    if (real !== root && !real.startsWith(root + sep)) return new Response('Forbidden', { status: 403 });
    const type = videoContentType(real);
    if (type) return localVideoResponse(real, type, req);
    return net.fetch(pathToFileURL(real).toString(), { headers: req.headers });
  });
}

function safeReal(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function fileUrl(library: string, abs: string): string {
  const rel = relative(library, abs).split(sep).map(encodeURIComponent).join('/');
  return `${FILE_SCHEME}://lib/${rel}`;
}

export function summarize(wf: WorkflowT, installedTo: InstallTarget[], more: Pick<WorkflowSummary, 'openQuestions' | 'inProject'>): WorkflowSummary {
  return {
    slug: wf.slug,
    title: wf.title,
    summary: wf.summary,
    status: wf.status,
    ...workflowOverview(wf),
    apps: wf.apps,
    updatedAt: wf.updatedAt,
    installedTo,
    sources: wf.sources.length,
    ...more,
  };
}

export class LibraryService {
  getLibrary: () => string;
  processes: ProcessManager;
  /** The person's name: who answered a question or confirmed an assumption. */
  getOwner: () => string | null;
  onFoldersSynced?: () => void;
  constructor(getLibrary: () => string, processes: ProcessManager, getOwner: () => string | null = () => null) {
    this.getLibrary = getLibrary;
    this.processes = processes;
    this.getOwner = getOwner;
  }

  private recordingSummary(library: string, r: RecordingEntry, cover?: string): RecordingSummary {
    const frames = join(rec.work(r.dir), 'frames');
    const cited = cover ? join(frames, cover + '.jpg') : null;
    const thumb = cited && existsSync(cited) ? cited : join(frames, 'f001.jpg');
    return {
      id: r.id,
      title: r.session.title,
      createdAt: r.session.createdAt,
      source: r.session.source,
      link: r.session.link,
      project: r.session.project,
      status: this.processes.isRunning(r.id) ? 'processing' : r.session.status,
      durationSec: r.session.media.durationSec,
      workflows: r.session.workflows,
      warnings: r.session.warnings,
      thumbnail: existsSync(thumb) ? fileUrl(library, thumb) : null,
    };
  }

  async snapshot(): Promise<LibrarySnapshot> {
    const library = this.getLibrary();
    const [recs, wfs, projects] = await Promise.all([listRecordings(library), listWorkflows(library), listProjects(library)]);
    const covers = recordingCovers(wfs.map(w => w.workflow));
    const sources = await readInboxWorkflows(library, wfs);
    const open = new Map(sources.map(({ workflow, questions }) => [workflow.slug, questions.filter(q => q.status === 'open').length]));
    const inProject = new Set(projects.flatMap((p) => projectWorkflows(wfs, recs, p.slug).map((w) => w.slug)));
    return {
      library,
      inbox: listInbox(sources, projects.map(p => p.project)),
      recordings: recs.map((r) => this.recordingSummary(library, r, covers.get(r.id))),
      workflows: await Promise.all(wfs.map(async (w) => summarize(w.workflow, await installedTargets(w.slug), { openQuestions: open.get(w.slug) ?? 0, inProject: inProject.has(w.slug) }))),
      projects: await Promise.all(
        projects.map(async (p): Promise<ProjectSummary> => {
          const pw = projectWorkflows(wfs, recs, p.slug);
          const openQuestions = pw.reduce((n, w) => n + (open.get(w.slug) ?? 0), 0);
          return {
            slug: p.slug,
            title: p.project.title,
            description: p.project.description,
            updatedAt: p.project.updatedAt,
            recordings: projectRecordings(recs, p.slug).length,
            workflows: pw.length,
            facts: factCounts(p.project),
            openQuestions,
          };
        }),
      ),
    };
  }

  private async transcript(id: string, library: string): Promise<Transcript | null> {
    const dir = recordingDir(library, safeName(id, 'recording'));
    if (!existsSync(rec.workFile(dir, 'transcribe.json'))) return null;
    const files = await openLibrary(library);
    const file = await files.resolve('recordings', id, '.vl', 'transcribe.json');
    const saved = await readJsonIfExists<Transcript>(file);
    return Array.isArray(saved?.segments) ? saved : null;
  }

  async recordingPassages(id: string, group: string | null, offset: number) {
    return transcriptPage(await this.transcript(id, this.getLibrary()), group, offset);
  }

  async recording(id: string, library = this.getLibrary()): Promise<RecordingDetail> {
    const dir = recordingDir(library, id);
    const session = await readSession(dir);
    const timeline = await readTimeline(dir);
    const transcript = await this.transcript(id, library);
    const notes = MeetingNotes.safeParse(await readJsonIfExists(rec.notes(dir)));
    const video = join(dir, session.media.file);
    let seekableVideoUrl: string | null = null;
    // Do not trust a file path from cached JSON. Only the known local remux can be offered for seeking.
    const copy = rec.workFile(dir, REMUX_NAME);
    if (existsSync(video) && existsSync(copy)) {
      try {
        const prepared = await readJsonIfExists<{ path: string }>(rec.workFile(dir, 'prepare.json'));
        if (prepared?.path === copy && statSync(copy).mtimeMs >= statSync(video).mtimeMs) {
          seekableVideoUrl = fileUrl(library, copy);
        }
      } catch { /* Cache was removed, keep the original available. */ }
    }
    // A missing or unreadable project must not make the recording itself unavailable.
    const project = session.project ? await readProject(library, session.project).catch(() => null) : null;
    return {
      legacyAudio: this.processes.isRunning(id) ? undefined : await legacyAudio(rec.video(dir), session),
      projectFacts: project && project.slug === session.project ? recordingFacts(project, id) : null,
      session: this.processes.isRunning(id) ? { ...session, status: 'processing' } : session,
      dir,
      seekableVideoUrl,
      videoUrl: existsSync(video) ? fileUrl(library, video) : null,
      processing: this.processes.get(id),
      speakers: summarizeSpeakers(transcript),
      clicks: timeline.filter((e) => e.type === 'click').length,
      markers: timeline.filter((e) => e.type === 'marker').length,
      notes: notes.success ? notes.data : null,
      sent: await readSent(rec.sent(dir)),
    };
  }

  async workflow(slug: string): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    const dir = workflowDir(library, slug);
    const wf = await readWorkflow(library, slug);
    const [automation, questions, recs] = await Promise.all([readAutomation(library, slug), readQuestions(library, slug), listRecordings(library)]);
    const projectSlug = workflowProject(wf, recs);
    const project = projectSlug ? await readProject(library, projectSlug).catch(() => null) : null;
    const spoken = new Set(wf.nodes.flatMap((n) => n.evidence.filter((e) => e.kind === 'speech' || e.kind === 'qa').map((e) => e.recordingId ?? (wf.sources.length === 1 ? wf.sources[0]?.recordingId : null))));
    const transcripts = await Promise.all(recs.filter((r) => spoken.has(r.id)).map(async (r) => {
      const t = await this.transcript(r.id, library);
      return [r.id, t ? evidenceTranscript(t) : []] as const;
    }));
    const frames: Record<string, string> = {};
    const framesDir = join(dir, 'frames');
    if (existsSync(framesDir)) {
      for (const recId of await readdir(framesDir)) {
        const sub = join(framesDir, recId);
        if (!statSync(sub).isDirectory()) continue;
        for (const f of await readdir(sub)) {
          const id = f.replace(/\.jpg$/, '');
          frames[id] ??= fileUrl(library, join(sub, f));
          frames[`${recId}/${id}`] = fileUrl(library, join(sub, f));
        }
      }
    }
    return {
      workflow: wf,
      stepNotes: project ? stepNotes(wf, project, new Set(recs.filter(r => r.session.project === project.slug).map(r => r.id))) : [],
      reviewChanges: await readReviewChanges(library, wf),
      evidenceSpeakers: reviewSpeakers(wf, new Map(transcripts)),
      dir,
      frames,
      files: await listFiles(dir),
      installedTo: await installedTargets(slug),
      skillMarkdown: renderSkillPreview(wf, automation),
      automation,
      automationCurrent: automation !== null && automation.workflowVersion === wf.version,
      questions,
      project: project ? { slug: project.slug, title: project.title } : null,
    };
  }

  // -------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------

  async project(slug: string): Promise<ProjectDetail> {
    const library = this.getLibrary();
    const [project, recs, wfs] = await Promise.all([readProject(library, slug), listRecordings(library), listWorkflows(library)]);
    const members = projectRecordings(recs, slug);
    const pw = projectWorkflows(wfs, recs, slug);
    const covers = recordingCovers(pw.map(w => w.workflow));
    const questions: ProjectDetail['questions'] = [];
    const readiness: ProjectDetail['readiness'] = [];
    const parts = [];
    for (const w of pw) {
      const numbers = layoutSteps(w.workflow).numbers;
      const [onFile, automation] = await Promise.all([readQuestions(library, w.slug), readAutomation(library, w.slug)]);
      readiness.push(workflowReadiness(w.workflow, automation, onFile));
      parts.push(understand(w.workflow, automation, onFile, automation !== null && automation.workflowVersion === w.workflow.version));
      for (const q of onFile) {
        const node = q.nodeId ? nodeById(w.workflow, q.nodeId) : undefined;
        const step = node ? { nodeId: node.id, number: numbers.get(node.id) ?? node.id, title: node.title } : null;
        questions.push({ slug: w.slug, workflowTitle: w.workflow.title, question: q, step });
      }
    }
    questions.sort((a, b) => b.question.askedAt.localeCompare(a.question.askedAt));
    const unanswered: ProjectDetail['unanswered'] = [];
    for (const r of members) {
      const notes = MeetingNotes.safeParse(await readJsonIfExists(rec.notes(r.dir)));
      if (!notes.success) continue;
      for (const q of notes.data.qa) if (!q.answer) unanswered.push({ recordingId: r.id, recordingTitle: r.session.title, question: q.question, asker: q.asker, t: q.t });
    }
    return {
      project,
      guide: guideSteps(pw.map(w => w.workflow), new Set(members.map(r => r.session.id))),
      reports: await inboxForReview(library, slug),
      dir: projectDir(library, slug),
      recordings: members.map((r) => this.recordingSummary(library, r, covers.get(r.id))),
      workflows: await Promise.all(pw.map(async (w) => summarize(w.workflow, await installedTargets(w.slug), { openQuestions: questions.filter((q) => q.slug === w.slug && q.question.status === 'open').length, inProject: true }))),
      questions,
      unanswered,
      readiness,
      understanding: understandProject(parts, project.facts),
      agentFolders: await readAgentFolders(library, slug),
      asks: await readAsks(library, slug),
    };
  }

  // -------------------------------------------------------------------------
  // Code folders: where agents find a project's approved workflows and knowledge
  // -------------------------------------------------------------------------

  async isLinkedFolder(slug: string, folder: string): Promise<boolean> {
    return (await readAgentFolders(this.getLibrary(), slug)).some((l) => l.path === folder);
  }

  async linkAgentFolder(slug: string, folder: string, options: Partial<AgentFolderOptions>): Promise<ProjectDetail> {
    await this.queued(() => linkAgentFolder(this.getLibrary(), slug, folder, options));
    return this.project(slug);
  }

  workspaceStarter(slug: string, folder: string, path: string, syncedAt: string) {
    const library = this.getLibrary();
    return this.queued(() => getWorkspaceStarter(library, slug, folder, path, syncedAt));
  }

  async syncAgentFolders(slug: string): Promise<ProjectDetail> {
    await this.queued(() => syncAgentFolders(this.getLibrary(), slug));
    return this.project(slug);
  }

  async unlinkAgentFolder(slug: string, folder: string): Promise<ProjectDetail> {
    await this.queued(() => unlinkAgentFolder(this.getLibrary(), slug, folder));
    return this.project(slug);
  }

  async resolveAsk(slug: string, askId: string, answer: string): Promise<ProjectDetail> {
    await resolveAsk(this.getLibrary(), slug, askId, answer, this.getOwner());
    return this.project(slug);
  }

  /** The project's approved knowledge and workflows as one Markdown file, and a name for it. */
  knowledgePack(slug: string, includeSources = false, includeOwners = false) {
    return projectKnowledgeFile(this.getLibrary(), slug, includeSources, includeOwners);
  }

  /** Approved decisions as ADR files in a folder the project is linked to (never anywhere else). */
  async writeDecisionRecords(slug: string, folder: string): Promise<{ dir: string; written: string[]; kept: string[] }> {
    const library = this.getLibrary();
    if (!(await readAgentFolders(library, slug)).some((l) => l.path === folder)) throw new Error('That folder is not linked to this project. Add it under Agents first.');
    const r = await writeProjectAdrs(library, slug, folder);
    return { dir: join(folder, 'docs', 'adr'), ...r };
  }

  /**
   * Everything that writes into linked folders or their links file goes through this one queue: two at once would
   * each save the links file and lose the other's, and clear each other's half-placed skill folders.
   */
  private syncing: Promise<unknown> = Promise.resolve();
  private queued<T>(work: () => Promise<T>): Promise<T> {
    const run = this.syncing.then(work);
    this.syncing = run.catch(() => undefined);
    return run;
  }

  /**
   * After an approval, an answer, a deletion or a processed recording: linked folders get the new state. In the
   * background; a folder that fails carries the reason on its link.
   */
  syncLinked(root = this.getLibrary()): void {
    void this.queued(() => syncLinkedProjects(root)).then(count => {
      if (count && this.getLibrary() === root) this.onFoldersSynced?.();
    }).catch(() => undefined);
  }

  async createProject(title: string, description: string): Promise<ProjectSummary> {
    const p = await createProject(this.getLibrary(), title, description);
    return { slug: p.slug, title: p.title, description: p.description, updatedAt: p.updatedAt, recordings: 0, workflows: 0, facts: factCounts(p), openQuestions: 0 };
  }

  async updateProjectInfo(slug: string, patch: { title?: string; description?: string }): Promise<ProjectDetail> {
    await updateProject(this.getLibrary(), slug, (p) => ({
      ...p,
      title: patch.title?.trim() || p.title,
      description: patch.description !== undefined ? patch.description.trim() : p.description,
      updatedAt: new Date().toISOString(),
    }));
    return this.project(slug);
  }

  async removeProject(slug: string): Promise<void> {
    // What it saved into code folders goes with it: nothing would keep those copies up to date afterwards.
    await this.queued(() => unlinkAllAgentFolders(this.getLibrary(), slug));
    await deleteProject(this.getLibrary(), slug);
  }

  async reviewFact(slug: string, factId: string, review: FactReview): Promise<ProjectDetail> {
    await updateProject(this.getLibrary(), slug, (p: Project) => reviewFact(p, factId, review));
    return this.project(slug);
  }

  async approveReadyFacts(slug: string, expected: string): Promise<ProjectDetail> {
    await updateProject(this.getLibrary(), slug, (p: Project) => approveSnapshot(p, expected));
    return this.project(slug);
  }

  // -------------------------------------------------------------------------
  // Questions for the owner
  // -------------------------------------------------------------------------

  async answerQuestion(slug: string, questionId: string, answer: string, expectedVersion?: number): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    // Who answered is part of the evidence: the answer becomes knowledge agents rely on.
    const by = this.getOwner();
    const before = await readWorkflow(library, slug);
    const wf = await saveOwnerAnswer(library, before, questionId, answer, by, expectedVersion);
    await refreshPack(library, wf);
    // An answer adds knowledge and changes no step, so a brief that matched the workflow still does: it moves on with
    // the version instead of being marked out of date.
    const brief = await readAutomation(library, slug);
    if (brief && brief.workflowVersion === before.version) await writeAutomation(library, wf, { ...brief, workflowVersion: wf.version }, await readQuestions(library, slug));
    else await refreshAutomationMd(library, wf, await readQuestions(library, slug));
    await refreshInstalled(library, slug);
    await writeLibraryIndex(library);
    return this.workflow(slug);
  }

  async settleAssumption(slug: string, input: SettleAssumption): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    const assumption = input.assumption.trim();
    if (!assumption) throw new Error('There is no assumption to settle. Reload the workflow and try again.');
    const { question } = await askQuestion(library, slug, {
      question: `Is this right? ${assumption}`,
      nodeId: input.nodeId,
      why: input.because,
      source: 'dry-run',
      by: 'Dry run',
      assumption,
      confidence: input.confidence,
    });
    const answer = input.answer.trim() || assumption;
    // The same assumption was settled before and a later dry run made it again. Confirming it once more with the
    // same words only renews the answer's date (which is what tells the newer dry run it is settled); anything else
    // is a new answer, and new knowledge.
    if (question.status === 'answered' && (question.answer ?? '').trim().toLowerCase() === answer.toLowerCase()) {
      await recordAnswer(library, slug, question.id, answer, this.getOwner());
      return this.workflow(slug);
    }
    return this.answerQuestion(slug, question.id, answer);
  }

  async dismissQuestion(slug: string, questionId: string): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    await dismissQuestion(library, slug, questionId);
    await refreshAutomationMd(library, await readWorkflow(library, slug), await readQuestions(library, slug));
    return this.workflow(slug);
  }

  async save(input: WorkflowT, expectedVersion?: number): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    let wf = Workflow.parse({ ...input, updatedAt: new Date().toISOString() });
    // Every write bumps the version. An edit based on an older one would silently undo what happened since (a new
    // recording merged into this workflow, an answer, an approval).
    if (!isSafeSegment(wf.slug)) throw new Error('The workflow name is invalid. Reopen it from the Library.');
    const current = await readWorkflow(library, wf.slug);
    // The editor cannot approve through a save or recreate a workflow deleted while its window was open.
    wf.status = current.status;
    wf.approvedAt = current.approvedAt;
    wf = reviewAfterEdit(current, wf);
    if ((expectedVersion !== undefined && current.version !== expectedVersion) || current.version >= wf.version) throw new Error(`${WORKFLOW_CHANGED} (a new recording may have been merged into it), so your last change wasn't saved.`);
    const errors = validateGraph(wf).filter((i) => i.severity === 'error');
    if (errors.length) throw new Error(`The workflow can’t be saved yet: ${errors.map((i) => i.message).join(' ')} Fix the highlighted steps and try again.`);
    await writeWorkflowJson(library, wf);
    await refreshPack(library, wf);
    await refreshReviewedAutomation(library, current, wf, await readQuestions(library, wf.slug));
    await refreshInstalled(library, wf.slug);
    await writeLibraryIndex(library);
    return this.workflow(wf.slug);
  }

  async approve(slug: string, autoInstall: InstallTarget[], expectedVersion: number): Promise<WorkflowDetail> {
    const library = this.getLibrary();
    if (!isSafeSegment(slug)) throw new Error('The workflow name is invalid. Reopen it from the Library.');
    const current = await readWorkflow(library, slug);
    const wf = approveReviewedWorkflow(current, expectedVersion);
    await writeWorkflowJson(library, wf);
    await refreshPack(library, wf);
    await refreshReviewedAutomation(library, current, wf, await readQuestions(library, slug));
    if (autoInstall.length) await autoInstallApproved(library, slug, autoInstall);
    await refreshInstalled(library, slug);
    await writeLibraryIndex(library);
    return this.workflow(slug);
  }

  async install(slug: string, targets: InstallTarget[]): Promise<InstallTarget[]> {
    await installWorkflow(this.getLibrary(), slug, targets);
    return installedTargets(slug);
  }

  async uninstall(slug: string, targets: InstallTarget[]): Promise<InstallTarget[]> {
    await uninstallWorkflow(slug, targets);
    return installedTargets(slug);
  }

  async removeRecording(id: string, root = this.getLibrary()): Promise<void> {
    if (this.processes.isRunning(id)) throw new Error('This recording is being processed. Cancel processing first, then delete it.');
    await deleteRecording(root, id);
  }

  async removeWorkflow(slug: string): Promise<void> {
    const targets = await installedTargets(slug);
    if (targets.length) await uninstallWorkflow(slug, targets);
    await deleteWorkflow(this.getLibrary(), slug);
    await writeLibraryIndex(this.getLibrary());
  }

  workflowsRoot(): string {
    return lib.workflows(this.getLibrary());
  }
}

async function listFiles(dir: string, base = dir): Promise<WorkflowFile[]> {
  const out: WorkflowFile[] = [];
  if (!existsSync(dir)) return out;
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) out.push(...(await listFiles(p, base)));
    else out.push({ path: relative(base, p).split(sep).join('/'), size: statSync(p).size });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
