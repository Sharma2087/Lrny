// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The typed bridge the preload exposes as window.vl. The renderer only talks to the app through this.
// A mock implementation (src/renderer/mock-api.ts) backs `npm run preview` in a plain browser.
import type { GuideStep, Intake, RunReport, StepNote } from '../core/project-learning.ts';
import type { WorkflowPreview } from './workflow-preview.ts';
import type { ReaderPlacement } from './reader-placement.ts';
import type { PrompterScript } from './teleprompter.ts';
import type { PassagePage, SpeakerSummary } from '../core/transcript-speakers.ts';
import type {
  Automation,
  InstallTarget,
  MeetingNotes,
  OwnerQuestion,
  ProgressEvent,
  Project,
  ProviderId,
  RecordingStatus,
  RunSummary,
  Session,
  Settings,
  StageName,
  Workflow,
} from '../core/schemas.ts';
import type { AgentFolderLink } from '../core/agent-folders.ts';
import type { RecordingDetails } from '../core/recording-details.ts';
import type { SearchEntry } from '../core/search.ts';
import type { AskEntry } from '../core/asks.ts';
import type { AgentFolderOptions } from '../core/export/agent-folder.ts';
import type { FactReview, recordingFacts } from '../core/knowledge.ts';
import type { ProjectUnderstanding, WorkflowReadiness } from '../core/understanding.ts';
import type { SentSummary } from '../core/llm/destination.ts';

export type { AgentFolderLink, AgentFolderOptions, AskEntry, FactReview };

export interface MeetingApi {
  listMeetings(): Promise<import('./meeting.ts').MeetingListEntry[]>;
  importMeeting(consent: boolean, keepSpeakers: boolean, dropped?: { name: string; text: string }): Promise<string | null>;
  reviewRecording(id: string, consent: boolean, keepSpeakers: boolean): Promise<string>;
  getMeeting(id: string): Promise<import('../core/schemas.ts').MeetingReview>;
  deleteMeeting(id: string, version: number): Promise<void>;
  setMeetingItemAside(id: string, version: number, item: string, aside: boolean, edits?: import('../core/schemas.ts').MeetingItem): Promise<import('../core/schemas.ts').MeetingReview>;
  getMeetingSends(id: string): Promise<SentSummary>;
  saveMeetingItem(id: string, version: number, item: import('../core/schemas.ts').MeetingItem): Promise<import('../core/schemas.ts').MeetingReview>;
  getMeetingEngine(): Promise<import('./meeting.ts').MeetingEngine>;
  analyzeMeeting(id: string, version: number, engineToken: string): Promise<import('../core/schemas.ts').MeetingReview>;
  cancelMeetingAnalysis(id: string): Promise<void>;
  previewMeetingHandoff(route: import('./meeting.ts').MeetingRoute): Promise<import('./meeting.ts').HandoffPreview>;
  approveMeetingHandoff(route: import('./meeting.ts').MeetingRoute, token: string): Promise<import('../core/schemas.ts').MeetingReview>;
  getProjectHandoff(project: string, name: string): Promise<import('./meeting.ts').HandoffPreview>;
  listProjectHandoffs(project: string): Promise<import('./meeting.ts').ProjectHandoff[]>;
  copyProjectHandoff(project: string, name: string, target: import('./meeting.ts').HandoffTarget, token?: string): Promise<import('./meeting.ts').HandoffPreview>;
}

export interface RecordingSummary {
  id: string;
  title: string;
  createdAt: string;
  source: Session['source'];
  link: Session['link'];
  /** Project slug, or null when the recording is not filed under a project. */
  project: string | null;
  status: RecordingStatus;
  durationSec: number | null;
  workflows: string[];
  warnings: string[];
  /** URL of a poster frame, if one exists yet. */
  thumbnail: string | null;
}

export interface WorkflowSummary {
  preview: WorkflowPreview | null;
  slug: string;
  title: string;
  summary: string;
  status: 'draft' | 'approved';
  steps: number;
  decisions: number;
  /** Mean confidence over action/check/decision nodes, 0..1. */
  confidence: number;
  lowConfidence: number;
  apps: string[];
  updatedAt: string;
  installedTo: InstallTarget[];
  sources: number;
  /** Owner questions nobody has answered or dismissed. */
  openQuestions: number;
  /** Comes from a recording filed under a project (whose page then lists its questions). */
  inProject: boolean;
}

export interface ProjectSummary {
  slug: string;
  title: string;
  description: string;
  updatedAt: string;
  recordings: number;
  workflows: number;
  facts: {
    /** Not rejected. */
    total: number;
    approved: number;
    /** Drafts a person has not reviewed yet. */
    needsReview: number;
    /** Facts with an open flag (a contradiction, or a later recording changed them). */
    flagged: number;
    /** Approved facts whose latest source is older than STALE_DAYS. */
    stale: number;
  };
  /** Open questions for the recordings' owners across the project's workflows. */
  openQuestions: number;
}

export interface ProjectQuestion {
  slug: string;
  workflowTitle: string;
  question: OwnerQuestion;
  /** The step it concerns (number as in SKILL.md, e.g. "4a.2"), or null for the workflow as a whole. */
  step: { nodeId: string; number: string; title: string } | null;
}

/** A question asked in one of the project's recordings that nobody answered. */
export interface UnansweredQuestion {
  recordingId: string;
  recordingTitle: string;
  question: string;
  asker: string | null;
  t: number;
}

export interface ProjectDetail {
  guide: GuideStep[];
  reports: RunReport[] | null;
  project: Project;
  dir: string;
  recordings: RecordingSummary[];
  workflows: WorkflowSummary[];
  questions: ProjectQuestion[];
  unanswered: UnansweredQuestion[];
  /** Where each of the project's workflows stands for an agent: ready, walked on assumptions, or waiting for answers. */
  readiness: WorkflowReadiness[];
  understanding: ProjectUnderstanding;
  /** Code folders this project's approved workflows and knowledge are saved into, as skills for the agents that work there. */
  agentFolders: AgentFolderLink[];
  /** Questions the person asked this project, with the answers, their sources and what was assumed; newest first. */
  asks: AskEntry[];
}

/** An assumption the dry run made on a step, settled by a person: confirmed as it stands, or corrected. */
export interface SettleAssumption {
  nodeId: string | null;
  assumption: string;
  confidence: number | null;
  /** Why the agent had to assume (shown with the question it becomes). */
  because: string | null;
  /** What is actually true: the assumption's own words when it is confirmed. */
  answer: string;
}

export interface LibrarySnapshot {
  /** Resume the live indicators when a window reopens during a long model call. */
  activeJobs?: ProcessingState[];
  inbox: import('../core/inbox.ts').InboxItem[];
  library: string;
  recordings: RecordingSummary[];
  workflows: WorkflowSummary[];
  projects: ProjectSummary[];
}

export interface StageProgress {
  startedAt?: number;
  stage: StageName;
  status: 'pending' | 'running' | 'done' | 'cached' | 'skipped' | 'failed';
  done: number;
  total: number;
  message: string | null;
  seconds: number | null;
}

export interface ProcessingState {
  /** Prior cumulative totals while waiting for the worker and during a resume. */
  previous?: RunSummary | null;
  startedAt?: number;
  queued?: boolean;
  recordingId: string;
  running: boolean;
  stages: StageProgress[];
  warnings: { message: string; fix: string | null }[];
  error: { message: string; fix: string | null } | null;
  usage: { calls: number; cachedCalls: number; inputTokens: number; outputTokens: number };
  summary: RunSummary | null;
  workflows: string[];
}

export interface RecordingDetail {
  legacyAudio?: NonNullable<Session['audioCheck']>;
  session: Session;
  projectFacts: ReturnType<typeof recordingFacts> | null;
  dir: string;
  videoUrl: string | null;
  /** The validated seekable copy of a MediaRecorder file, when available. */
  seekableVideoUrl?: string | null;
  processing: ProcessingState | null;
  speakers: SpeakerSummary;
  clicks: number;
  markers: number;
  /** Decisions, action items, facts, Q&A and who spoke; null until processed. */
  notes: MeetingNotes | null;
  /** What was sent to engines for this recording (sent.jsonl); requests 0 when nothing was sent. */
  sent: SentSummary;
}

export interface WorkflowFile {
  /** Path relative to the pack folder. */
  path: string;
  size: number;
}

export interface WorkflowDetail {
  stepNotes: StepNote[];
  reviewChanges: import('../core/workflow-review.ts').ReviewChanges | null;
  /** Each entry corresponds to its step's evidence, in citation order. */
  evidenceSpeakers: Record<string, (string | null)[]>;
  workflow: Workflow;
  dir: string;
  /** frameId → URL the renderer can load in <img>. Includes zoom crops as `<frameId>-zoom`. */
  frames: Record<string, string>;
  files: WorkflowFile[];
  installedTo: InstallTarget[];
  skillMarkdown: string;
  /** The automation brief and dry run; null until processing (or refreshAutomation) wrote one. */
  automation: Automation | null;
  /** False when the workflow changed since the brief was written. */
  automationCurrent: boolean;
  /** Questions for the recording's owner (from dry runs, agents over MCP, reviewers), newest first. */
  questions: OwnerQuestion[];
  /** The project of the recordings this workflow came from, if any. */
  project: { slug: string; title: string } | null;
}

export interface CaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  displayId: string | null;
  thumbnail: string;
}

export type PermissionValue = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';

export interface PermissionState {
  isolatedAudio?: boolean;
  permissionApp?: 'Lrny' | 'Electron';
  screen: PermissionValue;
  microphone: PermissionValue;
  accessibility: PermissionValue;
  /** True when macOS needs a relaunch before a new grant takes effect. */
  relaunchNeeded: boolean;
}

export interface StartRecordingOptions {
  stopWhenIdle?: boolean;
  sourceId: string;
  title: string;
  notes: string;
  microphone: boolean;
  systemAudio: boolean;
  clicks: boolean;
  controls: boolean;
  fieldText: boolean;
  /** Confirmed that everyone in the meeting agreed to be recorded. */
  meetingConsent: boolean;
  /** File the recording under this project (slug); null = none. */
  project: string | null;
  /**
   * A window with system audio on macOS 14.2+: keep that window's app off the speakers while it records. For a
   * recording playing in another app, never for a live call the person has to hear.
   */
  silentApp?: boolean;
  wholeComputerAudio?: boolean;
}

/** The main video on the player's page, when it has one. */
export interface PageMedia {
  /** null while unknown, and for a live stream such as a meeting. */
  durationSec: number | null;
  positionSec: number;
  paused: boolean;
  ended: boolean;
}

/** Lrny's player window, where link recordings play. */
export interface LinkPage {
  open: boolean;
  visible: boolean;
  url: string | null;
  title: string | null;
  loading: boolean;
  canGoBack: boolean;
  media: PageMedia | null;
  /** The page's sound is kept off the speakers (a recording hears it either way). The player starts silent. */
  silent: boolean;
  /** Why the last page didn't load, or what the player refused (a download, a pop-up to another app). */
  problem: string | null;
}

export interface StartLinkRecordingOptions {
  stopWhenIdle?: boolean;
  /** Page shown when the user confirmed consent. Reject changes before capture. */
  confirmedUrl: string;
  title: string;
  notes: string;
  /** Play the page's sound on the speakers too. Off: only the recording gets it, so other sound can play meanwhile. */
  hear: boolean;
  /** Hide the player window while it records. */
  hidePlayer: boolean;
  /** Restart the page's main video from the beginning. */
  fromStart: boolean;
  /** Stop by itself when the page's main video ends. */
  stopAtEnd: boolean;
  /** Confirmed that everyone in the recording agreed to be recorded. */
  meetingConsent: boolean;
  project: string | null;
}

export interface RecordingState {
  idleGuard?: import('./capture-idle.ts').IdleGuard | null;
  idle?: import('./capture-idle.ts').IdleNotice | null;
  phase?: 'starting' | 'recording' | 'saving';
  audioSignal?: 'off' | 'waiting' | 'detected' | 'quiet';
  chunks?: number;
  active: boolean;
  /** screen = a screen or window; link = the player's page. */
  kind: 'screen' | 'link' | null;
  id: string | null;
  startedAt: number | null;
  elapsedSec: number;
  clicks: number;
  markers: number;
  warnings: string[];
  /** A link recording's video position. */
  media: PageMedia | null;
  /** What is in the picture: a whole screen, one window, or the player's page. */
  surface: 'screen' | 'window' | 'page' | null;
  /** Whether the selected app or page is muted on the speakers. Null for other capture modes. */
  silent: boolean | null;
}

export interface ImportOptions {
  video: string;
  transcript: string | null;
  title: string;
  notes: string;
  meetingConsent: boolean;
  project: string | null;
}

export interface EngineStatus {
  /** Configuration checked, excluding the model. */
  connection?: string;
  /** Valid origin for an API key control, or null for other connection types. */
  keyOrigin?: string | null;
  /** Explicit environment variable selected for this endpoint. Its value is never exposed. */
  keyEnvOverride?: string | null;
  provider: ProviderId;
  label: string;
  ok: boolean;
  message: string;
  fix: string | null;
  version: string | null;
  models: string[];
  local: boolean;
  /** API-key engines: whether a key is stored in the OS keychain. */
  hasKey: boolean | null;
  canSignIn: boolean;
  /** Not checked, so nothing was sent: a cloud engine no role uses, or any cloud engine while local-only is on. */
  unchecked?: boolean;
}

export type EngineTestResult = import('../core/llm/index.ts').EngineTestResult;

export interface SpeechModelInfo {
  kind: 'asr' | 'speakers' | 'vad';
  description: string;
  diskBytes: number;
  id: string;
  name: string;
  sizeBytes: number;
  installed: boolean;
  downloading: boolean;
  receivedBytes: number;
  error: string | null;
}

export interface IntegrationSnippets {
  claudeMcp: string;
  codexMcp: string;
  /** `{"mcpServers": …}` for Cursor, Gemini CLI and Claude Desktop. */
  jsonMcp: string;
  /** `{"servers": …}` for VS Code / GitHub Copilot. */
  vscodeMcp: string;
  /** One command line, for tools that ask for a command. */
  commandLine: string;
  routerSkillPath: string;
}

export interface VLEvents {
  'system-appearance': null;
  'prompter-placement': ReaderPlacement;
  'recording-state': RecordingState;
  'process-progress': ProcessingState;
  'library-changed': { reason: string };
  'folders-synced': Record<string, never>;
  'download-progress': SpeechModelInfo;
  /** id "workflow:<slug>" opens a workflow, "project:<slug>" a project, any other id a recording. */
  'navigate': { view: 'library' | 'record' | 'import' | 'settings'; id?: string } | { route: import('./routes.ts').Route };
  'link-page': LinkPage;
}

/** Start of the error saveWorkflow throws when the workflow changed on disk after the window loaded it. */
export const WORKFLOW_CHANGED = 'This workflow changed since you opened it';

export interface ProjectKnowledgeFile {
  name: string;
  counts: { facts: number; workflows: number; handoffs: number; omittedWorkflows: number };
  text: string;
  token: string;
}

export interface VLApi extends MeetingApi {
  platform: 'darwin' | 'win32' | 'linux';
  /** Where a file the person dropped on the window is on disk (the browser hides that from pages). */
  pathForFile(file: File): string;

  listLibrary(): Promise<LibrarySnapshot>;
  getSearchIndex(): Promise<SearchEntry[]>;
  getRecording(id: string): Promise<RecordingDetail>;
  getRecordingPassages(id: string, group: string | null, offset: number): Promise<PassagePage>;
  deleteRecording(id: string): Promise<void>;
  proposeProjectAnswer(project: string, slug: string, version: number, id: string): Promise<void>;
  previewQuestion(request: import('../core/question-review.ts').CheckRequest): Promise<import('../core/question-review.ts').CheckPreview>;
  cancelQuestionCheck(token: string): Promise<void>;
  recheckQuestion(request: import('../core/question-review.ts').CheckRequest, token: string): Promise<import('../core/question-review.ts').CheckReply>;
  exportQuestions(request: import('../core/question-review.ts').QuestionExport): Promise<string | null>;
  getWorkflow(slug: string): Promise<WorkflowDetail>;
  /** Validates, saves, and refreshes installed copies. */
  saveWorkflow(workflow: Workflow, expectedVersion?: number): Promise<WorkflowDetail>;
  approveWorkflow(slug: string, expectedVersion: number): Promise<WorkflowDetail>;
  deleteWorkflow(slug: string): Promise<void>;
  /** Only approved workflows can be installed. */
  installWorkflow(slug: string, targets: InstallTarget[]): Promise<InstallTarget[]>;
  uninstallWorkflow(slug: string, targets: InstallTarget[]): Promise<InstallTarget[]>;
  teleprompterPlacement(mode?: ReaderPlacement): Promise<ReaderPlacement>;
  openTeleprompter(script: PrompterScript): Promise<boolean>;
  setWindowGlass(enabled: boolean): Promise<import('./glass.ts').WindowMaterial>;
  previewDiagnostics(detail?: 'sanitized' | 'detailed'): Promise<string>;
  /** The main process only writes its own snapshot when it matches the displayed preview. */
  saveDiagnostics(expected: string): Promise<boolean>;
  openUserGuide(): Promise<void>;
  revealPath(path: string): Promise<void>;
  copyText(text: string): Promise<void>;

  getCaptureSources(): Promise<CaptureSource[]>;
  getPermissions(): Promise<PermissionState>;
  fixPermission(kind: 'screen' | 'microphone' | 'accessibility'): Promise<PermissionState>;
  startRecording(options: StartRecordingOptions): Promise<{ id: string }>;
  stopRecording(): Promise<{ id: string } | null>;
  keepRecording(id: string): Promise<void>;
  addMarker(label: string | null): Promise<void>;
  getRecordingState(): Promise<RecordingState>;

  /** Opens a web link in the player window (and shows it, for signing in or finding the video). */
  openLink(url: string): Promise<LinkPage>;
  getLinkPage(): Promise<LinkPage>;
  /** `silent` / `listen` turn the page's sound on the speakers off or on, also in the middle of a recording. */
  linkPlayer(action: 'show' | 'hide' | 'back' | 'reload' | 'close' | 'silent' | 'listen'): Promise<LinkPage>;
  startLinkRecording(options: StartLinkRecordingOptions): Promise<{ id: string }>;
  /** Signs out of every site opened in the player (its cookies and storage). */
  forgetLinkSignIns(): Promise<void>;

  pickFile(kind: 'video' | 'transcript'): Promise<string | null>;
  importVideo(options: ImportOptions): Promise<{ id: string }>;

  createProject(title: string, description: string): Promise<ProjectSummary>;
  getProject(slug: string): Promise<ProjectDetail>;
  saveLearning(slug: string, createdAt: string, input: Intake): Promise<{ detail: ProjectDetail; added: string[] }>;
  updateProject(slug: string, patch: { title?: string; description?: string }): Promise<ProjectDetail>;
  /** Deletes the project and its knowledge; its recordings and workflows stay, unfiled. */
  deleteProject(slug: string): Promise<void>;
  /** Files a recording under a project (or none). A processed recording's notes merge into the project right away. */
  setRecordingProject(id: string, project: string | null, mode?: 'link-only'): Promise<void>;
  updateRecordingDetails(id: string, fields: RecordingDetails, expected?: RecordingDetails): Promise<RecordingDetail>;
  reviewFact(project: string, factId: string, review: FactReview): Promise<ProjectDetail>;
  /** Approves every draft fact that has no open flag. */
  approveReadyFacts(project: string, expected: string): Promise<ProjectDetail>;
  /** Asks for a folder (a repo or workspace); null when the person cancels. */
  pickFolder(): Promise<string | null>;
  /**
   * Saves the project's approved workflows and knowledge into a code folder as skills, and keeps it linked so later
   * approvals follow. Linking a folder again changes its options. Drafts are never written.
   */
  linkAgentFolder(project: string, folder: string, options: Partial<AgentFolderOptions>): Promise<ProjectDetail>;
  workspaceStarter(project: string, folder: string, path: string, syncedAt: string): Promise<string>;
  syncAgentFolders(project: string): Promise<ProjectDetail>;
  /** Removes what Lrny wrote in the folder for this project (nothing else), then forgets the link. */
  unlinkAgentFolder(project: string, folder: string): Promise<ProjectDetail>;
  /**
   * Saves the project's approved knowledge and workflows as one Markdown file (for Perplexity Spaces, ChatGPT or Claude
   * Projects, NotebookLM): asks where, returns the path, or null when the person cancels.
   */
  previewKnowledgePack(project: string, includeSources: boolean, includeOwners: boolean): Promise<ProjectKnowledgeFile>;
  exportKnowledgePack(project: string, includeSources: boolean, includeOwners: boolean, previewToken: string): Promise<string | null>;
  /**
   * Answers a question from the project's own knowledge and workflows, with the reasoning engine: the question and
   * the sources it may use go to that engine (shown in the app; logged in the project's sent.jsonl).
   */
  askProject(project: string, question: string): Promise<ProjectDetail>;
  /** The person supplies what the project didn't cover: it becomes an approved fact under their name. */
  resolveAsk(project: string, askId: string, answer: string): Promise<ProjectDetail>;
  /** Writes the project's approved decisions as ADR files into docs/adr of a linked folder. */
  writeDecisionRecords(project: string, folder: string): Promise<{ dir: string; written: string[]; kept: string[] }>;

  /** Answers a question for the owner: the answer becomes Q&A knowledge on the workflow (and its step). */
  answerQuestion(slug: string, questionId: string, answer: string, expectedVersion?: number): Promise<WorkflowDetail>;
  dismissQuestion(slug: string, questionId: string): Promise<WorkflowDetail>;
  /**
   * Confirms or corrects an assumption that has no question of its own yet: it is put on file as a question with the
   * assumption, answered at once, and becomes knowledge on its step like any other answer.
   */
  settleAssumption(slug: string, input: SettleAssumption): Promise<WorkflowDetail>;
  /** Writes a new automation brief and dry run with the reasoning engine (about a minute). */
  refreshAutomation(slug: string): Promise<WorkflowDetail>;

  processRecording(id: string, mode?: 'rebuild'): Promise<void>;
  cancelProcessing(id: string): Promise<void>;
  getProcessing(id: string): Promise<ProcessingState | null>;

  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<Settings>;
  getEngineStatus(): Promise<EngineStatus[]>;
  /** Claude Code's routing switches in the environment engines run with (CLAUDE_CODE_USE_BEDROCK…), for engineDestination. */
  getEngineRouting(): Promise<Record<string, string>>;
  testEngine(role: 'perception' | 'reasoning'): Promise<EngineTestResult>;
  /** Opens the engine's own login in Terminal. Lrny never touches tokens. */
  signIn(provider: ProviderId): Promise<{ command: string; opened: boolean }>;
  setApiKey(provider: 'anthropic' | 'openai', key: string | null, origin?: string): Promise<void>;

  getSpeechModels(): Promise<SpeechModelInfo[]>;
  downloadSpeechModel(id: string): Promise<void>;
  cancelSpeechDownload(id: string): Promise<void>;

  /** Choose a folder in the native dialog and write the terminal launcher there. */
  installCliTool(): Promise<string | null>;
  getIntegrationSnippets(): Promise<IntegrationSnippets>;

  on<K extends keyof VLEvents>(event: K, listener: (payload: VLEvents[K]) => void): () => void;
}

/** IPC channel names: invoke channels are `vl:<method>`, events are `vl-event:<name>`. */
export const INVOKE_METHODS = [
  'listLibrary',
  'getSearchIndex',
  'listMeetings', 'importMeeting', 'reviewRecording', 'getMeeting', 'deleteMeeting', 'setMeetingItemAside', 'getMeetingSends', 'saveMeetingItem',
  'getMeetingEngine', 'analyzeMeeting', 'cancelMeetingAnalysis', 'previewMeetingHandoff', 'approveMeetingHandoff', 'getProjectHandoff', 'listProjectHandoffs', 'copyProjectHandoff',
  'getRecording', 'getRecordingPassages',
  'deleteRecording',
  'proposeProjectAnswer', 'previewQuestion', 'cancelQuestionCheck', 'recheckQuestion', 'exportQuestions',
  'getWorkflow',
  'saveWorkflow',
  'approveWorkflow',
  'deleteWorkflow',
  'installWorkflow',
  'uninstallWorkflow',
  'setWindowGlass', 'previewDiagnostics', 'saveDiagnostics',
  'teleprompterPlacement', 'openTeleprompter', 'openUserGuide', 'revealPath',
  'copyText',
  'getCaptureSources',
  'getPermissions',
  'fixPermission',
  'startRecording',
  'stopRecording',
  'keepRecording',
  'addMarker',
  'getRecordingState',
  'openLink',
  'getLinkPage',
  'linkPlayer',
  'startLinkRecording',
  'forgetLinkSignIns',
  'pickFile',
  'importVideo',
  'createProject',
  'getProject',
  'saveLearning',
  'updateProject',
  'deleteProject',
  'setRecordingProject',
  'updateRecordingDetails',
  'reviewFact',
  'approveReadyFacts',
  'pickFolder',
  'linkAgentFolder',
  'workspaceStarter',
  'syncAgentFolders',
  'unlinkAgentFolder',
  'previewKnowledgePack',
  'exportKnowledgePack',
  'askProject',
  'resolveAsk',
  'writeDecisionRecords',
  'answerQuestion',
  'dismissQuestion',
  'settleAssumption',
  'refreshAutomation',
  'processRecording',
  'cancelProcessing',
  'getProcessing',
  'getSettings',
  'saveSettings',
  'getEngineStatus',
  'getEngineRouting',
  'testEngine',
  'signIn',
  'setApiKey',
  'getSpeechModels',
  'downloadSpeechModel',
  'cancelSpeechDownload',
  'installCliTool',
  'getIntegrationSnippets',
] as const satisfies readonly Exclude<keyof VLApi, 'platform' | 'on' | 'pathForFile'>[];

export type ProgressLine = ProgressEvent;

declare global {
  interface Window {
    vl: VLApi;
  }
}
