// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// An in-memory VLApi for `npm run preview`: every method works, with a processed recording, one that processes live
// on a timer, a failed one with a fix, a recording timer, permissions, engines and a speech-model download, a project
// whose facts are reviewed with the same pure functions the app uses (core/knowledge.ts), automation briefs and
// questions for the owner. Errors follow main's convention: "<what went wrong> — <how to fix it>".
import { assertConfirmedPage } from '../core/link.ts';
import { contentKey as norm } from '../core/util/content-key.ts';
import { summarizeSpeakers, transcriptPage } from '../core/transcript-speakers.ts';
import { API_ORIGIN, apiOrigin, connectionKey, isKeyProvider, providerConnections } from '../shared/engine-config.ts';
import { editRecordingDetails, type RecordingDetails } from '../core/recording-details.ts';
import { knowledgePackFileName, compileKnowledgePack } from '../core/export/knowledge-pack.ts';
import { buildSearchIndex } from '../core/search.ts';
import { listInbox } from '../core/inbox.ts';
import { approveReviewedWorkflow, reviewAfterEdit, compareReview, reviewBaseline, reviewSpeakers, sameRehearsalInputs } from '../core/workflow-review.ts';
import { workflowOverview } from '../shared/workflow-preview.ts';
import { structure, type StepItem } from '../core/graph.ts';
import { dedicatedKeyEnv } from '../core/util/env.ts';
import { engineDestination, statusCheckSkipped, summariseSent, type SentRecord } from '../core/llm/destination.ts';
import type { AskEntry } from '../core/asks.ts';
import { renderSkillPreview } from '../core/export/skill.ts';
import { addLearning, guideSteps, Intake, RunReport, stepNotes } from '../core/project-learning.ts';
import { activeFacts, addOwnerFact, applyReconcile, approveSnapshot, factCounts, recordingFacts, itemsFromNotes, reviewFact as reviewProjectFact } from '../core/knowledge.ts';
import { understand, understandProject, workflowReadiness } from '../core/understanding.ts';
import { touch } from '../core/review.ts';
import { PROJECT_SCHEMA, STAGES, type StageName } from '../core/constants.ts';
import type { AgentFolderLink } from '../core/agent-folders.ts';
import type { Automation, InstallTarget, MeetingNotes, OwnerQuestion, Project, ProviderId, RunSummary, Session, Settings, Workflow } from '../core/schemas.ts';
import type {
  CaptureSource,
  EngineStatus,
  LibrarySnapshot,
  LinkPage,
  PermissionState,
  ProcessingState,
  ProjectDetail,
  ProjectQuestion,
  ProjectSummary,
  RecordingDetail,
  RecordingState,
  RecordingSummary,
  SpeechModelInfo,
  StageProgress,
  UnansweredQuestion,
  VLApi,
  VLEvents,
  WorkflowDetail,
  WorkflowSummary,
} from '../shared/api.ts';
import { WORKFLOW_CHANGED } from '../shared/api.ts';
import {
  CREATED,
  DEPLOY_ID,
  HANDOVER_ID,
  LIBRARY,
  ONBOARD,
  ONBOARD_TRANSCRIPT,
  PROJECT_SLUG, exampleReport,
  TRIAGE_ID,
  TRIAGE_TRANSCRIPT,
  mockTranscript,
  answerKnowledge,
  buildReliabilityProject,
  captureThumbs,
  deployAutomation,
  deployQuestions,
  deployWorkflow,
  draftAutomation,
  handoverNotes,
  onboardNotes,
  createPreviewPrompter,
  packFiles,
  recordingThumbs,
  releaseNotes,
  rewriteAutomation,
  session,
  teammateWorkflow,
  triageAutomation,
  triageFrames,
  triageNotes,
  triageQuestions,
  triageWorkflow,
  triageApprovedVersion,
  type MockTranscriptLine,
  MOCK_COMMAND_PATH,
} from './mock-data.ts';
import { workflowSourcesInProject } from '../shared/project-scope.ts';
import { knowledgeSkillName } from '../shared/slug.ts';
import { previewGlass, previewStarter, speechPreview } from './mock-data.ts';
import { checkInput, proposeAnswer, openQuestions, projectEvidence } from '../core/question-review.ts';
import { previewCheckRoute } from './mock-data.ts';
import { mockMeetings } from './mock-meetings.ts';
import { plainTitle } from './format.ts';

interface MockRecording {
  session: Session;
  thumbnail: string | null;
  processing: ProcessingState | null;
  transcript: MockTranscriptLine[];
  clicks: number;
  markers: number;
  /** What a successful run produces. */
  produces: () => Workflow[];
  /** Stage at which the next run fails (once). */
  failAt: StageName | null;
  notes: MeetingNotes | null;
  /** The notes a successful run writes. */
  makeNotes: () => MeetingNotes | null;
  /** False: the automate stage is skipped, so its workflows show the Automation tab's empty state. */
  briefs: boolean;
  /** What sent.jsonl would hold: one record per request actually sent to an engine. */
  sent: SentRecord[];
}

interface MockWorkflow {
  wf: Workflow;
  installedTo: InstallTarget[];
  frames: Record<string, string>;
}

/** Per stage: work units, a progress message and whether it calls a model. */
const PLAN: Record<StageName, { total: number; llm: boolean; msg: (done: number, total: number) => string | null }> = {
  prepare: { total: 1, llm: false, msg: () => 'Making the video seekable' },
  transcribe: { total: 24, llm: false, msg: (d, t) => `${d} of ${t} minutes of audio` },
  keyframes: { total: 1, llm: false, msg: () => 'Scanning for screen changes' },
  frames: { total: 142, llm: false, msg: (d, t) => `${d} of ${t} frames` },
  perceive: { total: 13, llm: true, msg: (d, t) => `Batch ${Math.min(d + 1, t)} of ${t}` },
  evidence: { total: 1, llm: false, msg: () => null },
  segment: { total: 2, llm: true, msg: (d, t) => `Window ${Math.min(d + 1, t)} of ${t}` },
  notes: { total: 1, llm: true, msg: () => 'Writing decisions, action items and facts' },
  extract: { total: 2, llm: true, msg: (d, t) => `Task ${Math.min(d + 1, t)} of ${t}` },
  verify: { total: 2, llm: true, msg: (d, t) => `Task ${Math.min(d + 1, t)} of ${t}` },
  assemble: { total: 1, llm: false, msg: () => null },
  export: { total: 2, llm: false, msg: (d, t) => `${d} of ${t} packs` },
  automate: { total: 2, llm: true, msg: (d, t) => `Brief and dry run ${Math.min(d + 1, t)} of ${t}` },
  knowledge: { total: 1, llm: true, msg: () => 'Comparing with the project’s facts' },
};

const clone = <T>(x: T): T => structuredClone(x);
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));


function detectPlatform(): VLApi['platform'] {
  const forced = new URLSearchParams(globalThis.location?.search ?? '').get('platform');
  if (forced === 'darwin' || forced === 'win32' || forced === 'linux') return forced;
  const ua = globalThis.navigator?.userAgent ?? '';
  return /Mac/i.test(ua) ? 'darwin' : /Windows/i.test(ua) ? 'win32' : 'linux';
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'workflow'
  );
}

function stagesDone(seconds: number[]): StageProgress[] {
  return STAGES.map((stage, i) => ({ stage, status: 'done', done: PLAN[stage].total, total: PLAN[stage].total, message: null, seconds: seconds[i] ?? 1 }));
}

/** "4a.2 · Set Memory limit (MB)" for a question's step, numbered the way the Steps tab numbers it. */
function stepRef(wf: Workflow, nodeId: string | null): { nodeId: string; number: string; title: string } | null {
  if (!nodeId) return null;
  const node = wf.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const numbers = new Map<string, string>();
  const walk = (items: StepItem[]) => {
    for (const it of items) {
      if (it.kind === 'goto') continue;
      numbers.set(it.node.id, it.number);
      if (it.kind === 'decision') for (const b of it.branches) walk(b.items);
    }
  };
  walk(structure(wf));
  const number = numbers.get(nodeId);
  if (!number) return null;
  return { nodeId, number, title: plainTitle(node.type === 'decision' ? node.question || node.title : node.title) };
}

/** One sent.jsonl record for a request to the engine `cfg`, worded by core/llm/destination.ts. */
function sentRecord(cfg: Settings['engines']['perception'], purpose: string, at: string, images: number, characters: number): SentRecord {
  const d = engineDestination(cfg, MOCK_CLAUDE_ROUTING);
  return { at, purpose, engine: d.engine, model: cfg.model, where: d.where, local: d.local, images, characters, inputTokens: Math.round(characters / 3.6) + images * 1_600, outputTokens: 2_000 };
}

/** A finished run's sent.jsonl: `count` requests per part, its images and characters spread over them. */
function sentLog(cfg: Settings['engines']['perception'], startedAt: string, parts: { purpose: string; count: number; images: number; characters: number }[]): SentRecord[] {
  const out: SentRecord[] = [];
  let t = Date.parse(startedAt);
  for (const p of parts) {
    for (let i = 0; i < p.count; i++) {
      t += 20_000;
      const images = Math.floor(p.images / p.count) + (i < p.images % p.count ? 1 : 0);
      const characters = Math.floor(p.characters / p.count) + (i < p.characters % p.count ? 1 : 0);
      out.push(sentRecord(cfg, p.purpose, new Date(t).toISOString(), images, characters));
    }
  }
  return out;
}

const MOCK_CLAUDE_ROUTING = { CLAUDE_CODE_USE_BEDROCK: '1' };
const CLAUDE_CODE = { provider: 'claude-code', model: 'sonnet', baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null } as const satisfies Settings['engines']['perception'];
const CODEX = { provider: 'codex', model: 'gpt-5-codex', baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null } as const satisfies Settings['engines']['perception'];

function stagesPending(): StageProgress[] {
  return STAGES.map((stage) => ({ stage, status: 'pending', done: 0, total: PLAN[stage].total, message: null, seconds: null }));
}

/** options.empty starts with an empty library (the first-run state). */
export function createMockApi(options: { empty?: boolean } = {}): VLApi {
  const platform = detectPlatform();
  const listeners = new Map<keyof VLEvents, Set<(p: never) => void>>();
  const emit = <K extends keyof VLEvents>(event: K, payload: VLEvents[K]) => {
    for (const l of listeners.get(event) ?? []) (l as (p: VLEvents[K]) => void)(clone(payload));
  };
  const reader = createPreviewPrompter(mode => emit('prompter-placement', mode));
  const changed = (reason: string) => {
    if (['workflow-saved', 'workflow-approved', 'workflow-deleted', 'recording-details', 'recording-deleted',
      'project-updated', 'fact-reviewed', 'facts-approved', 'fact-added', 'processing-finished', 'question-answered'].includes(reason)) {
      for (const slug of agentFolders.keys()) if (projects.has(slug)) syncFolders(slug);
    }
    emit('library-changed', { reason });
  };
  const thumbs = recordingThumbs();
  const caps = captureThumbs();

  // -------------------------------------------------------------------------
  // Store
  // -------------------------------------------------------------------------

  const workflows = new Map<string, MockWorkflow>();
  workflows.set('triage-a-failed-build', { wf: triageWorkflow(), installedTo: [], frames: triageFrames() });
  workflows.set('restart-a-stuck-deploy', { wf: deployWorkflow(), installedTo: ['claude'], frames: {} });

  const automations = new Map<string, Automation>([
    ['triage-a-failed-build', triageAutomation()],
    ['restart-a-stuck-deploy', deployAutomation()],
  ]);
  const questions = new Map<string, OwnerQuestion[]>([
    ['triage-a-failed-build', triageQuestions()],
    ['restart-a-stuck-deploy', deployQuestions()],
  ]);
  // The answered question is already Q&A knowledge on the triage workflow (written with the brief, so it stays current).
  {
    const m = workflows.get('triage-a-failed-build');
    for (const q of questions.get('triage-a-failed-build') ?? []) if (m && q.status === 'answered' && q.answer) m.wf.knowledge.push(answerKnowledge(m.wf, q, q.answer, q.answeredBy));
  }

  let reports = [exampleReport];
  const projects = new Map<string, Project>([[PROJECT_SLUG, buildReliabilityProject()]]);
  // Code folders a project is saved into. The preview starts with one, synced a few minutes ago.
  const agentFolders = new Map<string, AgentFolderLink[]>([
    [
      PROJECT_SLUG,
      [
        {
          path: '/Users/maya/code/payments-service',
          options: { claude: true, agents: true, memory: false, screenshots: false },
          written: ['.claude/skills/restart-a-stuck-deploy', '.agents/skills/restart-a-stuck-deploy', '.claude/skills/build-reliability-knowledge', '.agents/skills/build-reliability-knowledge'],
          syncedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
          counts: { workflows: 1, knowledge: 1, memory: 0 },
          skipped: [{ what: 'triage-a-failed-build', reason: 'not approved yet' }],
          error: null,
        },
      ],
    ],
  ]);
  // Questions asked of a project. The preview answers from the facts whose words match, the way the engine would cite them.
  const asks = new Map<string, AskEntry[]>([
    [
      PROJECT_SLUG,
      [
        {
          id: 'a-seed-1',
          at: new Date(Date.now() - 26 * 60_000).toISOString(),
          by: 'Maya Chen',
          question: 'Who decides whether a flaky test gets quarantined?',
          answer: 'The project doesn’t say who decides. It does say a timed-out job isn’t re-run blindly: you open the Tests tab and check whether the test is flaky first.',
          confidence: 0.4,
          citations: [],
          assumptions: [{ text: 'Whoever triages the failed build makes the call.', confidence: 0.4 }],
          missing: 'Who approves quarantining a flaky test?',
          engine: 'claude-code:opus',
          resolvedFact: null,
        },
      ],
    ],
  ]);
  const mockAnswer = (slug: string, question: string): AskEntry => {
    const p = needProject(slug);
    const words = new Set(question.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
    const scored = p.facts
      .filter((f) => f.status !== 'rejected')
      .map((f) => ({ f, n: (`${f.question ?? ''} ${f.text}`.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => words.has(w)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      .slice(0, 3);
    const citations = scored.map(({ f }, i) => {
      const src = f.sources[0];
      return {
        id: `F${i + 1}`,
        kind: 'fact' as const,
        ref: { factId: f.id },
        title: f.question ?? f.text.slice(0, 60),
        text: f.text,
        evidence: src ? `${src.speaker ? `${src.speaker}, ` : ''}“${src.recordingTitle}” (${src.recordedAt.slice(0, 10)})${src.quote ? ` – “${src.quote}”` : ''}` : null,
        status: f.status === 'approved' ? ('approved' as const) : ('draft' as const),
      };
    });
    const drafts = citations.filter((c) => c.status === 'draft').length;
    return {
      id: `a-${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      by: settings.ownerName,
      question,
      answer: citations.length ? `${citations.map((c) => `${c.text} [${c.id}]`).join(' ')}${drafts ? ' Part of this comes from a draft nobody has reviewed yet.' : ''}` : 'The project’s knowledge and workflows don’t cover this.',
      confidence: citations.length ? (drafts ? 0.6 : 0.85) : 0.1,
      citations,
      assumptions: citations.length ? [] : [{ text: 'Nothing on file is close enough to go on.', confidence: 0.2 }],
      missing: citations.length ? null : question,
      engine: 'claude-code:opus',
      resolvedFact: null,
    };
  };
  const syncFolders = (slug: string, only?: string) => {
    const wfs = projectWorkflows(slug);
    const ids = new Set(projectRecordings(slug).map(r => r.session.id));
    const approved = wfs.filter(m => m.wf.status === 'approved' && workflowSourcesInProject(m.wf, ids));
    const hasKnowledge = needProject(slug).facts.some((f) => f.status === 'approved');
    agentFolders.set(
      slug,
      (agentFolders.get(slug) ?? []).map((l) => {
        if (only && l.path !== only) return l;
        const roots = [l.options.claude ? '.claude/skills' : null, l.options.agents ? '.agents/skills' : null].filter((r): r is string => r !== null);
        const memory = l.options.memory && roots.length > 0 && (approved.length > 0 || hasKnowledge);
        return {
          ...l,
          written: [...roots.flatMap((r) => [...approved.map((m) => `${r}/${m.wf.slug}`), ...(hasKnowledge ? [`${r}/${knowledgeSkillName(slug)}`] : [])]), ...(memory ? ['AGENTS.md', 'CLAUDE.md'] : [])],
          syncedAt: new Date().toISOString(),
          counts: { workflows: roots.length ? approved.length : 0, knowledge: roots.length && hasKnowledge ? 1 : 0, memory: memory ? 2 : 0 },
          skipped: wfs.filter(m => !approved.includes(m)).map(m => ({ what: m.wf.slug, reason: m.wf.status === 'draft' ? 'not approved yet' : 'every source recording must belong to this project' })),
          error: null,
        };
      }),
    );
  };

  const runSummary = (calls: number, inTok: number, outTok: number, seconds: number, startedAt: string): RunSummary => ({
    startedAt,
    resume: null,
    finishedAt: new Date(Date.parse(startedAt) + seconds * 1000).toISOString(),
    calls,
    inputTokens: inTok,
    outputTokens: outTok,
    cachedCalls: 0,
    seconds,
    error: null,
    fix: null,
  });

  const recordings = new Map<string, MockRecording>();
  {
    const created = CREATED.triage;
    const lastRun = runSummary(23, 912_400, 38_200, 401, created);
    recordings.set(TRIAGE_ID, {
      session: session(TRIAGE_ID, {
        title: 'Triage a failed build',
        transcript: 'triage.vtt',
        notes: 'Maya shows Alex how she handles a failed BuildBoard run from the #builds alert.',
        createdAt: created,
        source: 'live',
        status: 'processed',
        project: PROJECT_SLUG,
        media: { file: 'recording.webm', durationSec: 142, width: 1280, height: 800, fps: 10, mediaStartedAt: Date.parse(created), hasAudio: true },
        participants: [
          { id: 'me', name: 'Maya Chen', channel: 'left', role: 'me' },
          { id: 'them', name: 'Alex Rivera', channel: 'right', role: 'them' },
        ],
        workflows: ['triage-a-failed-build'],
        lastRun,
      }),
      thumbnail: thumbs[TRIAGE_ID] ?? null,
      processing: {
        recordingId: TRIAGE_ID,
        running: false,
        stages: stagesDone([1.2, 4.8, 3.1, 6.4, 212.5, 0.2, 38.0, 22.6, 71.9, 52.3, 0.4, 1.1, 64.0, 9.8]),
        warnings: [],
        error: null,
        usage: { calls: 23, cachedCalls: 0, inputTokens: 912_400, outputTokens: 38_200 },
        summary: lastRun,
        workflows: ['triage-a-failed-build'],
      },
      transcript: TRIAGE_TRANSCRIPT,
      clicks: 11,
      markers: 1,
      produces: () => [],
      failAt: null,
      notes: triageNotes(),
      makeNotes: triageNotes,
      briefs: true,
      sent: sentLog({ ...CLAUDE_CODE }, created, [
        { purpose: 'frame_batch', count: 13, images: 96, characters: 61_200 },
        { purpose: 'segments', count: 2, images: 0, characters: 38_400 },
        { purpose: 'meeting_notes', count: 1, images: 0, characters: 14_800 },
        { purpose: 'workflow_steps', count: 2, images: 6, characters: 31_000 },
        { purpose: 'verification', count: 2, images: 6, characters: 22_500 },
        { purpose: 'automation_brief', count: 2, images: 0, characters: 16_300 },
        { purpose: 'knowledge_reconcile', count: 1, images: 0, characters: 7_600 },
      ]),
    });
  }
  {
    const created = CREATED.deploy;
    const lastRun = runSummary(8, 288_000, 12_400, 133, created);
    recordings.set(DEPLOY_ID, {
      session: session(DEPLOY_ID, {
        title: 'Restart a stuck deploy',
        createdAt: created,
        source: 'live',
        status: 'processed',
        project: PROJECT_SLUG,
        media: { file: 'recording.webm', durationSec: 108, width: 1280, height: 800, fps: 10, mediaStartedAt: Date.parse(created), hasAudio: true },
        capture: { microphone: true, systemAudio: false, clicks: true, controls: true, fieldText: false },
        workflows: ['restart-a-stuck-deploy'],
        lastRun,
      }),
      thumbnail: thumbs[DEPLOY_ID] ?? null,
      processing: null,
      transcript: [],
      clicks: 6,
      markers: 0,
      produces: () => [],
      failAt: null,
      // Processed before notes existed: the Recording view says so.
      notes: null,
      makeNotes: () => null,
      briefs: true,
      // Processed with Codex before the engine was switched: Privacy shows each destination as it was used.
      sent: sentLog({ ...CODEX }, created, [
        { purpose: 'frame_batch', count: 3, images: 24, characters: 9_600 },
        { purpose: 'segments', count: 1, images: 0, characters: 6_800 },
        { purpose: 'workflow_steps', count: 1, images: 0, characters: 9_100 },
        { purpose: 'verification', count: 1, images: 0, characters: 7_400 },
        { purpose: 'automation_brief', count: 2, images: 0, characters: 8_100 },
      ]),
    });
  }
  {
    const created = CREATED.handover;
    const lastRun = runSummary(14, 402_000, 21_700, 288, created);
    recordings.set(HANDOVER_ID, {
      session: session(HANDOVER_ID, {
        title: 'On-call handover (Zoom)',
        notes: 'Priya hands BuildBoard on-call over to Maya and Alex.',
        createdAt: created,
        source: 'import',
        status: 'processed',
        project: PROJECT_SLUG,
        media: { file: 'recording.mp4', durationSec: 1862, width: 1920, height: 1080, fps: 25, mediaStartedAt: null, hasAudio: true },
        transcript: 'transcript.vtt',
        participants: [
          { id: 'p1', name: 'Priya Natarajan', channel: null, role: 'unknown' },
          { id: 'p2', name: 'Maya Chen', channel: null, role: 'unknown' },
          { id: 'p3', name: 'Alex Rivera', channel: null, role: 'unknown' },
        ],
        warnings: ['No task was demonstrated: this recording looks like a discussion only.'],
        lastRun,
      }),
      thumbnail: thumbs[ONBOARD] ?? null,
      // A discussion only: notes and knowledge ran, the workflow stages had nothing to do.
      processing: {
        recordingId: HANDOVER_ID,
        running: false,
        stages: stagesDone([2.4, 61.0, 9.2, 0, 0, 0.3, 41.2, 48.5, 0, 0, 0, 0, 0, 12.7]).map((st) =>
          ['frames', 'perceive', 'extract', 'verify', 'assemble', 'export', 'automate'].includes(st.stage)
            ? { ...st, status: 'skipped' as const, done: 0, seconds: null, message: 'No task was demonstrated' }
            : st,
        ),
        warnings: [{ message: 'No task was demonstrated: this recording looks like a discussion only.', fix: null }],
        error: null,
        usage: { calls: 14, cachedCalls: 0, inputTokens: 402_000, outputTokens: 21_700 },
        summary: lastRun,
        workflows: [],
      },
      transcript: [
        { start: 4, speaker: 'Priya Natarajan', text: 'Okay, on-call handover. Let’s start with the runners.' },
        { start: 388, speaker: 'Priya Natarajan', text: 'The suite fits in two gigs, easily.' },
        { start: 402, speaker: 'Priya Natarajan', text: 'If a job is OOMKilled we just bump it to 4096 and re-run.' },
        { start: 840, speaker: 'Priya Natarajan', text: 'Timeouts, just re-run it once.' },
        { start: 1310, speaker: 'Alex Rivera', text: 'Who owns the flaky-test dashboard now?' },
      ],
      clicks: 0,
      markers: 0,
      produces: () => [],
      failAt: null,
      notes: handoverNotes(),
      makeNotes: handoverNotes,
      briefs: true,
      // A discussion only: no screenshots were read, only the imported transcript.
      sent: sentLog({ ...CLAUDE_CODE }, created, [
        { purpose: 'segments', count: 6, images: 0, characters: 148_000 },
        { purpose: 'meeting_notes', count: 5, images: 0, characters: 121_500 },
        { purpose: 'knowledge_reconcile', count: 3, images: 0, characters: 18_200 },
      ]),
    });
  }
  {
    const created = new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString();
    recordings.set('rec-release', {
      session: session('rec-release', {
        title: 'Release checklist sync (Teams)',
        notes: 'Weekly release sync — Priya walks through the checklist.',
        createdAt: created,
        source: 'import',
        status: 'failed',
        media: { file: 'recording.mp4', durationSec: 2492, width: 1920, height: 1080, fps: 30, mediaStartedAt: null, hasAudio: true },
        transcript: 'transcript.vtt',
        warnings: ['The transcript has no speaker names, so questions can’t be attributed.'],
        lastRun: {
          ...runSummary(4, 151_000, 3_900, 96, created),
          error: 'Claude Code could not authenticate with the configured cloud provider.',
          fix: 'Check the selected Claude cloud credentials in Settings → Engines, then try again. Finished stages are kept.',
        },
      }),
      thumbnail: thumbs['rec-release'] ?? null,
      processing: {
        recordingId: 'rec-release',
        running: false,
        stages: STAGES.map((stage, i): StageProgress => {
          if (i < 4) return { stage, status: 'done', done: PLAN[stage].total, total: PLAN[stage].total, message: null, seconds: [2.0, 0.3, 21.4, 14.2][i] ?? 1 };
          if (stage === 'perceive') return { stage, status: 'failed', done: 4, total: 13, message: 'Claude Code could not authenticate with the configured cloud provider.', seconds: 58.1 };
          return { stage, status: 'pending', done: 0, total: PLAN[stage].total, message: null, seconds: null };
        }),
        warnings: [
          { message: 'The transcript has no speaker names, so questions can’t be attributed.', fix: 'Export the Teams transcript as .vtt with speaker names (Teams → Recording → Transcript → Download .vtt) and import again.' },
        ],
        error: {
          message: 'Claude Code could not authenticate with the configured cloud provider.',
          fix: 'Check the selected Claude cloud credentials in Settings → Engines, then try again. Finished stages are kept.',
        },
        usage: { calls: 4, cachedCalls: 0, inputTokens: 151_000, outputTokens: 3_900 },
        summary: null,
        workflows: [],
      },
      transcript: [
        { start: 4, speaker: null, text: 'Okay, let’s go through the release checklist for this week.' },
        { start: 31, speaker: null, text: 'First, the change freeze starts Thursday at noon.' },
      ],
      clicks: 0,
      markers: 0,
      produces: () => [],
      failAt: null,
      notes: null,
      makeNotes: () => releaseNotes(),
      briefs: true,
      // Four frame batches went out before the engine stopped answering.
      sent: sentLog({ ...CLAUDE_CODE }, created, [{ purpose: 'frame_batch', count: 4, images: 32, characters: 12_400 }]),
    });
  }
  {
    const created = new Date(Date.now() - 1000 * 60 * 3).toISOString();
    recordings.set(ONBOARD, {
      session: session(ONBOARD, {
        title: 'Onboarding walkthrough (Zoom)',
        notes: 'Priya shows Sam how new teammates get access to Teamspace.',
        createdAt: created,
        source: 'import',
        status: 'processing',
        media: { file: 'recording.mp4', durationSec: 1450, width: 1920, height: 1080, fps: 25, mediaStartedAt: null, hasAudio: true },
      }),
      thumbnail: thumbs[ONBOARD] ?? null,
      processing: null,
      transcript: ONBOARD_TRANSCRIPT,
      clicks: 0,
      markers: 0,
      produces: () => [teammateWorkflow()],
      failAt: null,
      notes: null,
      makeNotes: () => onboardNotes(ONBOARD),
      // Its workflow shows the Automation tab before a brief exists.
      briefs: false,
      // Processing has only just started: nothing has been sent yet.
      sent: [],
    });
  }

  // -------------------------------------------------------------------------
  // Processing simulation
  // -------------------------------------------------------------------------

  const timers = new Map<string, ReturnType<typeof setInterval>>();

  /** Adds a dry run's gaps as questions for the owner, unless the same question is already on file. */
  function askGaps(slug: string, a: Automation) {
    const list = questions.get(slug) ?? [];
    const gaps = a.dryRun?.gaps ?? a.brief.gaps;
    gaps.forEach((g, i) => {
      if (list.some((q) => q.status !== 'dismissed' && norm(q.question) === norm(g.question))) return;
      list.unshift({ id: `q-${Date.now().toString(36)}-${i}`, question: g.question, nodeId: g.nodeId, why: g.why, source: 'dry-run', by: null, assumption: g.assumption, confidence: g.confidence, askedAt: new Date().toISOString(), status: 'open', answer: null, answeredBy: null, answeredAt: null });
    });
    questions.set(slug, list);
  }

  /** The knowledge stage: pairs the notes with the project's facts (same kind and words = a repeat) and merges them. */
  function mergeNotes(slug: string, rec: MockRecording) {
    const p = projects.get(slug);
    const notes = rec.notes;
    if (!p || !notes) return;
    const key = `${rec.session.id}@${notes.createdAt}`;
    if (p.merged.some((m) => m.recordingId === rec.session.id && m.key === key)) return;
    const items = itemsFromNotes(notes, rec.session);
    const active = activeFacts(p);
    const pairs = items.map((it) => {
      const same = active.find((f) => f.kind === it.kind && norm(f.text) === norm(it.text));
      return { newId: it.id, existingId: same?.id ?? null, relation: same ? ('same' as const) : ('new' as const), note: null };
    });
    const out = applyReconcile(p, items, pairs, new Date());
    projects.set(slug, { ...out.project, merged: [...p.merged.filter((m) => m.recordingId !== rec.session.id), { recordingId: rec.session.id, key, at: new Date().toISOString() }] });
  }

  function finish(rec: MockRecording, state: ProcessingState, started: number) {
    const produced = rec.produces();
    for (const wf of produced) {
      let slug = wf.slug;
      for (let i = 2; workflows.has(slug); i++) slug = `${wf.slug}-${i}`;
      workflows.set(slug, { wf: { ...wf, slug }, installedTo: [], frames: {} });
      state.workflows.push(slug);
      if (rec.briefs) {
        const a = draftAutomation({ ...wf, slug });
        automations.set(slug, a);
        askGaps(slug, a);
      }
    }
    rec.notes = rec.makeNotes() ?? rec.notes;
    if (rec.notes) rec.notes = { ...rec.notes, workflows: [...new Set([...rec.notes.workflows, ...state.workflows])] };
    if (rec.session.project) mergeNotes(rec.session.project, rec);
    if (!produced.length && rec.session.id === 'rec-release') {
      state.warnings.push({
        message: 'No task was demonstrated: this recording looks like a discussion only.',
        fix: 'If a task was shown, describe it in the notes (“What is this about?”) and process again, or record it once with Record.',
      });
    }
    const previous = state.previous;
    const seconds = (previous?.seconds ?? 0) + (Date.now() - started) / 1000;
    state.summary = {
      resume: previous ? {
        attempts: (previous.resume?.attempts ?? 1) + 1,
        newCalls: state.usage.calls - state.usage.cachedCalls - (previous.calls - previous.cachedCalls),
        done: 0, total: 0, stage: null, blocked: null, frameLimit: settings.maxFrames,
      } : null,
      startedAt: previous?.startedAt ?? new Date(started).toISOString(),
      finishedAt: new Date().toISOString(),
      calls: state.usage.calls,
      cachedCalls: state.usage.cachedCalls,
      inputTokens: state.usage.inputTokens,
      outputTokens: state.usage.outputTokens,
      seconds,
      error: null,
      fix: null,
    };
    state.running = false;
    rec.session.status = 'processed';
    rec.session.workflows = [...new Set([...rec.session.workflows, ...state.workflows])];
    rec.session.lastRun = state.summary;
    rec.session.warnings = state.warnings.map((w) => w.message);
  }

  function run(id: string) {
    const rec = recordings.get(id);
    if (!rec || timers.has(id)) return;
    const prev = rec.processing;
    const previous = rec.session.status === 'failed' || rec.session.status === 'cancelled' ? rec.session.lastRun : null;
    const stages: StageProgress[] = STAGES.map((stage) => {
      const old = prev?.stages.find((s) => s.stage === stage);
      if ((stage === 'knowledge' && !rec.session.project) || (stage === 'automate' && !rec.briefs))
        return { stage, status: 'skipped', done: 0, total: PLAN[stage].total, message: stage === 'knowledge' ? 'Not filed under a project' : null, seconds: null };
      return old && (old.status === 'done' || old.status === 'cached')
        ? { stage, status: 'cached', done: old.total, total: old.total, message: 'Reused from the last run', seconds: 0 }
        : { stage, status: 'pending', done: previous && old?.status === 'failed' ? old.done : 0, total: PLAN[stage].total, message: null, seconds: null };
    });
    const state: ProcessingState = {
      recordingId: id,
      running: true,
      stages,
      warnings: prev?.warnings.filter((w) => !/no task was demonstrated/i.test(w.message)) ?? [],
      error: null,
      previous,
      startedAt: Date.now(),
      usage: previous ? { calls: previous.calls, cachedCalls: previous.cachedCalls, inputTokens: previous.inputTokens, outputTokens: previous.outputTokens } : { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 },
      summary: null,
      workflows: [],
    };
    rec.processing = state;
    rec.session.status = 'processing';
    const started = Date.now();
    let stageStarted = Date.now();
    emit('process-progress', state);
    changed('processing-started');
    timers.set(
      id,
      setInterval(() => {
        const cur = state.stages.find((s) => s.status === 'running') ?? state.stages.find((s) => s.status === 'pending');
        if (!cur) {
          clearInterval(timers.get(id));
          timers.delete(id);
          finish(rec, state, started);
          emit('process-progress', state);
          changed('processing-finished');
          return;
        }
        if (cur.status === 'pending') {
          cur.status = 'running';
          cur.startedAt = stageStarted = Date.now();
          cur.message = PLAN[cur.stage].msg(cur.done, cur.total);
        } else {
          if (rec.failAt === cur.stage && cur.done >= Math.floor(cur.total / 3)) {
            rec.failAt = null;
            cur.status = 'failed';
            cur.seconds = (Date.now() - stageStarted) / 1000;
            cur.message = 'The engine stopped answering.';
            state.running = false;
            state.error = { message: 'The reasoning engine stopped answering.', fix: 'Check your connection and press Try again — finished stages are kept.' };
            rec.session.status = 'failed';
            clearInterval(timers.get(id));
            timers.delete(id);
            emit('process-progress', state);
            changed('processing-failed');
            return;
          }
          const step = Math.max(1, Math.ceil(cur.total / 7));
          cur.done = Math.min(cur.total, cur.done + step);
          cur.message = PLAN[cur.stage].msg(cur.done, cur.total);
          if (PLAN[cur.stage].llm) {
            state.usage.calls += 1;
            // Logged as main logs sent.jsonl: one record per request actually sent, to the engine set for the role.
            const role = cur.stage === 'perceive' ? 'perception' : 'reasoning';
            const cfg = settings.engines[role];
            rec.sent.push(sentRecord(cfg, cur.stage, new Date().toISOString(), cur.stage === 'perceive' ? 8 : 0, cur.stage === 'perceive' ? 3_100 : 9_400));
            state.usage.inputTokens += cur.stage === 'perceive' ? 61_000 + Math.round(Math.random() * 9000) : 24_000;
            state.usage.outputTokens += cur.stage === 'perceive' ? 2_400 : 3_100;
          }
          if (cur.done >= cur.total) {
            cur.status = 'done';
            cur.seconds = (Date.now() - stageStarted) / 1000;
            cur.message = null;
          }
        }
        emit('process-progress', state);
      }, 450),
    );
  }

  function cancel(id: string) {
    const rec = recordings.get(id);
    const t = timers.get(id);
    if (!rec || !t || !rec.processing) return;
    clearInterval(t);
    timers.delete(id);
    const state = rec.processing;
    for (const s of state.stages) if (s.status === 'running') {
      s.status = 'pending';
      s.message = 'Cancelled';
    }
    state.running = false;
    rec.session.status = 'cancelled';
    emit('process-progress', state);
    changed('processing-cancelled');
  }

  if (options.empty) {
    workflows.clear();
    recordings.clear();
  }

  // The imported Zoom meeting starts processing as soon as the preview opens.
  if (!options.empty) setTimeout(() => run(ONBOARD), 600);
  const onboard = recordings.get(ONBOARD);
  if (onboard) onboard.processing = { recordingId: ONBOARD, running: true, stages: stagesPending(), warnings: [], error: null, usage: { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 }, summary: null, workflows: [] };

  if (options.empty) {
    projects.clear();
    automations.clear();
    questions.clear();
  }

  // -------------------------------------------------------------------------
  // Summaries
  // -------------------------------------------------------------------------

  function summarizeWorkflow(m: MockWorkflow): WorkflowSummary {
    return {
      slug: m.wf.slug,
      title: m.wf.title,
      summary: m.wf.summary,
      status: m.wf.status,
      ...workflowOverview(m.wf),
      apps: m.wf.apps,
      updatedAt: m.wf.updatedAt,
      installedTo: m.installedTo,
      sources: m.wf.sources.length,
      openQuestions: (questions.get(m.wf.slug) ?? []).filter((q) => q.status === 'open').length,
      inProject: [...projects.keys()].some((slug) => projectWorkflows(slug).includes(m)),
    };
  }

  function summarizeRecording(r: MockRecording): RecordingSummary {
    return {
      id: r.session.id,
      title: r.session.title,
      createdAt: r.session.createdAt,
      source: r.session.source,
      link: r.session.link,
      project: r.session.project,
      status: r.session.status,
      durationSec: r.session.media.durationSec,
      workflows: r.session.workflows.filter((s) => workflows.has(s)),
      warnings: r.session.warnings,
      thumbnail: r.thumbnail,
    };
  }

  /** The project of the recordings a workflow came from. */
  function workflowProject(m: MockWorkflow): { slug: string; title: string } | null {
    for (const s of m.wf.sources) {
      const slug = recordings.get(s.recordingId)?.session.project;
      const p = slug ? projects.get(slug) : undefined;
      if (p) return { slug: p.slug, title: p.title };
    }
    return null;
  }

  function projectRecordings(slug: string): MockRecording[] {
    return [...recordings.values()].filter((r) => r.session.project === slug).sort((a, b) => b.session.createdAt.localeCompare(a.session.createdAt));
  }

  function projectWorkflows(slug: string): MockWorkflow[] {
    const ids = new Set(projectRecordings(slug).map((r) => r.session.id));
    return [...workflows.values()].filter((m) => m.wf.sources.some((s) => ids.has(s.recordingId)));
  }

  const sortQuestions = (list: OwnerQuestion[]) => [...list].sort((a, b) => b.askedAt.localeCompare(a.askedAt));

  function summarizeProject(p: Project): ProjectSummary {
    const wfs = projectWorkflows(p.slug);
    return {
      slug: p.slug,
      title: p.title,
      description: p.description,
      updatedAt: p.updatedAt,
      recordings: projectRecordings(p.slug).length,
      workflows: wfs.length,
      facts: factCounts(p),
      openQuestions: wfs.reduce((n, m) => n + (questions.get(m.wf.slug) ?? []).filter((q) => q.status === 'open').length, 0),
    };
  }

  function needProject(slug: string): Project {
    const p = projects.get(slug);
    if (!p) throw new Error(`The project “${slug}” is no longer in the library — it may have been deleted. Go back to the Library.`);
    return p;
  }

  function projectDetail(slug: string): ProjectDetail {
    const p = needProject(slug);
    const recs = projectRecordings(slug);
    const wfs = projectWorkflows(slug);
    const qs: ProjectQuestion[] = wfs
      .flatMap((m) => (questions.get(m.wf.slug) ?? []).map((q) => ({ slug: m.wf.slug, workflowTitle: m.wf.title, question: q, step: stepRef(m.wf, q.nodeId) })))
      .sort((a, b) => b.question.askedAt.localeCompare(a.question.askedAt));
    const unanswered: UnansweredQuestion[] = recs.flatMap((r) =>
      (r.notes?.qa ?? []).filter((q) => !q.answer).map((q) => ({ recordingId: r.session.id, recordingTitle: r.session.title, question: q.question, asker: q.asker, t: q.t })),
    );
    const current = (wf: Workflow) => {
      const a = automations.get(wf.slug) ?? null;
      return { a, ok: a !== null && a.workflowVersion === wf.version };
    };
    const readiness = wfs.map((m) => workflowReadiness(m.wf, current(m.wf).a, questions.get(m.wf.slug) ?? []));
    const parts = wfs.map((m) => understand(m.wf, current(m.wf).a, questions.get(m.wf.slug) ?? [], current(m.wf).ok));
    return clone({ project: p, guide: guideSteps(wfs.map(m => m.wf), new Set(recs.map(r => r.session.id))), reports: slug === PROJECT_SLUG ? reports : [], dir: `${LIBRARY}/projects/${slug}`, recordings: recs.map(summarizeRecording), workflows: wfs.map(summarizeWorkflow), questions: qs, unanswered, readiness, understanding: understandProject(parts, p.facts), agentFolders: agentFolders.get(slug) ?? [], asks: asks.get(slug) ?? [] });
  }

  function workflowDetail(slug: string): WorkflowDetail {
    const m = workflows.get(slug);
    if (!m) throw new Error(`The workflow “${slug}” is no longer in the library — it may have been deleted. Go back to the Library.`);
    const a = automations.get(slug) ?? null;
    const project = workflowProject(m);
    return {
      stepNotes: project ? stepNotes(m.wf, projects.get(project.slug)!, new Set(projectRecordings(project.slug).map(r => r.session.id))) : [],
      workflow: clone(m.wf),
      reviewChanges: m.wf.status === 'draft' && slug === 'triage-a-failed-build' ? compareReview(reviewBaseline(triageApprovedVersion()), m.wf) : null,
      evidenceSpeakers: reviewSpeakers(m.wf, new Map([...recordings].map(([id, r]) => [id, mockTranscript(r.transcript).segments]))),
      dir: `${LIBRARY}/workflows/${slug}`,
      frames: { ...m.frames },
      files: packFiles(m.wf),
      installedTo: [...m.installedTo],
      skillMarkdown: renderSkillPreview(m.wf, a),
      automation: clone(a),
      automationCurrent: !a || a.workflowVersion === m.wf.version,
      questions: clone(sortQuestions(questions.get(slug) ?? [])),
      project,
    };
  }

  function needWorkflow(slug: string): MockWorkflow {
    const m = workflows.get(slug);
    if (!m) throw new Error(`The workflow “${slug}” is no longer in the library — go back to the Library.`);
    return m;
  }

  function checkProject(slug: string | null) {
    if (slug && !projects.has(slug)) throw new Error('That project no longer exists — choose another one, or None.');
  }

  function changeDetails(id: string, fields: Partial<RecordingDetails>, expected?: RecordingDetails, linkOnly = false) {
    const recording = needRecording(id);
    if (fields.project !== undefined) checkProject(fields.project);
    const before = recording.session;
    if (linkOnly && (before.project || !fields.project)) throw new Error('This recording’s project changed. Reopen the review.');
    recording.session = editRecordingDetails(before, fields, expected, recording.processing?.running);
    if (before === recording.session) return;
    if (!linkOnly && recording.session.project && before.project !== recording.session.project && before.status === 'processed') mergeNotes(recording.session.project, recording);
    changed('recording-details');
  }

  function needRecording(id: string): MockRecording {
    const r = recordings.get(id);
    if (!r) throw new Error(`The recording “${id}” is no longer in the library — it may have been deleted. Go back to the Library.`);
    return r;
  }

  // -------------------------------------------------------------------------
  // Settings, engines, capture
  // -------------------------------------------------------------------------

  let settings: Settings = {
    schema: 'visuallearner/settings@1',
    library: LIBRARY,
    engines: {
      perception: { provider: 'claude-code', model: 'sonnet', baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null },
      reasoning: { provider: 'claude-code', model: 'opus', baseUrl: null, apiKeyEnv: null, handoffDir: null, binary: null },
    },
    localOnly: false,
    maxFrames: 160,
    autoInstall: ['claude'],
    capture: { microphone: true, systemAudio: false, clicks: true, controls: true, fieldText: false },
    speakerSeparation: null,
    speechServer: null,
    speechModel: 'parakeet-tdt-0.6b-v3-int8',
    recordingPill: true,
    ownerName: 'Maya Chen',
  };

  let codexSignedInAt: number | null = null;
  const keys = new Set<string>();

  function engineStatus(): EngineStatus[] {
    const codexOk = codexSignedInAt !== null && Date.now() >= codexSignedInAt;
    const rows: EngineStatus[] = [
      { provider: 'claude-code', label: 'Claude Code', ok: true, message: 'Configured for Amazon Bedrock. Test the connection to verify access.', fix: null, version: '2.4.1', models: ['opus', 'sonnet', 'haiku'], local: false, hasKey: null, canSignIn: false },
      {
        provider: 'codex',
        label: 'Codex',
        ok: codexOk,
        message: codexOk ? 'Signed in with ChatGPT.' : 'Codex CLI 0.98.0 found, but it isn’t signed in.',
        fix: codexOk ? null : 'Press Sign in, finish the login in Terminal, then press Refresh.',
        version: '0.98.0',
        models: ['gpt-5-codex'],
        local: false,
        hasKey: null,
        canSignIn: true,
      },
      {
        provider: 'anthropic',
        label: 'Anthropic API',
        ok: false, message: '', fix: null,
        version: null,
        models: ['claude-opus-5-5'],
        local: false,
        hasKey: false,
        canSignIn: false,
      },
      {
        provider: 'openai',
        label: 'OpenAI-compatible',
        ok: false, message: '',
        fix: null,
        version: null,
        models: ['qwen2.5vl:7b', 'llama3.2-vision:11b', 'gemma3:12b'],
        local: false,
        hasKey: false,
        canSignIn: false,
      },
      { provider: 'handoff', label: 'Hand-off folder', ok: true, message: 'Writes requests to a folder that an interactive agent answers.', fix: null, version: null, models: [], local: false, hasKey: null, canSignIn: false },
    ];
    return rows.flatMap(template => providerConnections(template.provider, settings.engines).map(cfg => {
      const origin = isKeyProvider(cfg.provider) ? apiOrigin(cfg.provider, cfg.baseUrl) : null;
      const row: EngineStatus = { ...template, connection: connectionKey(cfg), keyOrigin: origin, keyEnvOverride: isKeyProvider(cfg.provider) ? dedicatedKeyEnv(cfg.apiKeyEnv) : null };
      if (isKeyProvider(cfg.provider)) {
        row.hasKey = !!origin && keys.has(cfg.provider + '@' + origin);
        row.local = engineDestination(cfg).local;
        row.ok = !!origin && !row.keyEnvOverride && (row.local || row.hasKey);
        row.message = row.ok ? 'Configured endpoint ' + origin : 'Add an API key for this endpoint.';
      }
      const skipped = statusCheckSkipped(cfg.provider, cfg, settings, row.hasKey);
      return skipped ? { ...row, ...skipped, unchecked: true, ok: false, models: [], version: null, canSignIn: false } : row;
    }));
  }

  let permissions: PermissionState =
    platform === 'darwin'
      ? { isolatedAudio:true, permissionApp:'Lrny', screen: 'granted', microphone: 'granted', accessibility: 'denied', relaunchNeeded: false }
      : { screen: 'granted', microphone: 'granted', accessibility: 'granted', relaunchNeeded: false };

  const sources: CaptureSource[] = [
    { id: 'screen:1', name: 'Built-in Retina Display', kind: 'screen', displayId: '1', thumbnail: caps.screen1 },
    { id: 'screen:2', name: 'LG UltraFine', kind: 'screen', displayId: '2', thumbnail: caps.screen2 },
    { id: 'window:101', name: 'BuildBoard — payments-service', kind: 'window', displayId: null, thumbnail: caps.bb },
    { id: 'window:102', name: 'Teamspace — #builds', kind: 'window', displayId: null, thumbnail: caps.ts },
    { id: 'window:103', name: 'Terminal — zsh', kind: 'window', displayId: null, thumbnail: caps.term },
  ];

  let recState: RecordingState = { active: false, kind: null, id: null, startedAt: null, elapsedSec: 0, clicks: 0, markers: 0, warnings: [], media: null, surface: null, silent: null };
  let recTimer: ReturnType<typeof setInterval> | null = null;
  let recOptions: { title: string; notes: string; systemAudio: boolean; link: boolean; project: string | null } | null = null;
  const closedPage: LinkPage = { open: false, visible: false, url: null, title: null, loading: false, canGoBack: false, media: null, silent: true, problem: null };
  let linkPage: LinkPage = closedPage;
  const setLinkPage = (p: Partial<LinkPage>) => {
    linkPage = { ...linkPage, ...p };
    emit('link-page', linkPage);
    return { ...linkPage };
  };

  const speech: SpeechModelInfo[] = speechPreview();
  const downloads = new Map<string, ReturnType<typeof setInterval>>();

  function newRecording(title: string, source: Session['source'], init: Partial<Session> = {}, id = `rec-${Date.now().toString(36)}`): MockRecording {
    const t = title.trim() || (source === 'live' ? 'Untitled recording' : 'Imported video');
    const rec: MockRecording = {
      session: session(id, { title: t, createdAt: new Date().toISOString(), source, status: 'processing', ...init }),
      thumbnail: thumbs.live ?? null,
      processing: null,
      transcript: [],
      clicks: 0,
      markers: 0,
      produces: () => {
        const wf = teammateWorkflow();
        return [{ ...wf, slug: slugify(t), title: t, sources: wf.sources.map((s) => ({ ...s, recordingId: id, title: t })) }];
      },
      failAt: null,
      notes: null,
      makeNotes: () => onboardNotes(id),
      briefs: true,
      sent: [],
    };
    recordings.set(id, rec);
    return rec;
  }

  // -------------------------------------------------------------------------
  // The API
  // -------------------------------------------------------------------------

  const api: VLApi = {
    ...mockMeetings(!!options.empty, slug => agentFolders.get(slug) ?? [], id => {
      const r = needRecording(id);
      return {title:r.session.title,cues:mockTranscript(r.transcript).segments};
    }, () => changed('meeting-handoff')),
    platform,

    pathForFile(file) {

      return `/Users/maya/Downloads/${file.name}`;

    },


    async listLibrary(): Promise<LibrarySnapshot> {
      await delay(80);
      const recs = [...recordings.values()].sort((a, b) => b.session.createdAt.localeCompare(a.session.createdAt)).map(summarizeRecording);
      const wfs = [...workflows.values()].map(summarizeWorkflow).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const pjs = [...projects.values()].map(summarizeProject).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const inbox = listInbox([...workflows.values()].map(({ wf }) => ({
        workflow: wf, questions: questions.get(wf.slug) ?? [], automation: automations.get(wf.slug) ?? null,
      })), [...projects.values()]);
      const activeJobs = [...recordings.values()].flatMap(r => r.processing?.running ? [r.processing] : []);
      return clone({ library: settings.library ?? LIBRARY, recordings: recs, workflows: wfs, projects: pjs, inbox, activeJobs });
    },

    async getSearchIndex() {
      return buildSearchIndex({
        workflows: [...workflows.values()].map(({ wf }) => ({ workflow: wf, questions: questions.get(wf.slug) ?? [] })),
        projects: [...projects.values()].map(project => ({ project, asks: asks.get(project.slug) ?? [] })),
        recordings: [...recordings.values()],
      });
    },

    async getRecordingPassages(id, group, offset) {
      return transcriptPage(mockTranscript(needRecording(id).transcript), group, offset);
    },

    async getRecording(id) {
      await delay(60);
      const r = needRecording(id);
      const project = r.session.project ? projects.get(r.session.project) : null;
      const detail: RecordingDetail = {
        projectFacts: project ? recordingFacts(project, id) : null,
        session: r.session,
        dir: `${LIBRARY}/recordings/${id}`,
        videoUrl: null,
        processing: r.processing,
        speakers: summarizeSpeakers(mockTranscript(r.transcript)),
        clicks: r.clicks,
        markers: r.markers,
        notes: r.notes,
        sent: summariseSent(r.sent),
      };
      return clone(detail);
    },

    async deleteRecording(id) {
      await delay(120);
      cancel(id);
      recordings.delete(id);
      changed('recording-deleted');
    },

    async proposeProjectAnswer(project, slug, version, id) {
      const wf = needWorkflow(slug).wf;
      if (wf.version !== version || !wf.sources.length || !wf.sources.every(s => recordings.get(s.recordingId)?.session.project === project))
        throw new Error('Check the project and workflow version.');
      projects.set(project, proposeAnswer(needProject(project), wf, id));
      changed('fact-added');
    },
    async previewQuestion(request) {
      const d = workflowDetail(request.slug);
      const q = openQuestions(d.workflow, d.questions).find(item => item.key === request.key);
      if (!q || d.workflow.version !== request.version) throw new Error('Question changed.');
      const project = d.project && d.workflow.sources.every(s => recordings.get(s.recordingId)?.session.project === d.project?.slug) ? needProject(d.project.slug) : null;
      return { input: checkInput(d.workflow, q, projectEvidence(project).facts, request.excerpt), route: previewCheckRoute };
    },
    async cancelQuestionCheck() {},
    async recheckQuestion(request, token) {
      const preview = await this.previewQuestion(request);
      if (token !== preview.route.token) throw new Error('Preview the question again.');
      return { answer: null, source: null, missing: 'Preview only. Check the original recording or ask the project owner.' };
    },
    async exportQuestions(request) {
      const d = workflowDetail(request.slug);
      if (d.workflow.status !== 'approved' || d.workflow.version !== request.version) throw new Error('Reopen the approved workflow.');
      return 'Preview only · no files saved';
    },
    async getWorkflow(slug) {
      await delay(60);
      return workflowDetail(slug);
    },

    async saveWorkflow(workflow, expectedVersion) {
      await delay(180);
      const m = workflows.get(workflow.slug);
      if (!m) throw new Error(`The workflow “${workflow.slug}” is no longer in the library — go back to the Library; your last edit wasn’t saved.`);
      if ((expectedVersion !== undefined && m.wf.version !== expectedVersion) || m.wf.version >= workflow.version) throw new Error(`${WORKFLOW_CHANGED} (a new recording may have been merged into it), so your last change wasn't saved.`);
      workflow = reviewAfterEdit(m.wf, { ...workflow, status: m.wf.status, approvedAt: m.wf.approvedAt });
      const brief = automations.get(workflow.slug);
      if (brief?.workflowVersion === m.wf.version && sameRehearsalInputs(m.wf, workflow)) brief.workflowVersion = workflow.version;
      m.wf = clone(workflow);
      changed('workflow-saved');
      return workflowDetail(workflow.slug);
    },

    async approveWorkflow(slug, expectedVersion) {
      await delay(250);
      const m = workflows.get(slug);
      if (!m) throw new Error(`The workflow “${slug}” is no longer in the library — go back to the Library.`);
      const brief = automations.get(slug);
      const before = m.wf;
      m.wf = approveReviewedWorkflow(before, expectedVersion);
      if (brief?.workflowVersion === before.version) brief.workflowVersion = m.wf.version;
      for (const t of settings.autoInstall) if (!m.installedTo.includes(t)) m.installedTo.push(t);
      changed('workflow-approved');
      return workflowDetail(slug);
    },

    async deleteWorkflow(slug) {
      await delay(120);
      workflows.delete(slug);
      automations.delete(slug);
      questions.delete(slug);
      for (const r of recordings.values()) r.session.workflows = r.session.workflows.filter((s) => s !== slug);
      changed('workflow-deleted');
    },

    async installWorkflow(slug, targets) {
      await delay(300);
      const m = workflows.get(slug);
      if (!m) throw new Error(`The workflow “${slug}” is no longer in the library — go back to the Library.`);
      if (m.wf.status === 'draft') throw new Error('This workflow is still a draft — approve it before adding it to agents.');
      for (const t of targets) if (!m.installedTo.includes(t)) m.installedTo.push(t);
      changed('workflow-installed');
      return [...m.installedTo];
    },

    async uninstallWorkflow(slug, targets) {
      await delay(200);
      const m = workflows.get(slug);
      if (!m) return [];
      m.installedTo = m.installedTo.filter((t) => !targets.includes(t));
      changed('workflow-uninstalled');
      return [...m.installedTo];
    },

    teleprompterPlacement: reader.placement,
    openTeleprompter: reader.open,
    async setWindowGlass(enabled) { return previewGlass(enabled); },
    async previewDiagnostics(detail) { return (await import('./mock-data.ts')).mockDiagnostics(detail); },
    async saveDiagnostics() { return false; },
    async openUserGuide() {
      window.open('./Lrny-User-Guide.pdf', '_blank', 'noopener,noreferrer');
    },
    async revealPath(path) {
      await delay(30);
      console.info('[preview] reveal', path);
    },

    async copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        throw new Error('Clipboard access is unavailable in this browser.');
      }
    },

    async getCaptureSources() {
      await delay(250);
      return clone(sources);
    },

    async getPermissions() {
      await delay(60);
      return { ...permissions };
    },

    async fixPermission(kind) {
      await delay(500);
      permissions = { ...permissions, [kind]: 'granted', relaunchNeeded: permissions.relaunchNeeded || kind === 'screen' };
      return { ...permissions };
    },

    async startRecording(options) {
      await delay(300);
      if (recState.active) throw new Error('A recording is already running — stop it first.');
      if (!sources.some((s) => s.id === options.sourceId)) throw new Error('That screen or window is no longer available — pick another source.');
      if (options.systemAudio && !options.meetingConsent) throw new Error('Recording a meeting needs everyone’s consent — tick the consent box first.');
      checkProject(options.project);
      const id = `rec-${Date.now().toString(36)}`;
      recOptions = { title: options.title, notes: options.notes, systemAudio: options.systemAudio, link: false, project: options.project };
      const warnings = options.clicks && permissions.accessibility !== 'granted' ? ['Clicks aren’t being tracked because Accessibility isn’t allowed — allow it in System Settings → Privacy & Security → Accessibility, then start a new recording.'] : [];
      recState = { active: true, kind: 'screen', id, idleGuard: options.stopWhenIdle && options.systemAudio ? 'armed' : null, startedAt: Date.now(), elapsedSec: 0, clicks: 0, markers: 0, warnings, media: null, surface: options.sourceId.startsWith('window') ? 'window' : 'screen', silent: options.silentApp ? true : null };
      emit('recording-state', recState);
      recTimer = setInterval(() => {
        recState = { ...recState, elapsedSec: Math.round((Date.now() - (recState.startedAt ?? Date.now())) / 1000), clicks: recState.clicks + (Math.random() < 0.45 && !warnings.length ? 1 : 0) };
        emit('recording-state', recState);
      }, 1000);
      return { id };
    },

    async stopRecording() {
      await delay(250);
      if (!recState.active) return null;
      if (recTimer) clearInterval(recTimer);
      recTimer = null;
      const elapsedSec = Math.max(1, Math.round((Date.now() - (recState.startedAt ?? Date.now())) / 1000));
      const rec = newRecording(recOptions?.title ?? '', recOptions?.link ? 'link' : 'live', {
        notes: recOptions?.notes ?? '',
        project: recOptions?.project && projects.has(recOptions.project) ? recOptions.project : null,
        media: { file: 'recording.webm', durationSec: elapsedSec, width: 1280, height: 800, fps: 10, mediaStartedAt: recState.startedAt, hasAudio: true },
        audioLayout: recOptions?.systemAudio && !recOptions.link ? 'stereo-me-them' : 'mixed',
        ...(recOptions?.link ? { link: { url: linkPage.url ?? '', pageTitle: linkPage.title }, display: null, capture: null } : {}),
        warnings: recState.warnings,
      }, recState.id ?? undefined);
      rec.clicks = recState.clicks;
      rec.markers = recState.markers;
      recState = { active: false, kind: null, id: null, startedAt: null, elapsedSec: 0, clicks: 0, markers: 0, warnings: [], media: null, surface: null, silent: null };
      emit('recording-state', recState);
      changed('recording-stopped');
      setTimeout(() => run(rec.session.id), 300);
      return { id: rec.session.id };
    },

    async keepRecording(id) {
      if (recState.active && recState.id === id) {
        recState = { ...recState, idle: null, idleGuard: null };
        emit('recording-state', recState);
      }
    },

    async addMarker() {
      await delay(40);
      if (!recState.active) throw new Error('No recording is running — start one in Record first.');
      recState = { ...recState, markers: recState.markers + 1 };
      emit('recording-state', recState);
    },

    async getRecordingState() {
      return { ...recState };
    },

    async openLink(url) {
      await delay(400);
      const href = /^https?:\/\//.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
      return setLinkPage({ open: true, visible: true, url: href, title: 'Release planning — recording', loading: false, problem: null, media: { durationSec: 1834, positionSec: 0, paused: true, ended: false } });
    },

    async getLinkPage() {
      return { ...linkPage };
    },

    async linkPlayer(action) {
      await delay(60);
      if (action === 'close') {
        if (recState.kind === 'link') throw new Error('The player is recording. Stop the recording first.');
        return setLinkPage(closedPage);
      }
      if (action === 'show' || action === 'hide') return setLinkPage({ visible: action === 'show' });
      if (action === 'silent' || action === 'listen') {
        const page = setLinkPage({ silent: action === 'silent' });
        if (recState.kind === 'link') {
          recState = { ...recState, silent: page.silent };
          emit('recording-state', recState);
        }
        return page;
      }
      return { ...linkPage };
    },

    async startLinkRecording(options) {
      await delay(300);
      if (recState.active) throw new Error('A recording is already running — stop it first.');
      assertConfirmedPage(linkPage, options.confirmedUrl);
      if (!options.meetingConsent) throw new Error('Confirm that everyone in the recording agreed to be recorded, then start again.');
      checkProject(options.project);
      const id = `rec-${Date.now().toString(36)}`;
      recOptions = { title: options.title || (linkPage.title ?? ''), notes: options.notes, systemAudio: true, link: true, project: options.project };
      setLinkPage({ visible: !options.hidePlayer, silent: !options.hear });
      const total = linkPage.media?.durationSec ?? null;
      recState = { active: true, kind: 'link', id, idleGuard: options.stopWhenIdle && total == null ? 'armed' : null, startedAt: Date.now(), elapsedSec: 0, clicks: 0, markers: 0, warnings: [], media: { durationSec: total, positionSec: 0, paused: false, ended: false }, surface: 'page', silent: !options.hear };
      emit('recording-state', recState);
      recTimer = setInterval(() => {
        const elapsed = (Date.now() - (recState.startedAt ?? Date.now())) / 1000;
        recState = { ...recState, elapsedSec: Math.round(elapsed), media: { durationSec: total, positionSec: elapsed, paused: false, ended: false } };
        emit('recording-state', recState);
      }, 1000);
      return { id };
    },

    async forgetLinkSignIns() {
      await delay(200);
    },

    async pickFile(kind) {
      await delay(200);
      return kind === 'video' ? '/Users/maya/Movies/Zoom/Release planning 2026-10-14.mp4' : '/Users/maya/Movies/Zoom/Release planning 2026-10-14.vtt';
    },

    async importVideo(options) {
      await delay(500);
      if (!options.meetingConsent) throw new Error('Importing a meeting needs everyone’s consent — tick the consent box first.');
      checkProject(options.project);
      const rec = newRecording(options.title, 'import', {
        notes: options.notes,
        project: options.project,
        transcript: options.transcript ? 'transcript.vtt' : null,
        media: { file: 'recording.mp4', durationSec: 1834, width: 1920, height: 1080, fps: 30, mediaStartedAt: null, hasAudio: true },
      });
      changed('recording-imported');
      setTimeout(() => run(rec.session.id), 300);
      return { id: rec.session.id };
    },

    async createProject(title, description) {
      await delay(220);
      const name = title.trim();
      if (!name) throw new Error('A project needs a name — type one, then press Create project.');
      if ([...projects.values()].some((p) => p.title.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a project called “${name}” — pick another name, or open it from the Library.`);
      const base = slugify(name);
      let slug = base;
      for (let i = 2; projects.has(slug); i++) slug = `${base}-${i}`;
      const now = new Date().toISOString();
      const p: Project = { schema: PROJECT_SCHEMA, slug, title: name, description: description.trim(), createdAt: now, updatedAt: now, facts: [], merged: [] };
      projects.set(slug, p);
      changed('project-created');
      return clone(summarizeProject(p));
    },

    async getProject(slug) {
      await delay(70);
      return projectDetail(slug);
    },

    async saveLearning(slug, createdAt, data) {
      const input = Intake.parse(data);
      const { project, guide } = projectDetail(slug);
      if (createdAt !== project.createdAt) throw new Error('Project changed.');
      if (input.type === 'report') {
        const run = slug === PROJECT_SLUG && reports.find(r => JSON.stringify(RunReport.parse(r)) === JSON.stringify(input.report));
        if (!run || slug !== PROJECT_SLUG) throw new Error('Refresh the project.');
        if (input.action === 'accept') projects.set(slug, addLearning(project, guide, { type: 'run', run }));
        reports = reports.filter(r => r !== run);
      } else projects.set(slug, addLearning(project, guide, input));
      changed('project-saved');
      const detail = projectDetail(slug);
      return { detail, added: detail.project.facts.slice(project.facts.length).map(f => f.id) };
    },

    async updateProject(slug, patch) {
      await delay(150);
      const p = needProject(slug);
      const title = patch.title === undefined ? p.title : patch.title.trim();
      if (!title) throw new Error('A project needs a name — type one, or press Escape to keep the old one.');
      projects.set(slug, { ...p, title, description: patch.description === undefined ? p.description : patch.description.trim(), updatedAt: new Date().toISOString() });
      changed('project-updated');
      return projectDetail(slug);
    },

    async deleteProject(slug) {
      await delay(180);
      needProject(slug);
      projects.delete(slug);
      for (const r of recordings.values()) if (r.session.project === slug) r.session.project = null;
      changed('project-deleted');
    },

    async setRecordingProject(id, project, mode) {
      changeDetails(id, { project }, undefined, mode === 'link-only');
    },

    async updateRecordingDetails(id, fields, expected) {
      changeDetails(id, fields, expected);
      return api.getRecording(id);
    },

    async reviewFact(project, factId, review) {
      await delay(160);
      projects.set(project, reviewProjectFact(needProject(project), factId, review, new Date()));
      changed('fact-reviewed');
      return projectDetail(project);
    },

    async approveReadyFacts(project, expected) {
      await delay(220);
      projects.set(project, approveSnapshot(needProject(project), expected));
      changed('facts-approved');
      return projectDetail(project);
    },

    async pickFolder() {
      await delay(300);
      return '/Users/maya/code/buildboard-tools';
    },

    async linkAgentFolder(project, folder, options) {
      await delay(350);
      needProject(project);
      const list = agentFolders.get(project) ?? [];
      const existing = list.find((l) => l.path === folder);
      if (existing) Object.assign(existing.options, options);
      else list.push({ path: folder, options: { claude: true, agents: true, memory: false, screenshots: false, ...options }, written: [], syncedAt: null, counts: { workflows: 0, knowledge: 0, memory: 0 }, skipped: [], error: null });
      agentFolders.set(project, list);
      syncFolders(project, folder);
      return projectDetail(project);
    },

    async workspaceStarter(project, folder, path, syncedAt) {
      return previewStarter(projectDetail(project), folder, path, syncedAt);
    },
    async syncAgentFolders(project) {
      await delay(400);
      syncFolders(project);
      return projectDetail(project);
    },

    async unlinkAgentFolder(project, folder) {
      await delay(250);
      agentFolders.set(project, (agentFolders.get(project) ?? []).filter((l) => l.path !== folder));
      return projectDetail(project);
    },

    async askProject(project, question) {
      await delay(1400);
      const text = question.trim();
      if (!text) throw new Error('Type a question first.');
      if (settings.localOnly) throw new Error('“Keep everything on this computer” is on, and the reasoning engine isn’t a local one. Turn it off in Settings → Privacy & data, or choose a local engine.');
      asks.set(project, [mockAnswer(project, text), ...(asks.get(project) ?? [])]);
      return projectDetail(project);
    },

    async resolveAsk(project, askId, answer) {
      await delay(260);
      const entry = (asks.get(project) ?? []).find((a) => a.id === askId);
      if (!entry) throw new Error('That question is no longer on file. Ask it again.');
      const r = addOwnerFact(needProject(project), { question: entry.missing ?? entry.question, answer, by: settings.ownerName });
      projects.set(project, r.project);
      entry.resolvedFact = r.factId;
      changed('fact-added');
      return projectDetail(project);
    },

    async previewKnowledgePack(slug, includeSources, includeOwners) {
      const project = needProject(slug);
      const recordingIds = new Set(projectRecordings(slug).map(r => r.session.id));
      const files = await api.listProjectHandoffs(slug);
      const handoffs = await Promise.all(files.map(row => api.getProjectHandoff(slug, row.name)));
      const now = new Date();
      const { text, counts } = compileKnowledgePack(project, projectWorkflows(slug).map(w => w.wf), { includeSources, includeOwners, recordingIds, handoffs, now });
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(slug + includeSources + includeOwners + text));
      return { name: knowledgePackFileName(project, now), text, counts, token: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
    },

    async exportKnowledgePack(slug, includeSources, includeOwners, token) {
      const file = await api.previewKnowledgePack(slug, includeSources, includeOwners);
      if (file.token !== token) throw new Error('The approved project file changed. Refresh the preview before saving.');
      return '/Users/maya/Documents/' + file.name;
    },

    async writeDecisionRecords(project, folder) {
      await delay(300);
      const decisions = needProject(project).facts.filter((f) => f.kind === 'decision' && f.status === 'approved');
      return { dir: `${folder}/docs/adr`, written: decisions.map((_, i) => `${String(i + 1).padStart(4, '0')}-decision.md`), kept: [] };
    },

    async answerQuestion(slug, questionId, answer, expectedVersion) {
      await delay(260);
      const m = needWorkflow(slug);
      const q = (questions.get(slug) ?? []).find((x) => x.id === questionId);
      if (!q) throw new Error('That question is no longer on file — reload the workflow and try again.');
      if (expectedVersion !== undefined && (expectedVersion !== m.wf.version || q.status !== 'open')) throw new Error('Reopen the review.');
      const text = answer.trim();
      if (!text) throw new Error('Type an answer first, then press Answer.');
      Object.assign(q, { status: 'answered', answer: text, answeredBy: settings.ownerName, answeredAt: new Date().toISOString() });
      // As in the app: an answer changes no step, so a brief that matched the workflow moves on with its version.
      const brief = automations.get(slug);
      const matched = brief?.workflowVersion === m.wf.version;
      m.wf = reviewAfterEdit(m.wf, touch({ ...m.wf, knowledge: [...m.wf.knowledge, answerKnowledge(m.wf, q, text, settings.ownerName)] }, new Date()));
      if (brief && matched) brief.workflowVersion = m.wf.version;
      changed('question-answered');
      return workflowDetail(slug);
    },

    async settleAssumption(slug, input) {
      needWorkflow(slug);
      const list = questions.get(slug) ?? [];
      const id = `q-${Date.now().toString(36)}-s`;
      list.unshift({ id, question: `Is this right? ${input.assumption}`, nodeId: input.nodeId, why: input.because, source: 'dry-run', by: 'Dry run', assumption: input.assumption, confidence: input.confidence, askedAt: new Date().toISOString(), status: 'open', answer: null, answeredBy: null, answeredAt: null });
      questions.set(slug, list);
      return this.answerQuestion(slug, id, input.answer.trim() || input.assumption);
    },

    async dismissQuestion(slug, questionId) {
      await delay(160);
      needWorkflow(slug);
      const q = (questions.get(slug) ?? []).find((x) => x.id === questionId);
      if (!q) throw new Error('That question is no longer on file — reload the workflow and try again.');
      if (q.status === 'open') q.status = 'dismissed';
      changed('question-dismissed');
      return workflowDetail(slug);
    },

    async refreshAutomation(slug) {
      // The real brief and dry run take about a minute with the reasoning engine.
      await delay(2600);
      const m = needWorkflow(slug);
      const cur = automations.get(slug);
      const next = cur ? rewriteAutomation(cur, m.wf, questions.get(slug) ?? []) : draftAutomation(m.wf);
      automations.set(slug, next);
      askGaps(slug, next);
      changed('automation-written');
      return workflowDetail(slug);
    },

    async processRecording(id, _mode) {
      await delay(120);
      needRecording(id);
      run(id);
    },

    async cancelProcessing(id) {
      await delay(150);
      cancel(id);
    },

    async getProcessing(id) {
      await delay(40);
      return clone(recordings.get(id)?.processing ?? null);
    },

    async getSettings() {
      await delay(60);
      return clone(settings);
    },

    async saveSettings(next) {
      await delay(150);
      if (!Number.isFinite(next.maxFrames) || next.maxFrames < 10) throw new Error('Frames per recording must be at least 10 — enter a number between 10 and 1000.');
      settings = clone(next);
      return clone(settings);
    },

    async getEngineStatus() {
      await delay(350);
      return engineStatus();
    },

    async getEngineRouting() {
      return MOCK_CLAUDE_ROUTING;
    },

    async testEngine(role) {
      const started = Date.now();
      const cfg = settings.engines[role];
      const st = engineStatus().find(s => s.connection === connectionKey(cfg));
      await delay(1100);
      const seconds = (Date.now() - started) / 1000;
      if (!st?.ok) return { ok: false, message: `${st?.message ?? 'Engine not available'} — ${st?.fix ?? 'Pick another engine.'}`, seconds };
      if (settings.localOnly && !st.local) return { ok: false, message: `${st.label} isn’t a local engine — turn off “Keep everything on this computer” or pick a local engine.`, seconds };
      const model = cfg.model ?? st.models[0] ?? 'Default model';
      return { ok: true, message: `${st.label} answered the test request.`, seconds, model };
    },

    async signIn(provider: ProviderId) {
      await delay(300);
      if (provider === 'codex') {
        codexSignedInAt = Date.now() + 2500;
        return { command: 'codex login', opened: true };
      }
      throw new Error('This engine has no sign-in — it uses an API key instead.');
    },

    async setApiKey(provider, key, origin = API_ORIGIN[provider]) {
      await delay(200);
      if (key !== null && key.trim().length < 8) throw new Error('That doesn’t look like an API key — paste the whole key, including its prefix.');
      const slot = provider + '@' + origin;
      if (key === null) keys.delete(slot);
      else keys.add(slot);
    },

    async getSpeechModels() {
      await delay(80);
      return clone(speech);
    },

    async downloadSpeechModel(id) {
      await delay(100);
      const m = speech.find((s) => s.id === id);
      if (!m) throw new Error('Unknown speech model — reopen Settings and try again.');
      if (m.installed || downloads.has(id)) return;
      m.downloading = true;
      m.error = null;
      emit('download-progress', m);
      downloads.set(
        id,
        setInterval(() => {
          m.receivedBytes = Math.min(m.sizeBytes, m.receivedBytes + Math.round(m.sizeBytes / 40));
          if (m.receivedBytes >= m.sizeBytes) {
            clearInterval(downloads.get(id));
            downloads.delete(id);
            m.downloading = false;
            m.installed = true;
          }
          emit('download-progress', m);
        }, 300),
      );
    },

    async cancelSpeechDownload(id) {
      await delay(80);
      const t = downloads.get(id);
      const m = speech.find((s) => s.id === id);
      if (t) clearInterval(t);
      downloads.delete(id);
      if (m) {
        m.downloading = false;
        emit('download-progress', m);
      }
    },

    async installCliTool() {
      await delay(50);
      return MOCK_COMMAND_PATH[platform === 'win32' ? 'win32' : 'darwin'];
    },

    async getIntegrationSnippets() {
      await delay(60);
      const bin = platform === 'win32' ? 'C:\\\\Program Files\\\\Lrny\\\\Lrny.exe' : '/Applications/Lrny.app/Contents/MacOS/Lrny';
      return {
        claudeMcp: `claude mcp add visuallearner -- "${bin.replace(/\\\\/g, '\\')}" --mcp-stdio`,
        codexMcp: `[mcp_servers.visuallearner]\ncommand = "${bin}"\nargs = ["--mcp-stdio"]`,
        jsonMcp: JSON.stringify({ mcpServers: { visuallearner: { command: bin.replace(/\\\\/g, '\\'), args: ['--mcp-stdio'], env: { VL_LIBRARY: LIBRARY } } } }, null, 2),
        vscodeMcp: JSON.stringify({ servers: { visuallearner: { type: 'stdio', command: bin.replace(/\\\\/g, '\\'), args: ['--mcp-stdio'], env: { VL_LIBRARY: LIBRARY } } } }, null, 2),
        commandLine: `env VL_LIBRARY=${LIBRARY} ${bin.replace(/\\\\/g, '\\')} --mcp-stdio`,
        routerSkillPath: platform === 'win32' ? '%USERPROFILE%\\.claude\\skills\\using-recorded-workflows' : '~/.claude/skills/using-recorded-workflows',
      };
    },

    on(event, listener) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(listener as (p: never) => void);
      return () => set.delete(listener as (p: never) => void);
    },
  };
  return api;
}
