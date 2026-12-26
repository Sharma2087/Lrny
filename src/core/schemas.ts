// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Every file format Lrny reads or writes, plus the shapes the models must return.
// Model-facing schemas use a portable subset: closed objects, every key present, null instead of optional.
import { z } from 'zod';
import { AUTOMATION_SCHEMA, NOTES_SCHEMA, PROJECT_SCHEMA, SESSION_SCHEMA, STAGES, WORKFLOW_SCHEMA, type StageName } from './constants.ts';

export { AUTOMATION_SCHEMA, EVIDENCE_WEIGHT, GRADE_VALUE, NOTES_SCHEMA, PROJECT_SCHEMA, SESSION_SCHEMA, STAGES, WORKFLOW_SCHEMA, type StageName } from './constants.ts';

// ---------------------------------------------------------------------------
// Recording: session.json
// ---------------------------------------------------------------------------


export const Participant = z.object({
  id: z.string(),
  name: z.string(),
  /** Which stereo channel carries this person: left = microphone ("me"), right = system audio ("them"). */
  channel: z.enum(['left', 'right', 'mixed']).nullable(),
  role: z.enum(['me', 'them', 'unknown']),
});
export type Participant = z.infer<typeof Participant>;

export const DisplayInfo = z.object({
  id: z.string().nullable(),
  name: z.string().nullable(),
  /** Display size in screen points (the coordinate space of click events). */
  width: z.number(),
  height: z.number(),
  scaleFactor: z.number(),
  /** Top-left of the display in global screen coordinates. */
  x: z.number(),
  y: z.number(),
});
export type DisplayInfo = z.infer<typeof DisplayInfo>;

export const MediaInfo = z.object({
  file: z.string(),
  durationSec: z.number().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  fps: z.number().nullable(),
  /** Date.now() at the MediaRecorder start event; null for imports. */
  mediaStartedAt: z.number().nullable(),
  hasAudio: z.boolean(),
});
export type MediaInfo = z.infer<typeof MediaInfo>;

export const AudioLayout = z.enum(['stereo-me-them', 'mixed', 'none']);
export type AudioLayout = z.infer<typeof AudioLayout>;

export const CaptureOptions = z.object({
  microphone: z.boolean(),
  systemAudio: z.boolean(),
  clicks: z.boolean(),
  controls: z.boolean(),
  fieldText: z.boolean(),
});
export type CaptureOptions = z.infer<typeof CaptureOptions>;

export const RecordingStatus = z.enum(['recording', 'interrupted', 'recorded', 'processing', 'processed', 'failed', 'cancelled']);
export type RecordingStatus = z.infer<typeof RecordingStatus>;

export const RunSummary = z.object({
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  /** One logical job across retries. Older summaries describe a single attempt. */
  resume: z.object({
    attempts: z.number().int().positive(),
    newCalls: z.number().int().nonnegative(),
    stage: z.enum(STAGES).nullable(),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    blocked: z.enum(STAGES).nullable(),
    frameLimit: z.number(),
  }).nullable().default(null),
  calls: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedCalls: z.number(),
  seconds: z.number(),
  error: z.string().nullable(),
  fix: z.string().nullable(),
});
export type RunSummary = z.infer<typeof RunSummary>;

export const Session = z.object({
  schema: z.literal(SESSION_SCHEMA),
  id: z.string(),
  title: z.string(),
  /** "What is this about?" — free text from the person who recorded. */
  notes: z.string(),
  createdAt: z.string(),
  /** When what it shows happened, if that isn't createdAt: an imported video's own date. Orders what projects learn. */
  recordedAt: z.string().nullable().default(null),
  /** live = a screen or window; import = a video file; link = a web page played and recorded in Lrny's player. */
  source: z.enum(['live', 'import', 'link']),
  /** Where a link recording came from. Kept on this computer only: links can carry sharing tokens. */
  link: z.object({ url: z.string(), pageTitle: z.string().nullable() }).nullable().default(null),
  /** The project (slug) this recording is filed under; its decisions and facts merge into that project's knowledge. */
  project: z.string().nullable().default(null),
  display: DisplayInfo.nullable(),
  media: MediaInfo,
  audioLayout: AudioLayout,
  /** Long, quiet and unchanged ending observed locally. Never a destructive trim point. */
  idleEnding: z.object({ seconds: z.number().int().nonnegative(), autoStopped: z.boolean() }).nullable().default(null),
  // A track header alone says nothing about its samples. null = older session or still recording.
  audioCheck: z.enum(['off', 'missing', 'unverified', 'quiet', 'signal']).nullable().default(null),
  participants: z.array(Participant),
  /** Relative path of an imported transcript (transcript.vtt / .srt), if any. */
  transcript: z.string().nullable(),
  capture: CaptureOptions.nullable(),
  meetingConsent: z.boolean(),
  status: RecordingStatus,
  warnings: z.array(z.string()),
  workflows: z.array(z.string()),
  lastRun: RunSummary.nullable(),
});
export type Session = z.infer<typeof Session>;

// ---------------------------------------------------------------------------
// Recording: timeline.jsonl (t = seconds on the video clock) and timeline.raw.jsonl (at = epoch ms)
// ---------------------------------------------------------------------------

export const Control = z.object({
  role: z.string().nullable(),
  name: z.string().nullable(),
  /** Field text: only when enabled, first 200 characters, never from password fields. */
  value: z.string().nullable(),
});
export type Control = z.infer<typeof Control>;

const At = { t: z.number() };

export const ClickEvent = z.object({
  type: z.literal('click'),
  ...At,
  id: z.string(),
  button: z.enum(['left', 'right', 'middle']),
  /** Global screen coordinates in points. */
  x: z.number(),
  y: z.number(),
  /** Position normalised to the recorded display, 0..1. */
  nx: z.number(),
  ny: z.number(),
  count: z.number(),
  app: z.string().nullable(),
  window: z.string().nullable(),
  url: z.string().nullable(),
  control: Control.nullable(),
});
export type ClickEvent = z.infer<typeof ClickEvent>;

export const FocusEvent = z.object({
  type: z.literal('focus'),
  ...At,
  app: z.string().nullable(),
  title: z.string().nullable(),
  url: z.string().nullable(),
});
export type FocusEvent = z.infer<typeof FocusEvent>;

export const KeyEvent = z.object({
  type: z.literal('key'),
  ...At,
  /** A shortcut such as "Cmd+S"; only recorded while Cmd/Ctrl/Alt/Win is held. */
  combo: z.string(),
  app: z.string().nullable(),
});
export type KeyEvent = z.infer<typeof KeyEvent>;

export const TypingEvent = z.object({
  type: z.literal('typing'),
  ...At,
  /** Characters typed in this burst. The characters themselves are never recorded. */
  chars: z.number(),
  durationSec: z.number(),
  app: z.string().nullable(),
});
export type TypingEvent = z.infer<typeof TypingEvent>;

export const ScrollEvent = z.object({
  type: z.literal('scroll'),
  ...At,
  x: z.number(),
  y: z.number(),
  dx: z.number(),
  dy: z.number(),
  app: z.string().nullable(),
});
export type ScrollEvent = z.infer<typeof ScrollEvent>;

export const MarkerEvent = z.object({
  type: z.literal('marker'),
  ...At,
  label: z.string().nullable(),
});
export type MarkerEvent = z.infer<typeof MarkerEvent>;

export const TimelineEvent = z.discriminatedUnion('type', [ClickEvent, FocusEvent, KeyEvent, TypingEvent, ScrollEvent, MarkerEvent]);
export type TimelineEvent = z.infer<typeof TimelineEvent>;
export type TimelineEventType = TimelineEvent['type'];

/** timeline.raw.jsonl: the same events with epoch milliseconds instead of video time; appended live, survives a crash. */
export type RawTimelineEvent = DistributiveOmit<TimelineEvent, 't'> & { at: number };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// ---------------------------------------------------------------------------
// Intermediate pipeline data (.vl/)
// ---------------------------------------------------------------------------

export const TranscriptSegment = z.object({
  start: z.number(),
  end: z.number(),
  speaker: z.string().nullable(),
  channel: z.enum(['left', 'right', 'mixed']).nullable(),
  text: z.string(),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegment>;

export const Transcript = z.object({
  source: z.enum(['imported', 'asr', 'none']),
  model: z.string().nullable(),
  segments: z.array(TranscriptSegment),
});
export type Transcript = z.infer<typeof Transcript>;

/** Transcript-only meeting processing. Evidence indexes refer to one immutable transcript revision. */
const MeetingWords = z.string().trim().max(3000);
export const MeetingSuggestion = z.object({
  kind: z.enum(['procedure', 'knowledge', 'automation', 'action']),
  title: z.string().trim().max(160),
  context: MeetingWords,
  lines: z.array(MeetingWords).max(40),
  check: MeetingWords,
  decision: z.object({ condition: MeetingWords, yes: MeetingWords, no: MeetingWords }).nullable().default(null),
  question: MeetingWords.nullable().default(null),
  cues: z.array(z.number().int().nonnegative()).min(1).max(80),
});
export type MeetingSuggestion = z.infer<typeof MeetingSuggestion>;
export const MeetingItem = MeetingSuggestion.extend({
  id: z.uuid(),
  answer: MeetingWords,
  savedTo: z.string().nullable().default(null),
});
export type MeetingItem = z.infer<typeof MeetingItem>;
export const MeetingReview = z.object({
  id: z.uuid(), title: z.string().max(250), createdAt: z.string(), version: z.number().int().positive(),
  revision: z.string().regex(/^[a-f0-9]{64}$/), transcript: Transcript, items: z.array(MeetingItem),
  setAside: z.array(z.uuid()).nullable().default(null),
});
export type MeetingReview = z.infer<typeof MeetingReview>;


export const KeyframeKind = z.enum(['before', 'after', 'change', 'coverage', 'open']);
export type KeyframeKind = z.infer<typeof KeyframeKind>;

export const Keyframe = z.object({
  id: z.string(),
  t: z.number(),
  kind: KeyframeKind,
  clickId: z.string().nullable(),
  /** Strength of the visual change that selected this frame (0 for click/coverage frames). */
  score: z.number(),
});
export type Keyframe = z.infer<typeof Keyframe>;

export const FrameInfo = Keyframe.extend({
  /** Relative to the recording's .vl folder, e.g. "frames/f012.jpg". */
  file: z.string(),
  zoomFile: z.string().nullable(),
  /** App and window in focus at this moment (for after frames: not necessarily the app that was clicked). */
  app: z.string().nullable(),
  window: z.string().nullable(),
  click: z.object({ x: z.number(), y: z.number(), nx: z.number(), ny: z.number(), label: z.string().nullable() }).nullable(),
});
export type FrameInfo = z.infer<typeof FrameInfo>;

// ---------------------------------------------------------------------------
// Model outputs (portable subset)
// ---------------------------------------------------------------------------

export const FramePerception = z.object({
  frameId: z.string(),
  app: z.string().nullable(),
  screen: z.string().nullable(),
  target: z.object({ label: z.string().nullable(), role: z.string().nullable(), location: z.string().nullable() }).nullable(),
  changed: z.string().nullable(),
  texts: z.array(z.string()),
  alerts: z.array(z.string()),
  summary: z.string(),
});
export type FramePerception = z.infer<typeof FramePerception>;

export const PerceiveResult = z.object({ frames: z.array(FramePerception) });
export type PerceiveResult = z.infer<typeof PerceiveResult>;

export const SegTask = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string(),
  trigger: z.string().nullable(),
  start: z.number(),
  end: z.number(),
  mode: z.enum(['shown', 'described', 'mixed']),
});
export type SegTask = z.infer<typeof SegTask>;

export const SegQA = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string().nullable(),
  asker: z.string().nullable(),
  answerer: z.string().nullable(),
  t: z.number(),
  answerT: z.number().nullable(),
  taskId: z.string().nullable(),
});
export type SegQA = z.infer<typeof SegQA>;

export const SegmentResult = z.object({ tasks: z.array(SegTask), qa: z.array(SegQA) });
export type SegmentResult = z.infer<typeof SegmentResult>;

export const EvidenceKind = z.enum(['click', 'screen', 'speech', 'qa']);
export type EvidenceKind = z.infer<typeof EvidenceKind>;
export const Grade = z.enum(['high', 'medium', 'low']);
export type Grade = z.infer<typeof Grade>;

export const DraftEvidence = z.object({
  kind: EvidenceKind,
  grade: Grade,
  t: z.number().nullable(),
  frameId: z.string().nullable(),
  clickId: z.string().nullable(),
  qaId: z.string().nullable(),
  quote: z.string().nullable(),
});
export type DraftEvidence = z.infer<typeof DraftEvidence>;

export const NodeType = z.enum(['start', 'action', 'check', 'decision', 'end']);
export type NodeType = z.infer<typeof NodeType>;
export const ActionKind = z.enum(['click', 'double_click', 'right_click', 'type', 'key', 'select', 'scroll', 'open', 'navigate', 'wait', 'read', 'other']);
export type ActionKind = z.infer<typeof ActionKind>;

export const AccessOperation = z.enum(['read', 'write', 'send', 'execute', 'unknown']);
export const ServiceUse = z.object({
  tool: z.string().nullable().default(null),
  service: z.string().nullable(),
  component: z.string().nullable(),
  scope: z.string().nullable(),
  operations: z.array(AccessOperation),
});
export type ServiceUse = z.infer<typeof ServiceUse>;
export const RecordedSurface = z.object({ kind: z.enum(['origin', 'app']), value: z.string() });
export type RecordedSurface = z.infer<typeof RecordedSurface>;

export const DraftNode = z.object({
  id: z.string(),
  type: NodeType,
  title: z.string(),
  detail: z.string().nullable(),
  app: z.string().nullable(),
  screen: z.string().nullable(),
  targetLabel: z.string().nullable(),
  targetRole: z.string().nullable(),
  action: ActionKind.nullable(),
  value: z.string().nullable(),
  example: z.string().nullable(),
  why: z.string().nullable(),
  expect: z.string().nullable(),
  question: z.string().nullable(),
  serviceUse: ServiceUse.nullable().default(null),
  evidence: z.array(DraftEvidence),
});
export type DraftNode = z.infer<typeof DraftNode>;

export const DraftEdge = z.object({ from: z.string(), to: z.string(), label: z.string().nullable() });
export type DraftEdge = z.infer<typeof DraftEdge>;

export const KnowledgeKind = z.enum(['qa', 'tip', 'warning', 'fact']);
export type KnowledgeKind = z.infer<typeof KnowledgeKind>;

export const DraftKnowledge = z.object({
  id: z.string(),
  kind: KnowledgeKind,
  text: z.string(),
  question: z.string().nullable(),
  answer: z.string().nullable(),
  asker: z.string().nullable(),
  answerer: z.string().nullable(),
  t: z.number().nullable(),
  qaId: z.string().nullable(),
  nodeIds: z.array(z.string()),
  quote: z.string().nullable(),
});
export type DraftKnowledge = z.infer<typeof DraftKnowledge>;

export const DraftParameter = z.object({ name: z.string(), description: z.string(), examples: z.array(z.string()) });
export type DraftParameter = z.infer<typeof DraftParameter>;

export const DraftWorkflow = z.object({
  title: z.string(),
  summary: z.string(),
  goal: z.string(),
  whenToUse: z.array(z.string()),
  apps: z.array(z.string()),
  parameters: z.array(DraftParameter),
  rules: z.array(z.string()),
  nodes: z.array(DraftNode),
  edges: z.array(DraftEdge),
  knowledge: z.array(DraftKnowledge),
});
export type DraftWorkflow = z.infer<typeof DraftWorkflow>;

export const VerifyChange = z.object({ nodeId: z.string().nullable(), change: z.string(), reason: z.string() });
export type VerifyChange = z.infer<typeof VerifyChange>;

export const VerifyResult = z.object({ workflow: DraftWorkflow, changes: z.array(VerifyChange) });
export type VerifyResult = z.infer<typeof VerifyResult>;

/** Merge: the model only aligns nodes of the new draft to the existing workflow; code does the merge. */
export const AlignResult = z.object({
  sameTask: z.boolean(),
  pairs: z.array(z.object({ newId: z.string(), existingId: z.string().nullable() })),
});
export type AlignResult = z.infer<typeof AlignResult>;

// ---------------------------------------------------------------------------
// workflow.json — the source of truth of a workflow pack
// ---------------------------------------------------------------------------

export const Evidence = DraftEvidence.extend({ recordingId: z.string().nullable() });
export type Evidence = z.infer<typeof Evidence>;

export const WorkflowNode = z.object({
  id: z.string(),
  type: NodeType,
  /** An instruction for next time ("Click **Save**"), never a description of the recording. */
  title: z.string(),
  detail: z.string().nullable(),
  app: z.string().nullable(),
  screen: z.string().nullable(),
  target: z.object({ label: z.string().nullable(), role: z.string().nullable() }).nullable(),
  action: ActionKind.nullable(),
  /** May contain {{parameters}}. */
  value: z.string().nullable(),
  /** The concrete value seen in the recording (one concrete trajectory). */
  example: z.string().nullable(),
  why: z.string().nullable(),
  expect: z.string().nullable(),
  /** For decisions: what is being decided. */
  question: z.string().nullable(),
  serviceUse: ServiceUse.nullable().default(null),
  surfaces: z.array(RecordedSurface).nullable().default(null),
  serviceAlternatives: z.array(ServiceUse).nullable().default(null),
  evidence: z.array(Evidence),
  /** 1 - Π(1 - w·c) over the evidence; 1 when a person confirmed the step. */
  confidence: z.number(),
  /** How many recordings demonstrate this step. */
  support: z.number(),
  confirmed: z.boolean(),
});
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export const WorkflowEdge = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  /** Required (non-empty) on every edge leaving a decision. */
  label: z.string().nullable(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdge>;

export const Knowledge = DraftKnowledge.omit({ qaId: true }).extend({ recordingId: z.string().nullable() });
export type Knowledge = z.infer<typeof Knowledge>;

export const Parameter = DraftParameter;
export type Parameter = DraftParameter;

export const WorkflowSource = z.object({
  recordingId: z.string(),
  title: z.string(),
  taskId: z.string(),
  start: z.number(),
  end: z.number(),
  mode: z.enum(['shown', 'described', 'mixed']),
});
export type WorkflowSource = z.infer<typeof WorkflowSource>;

export const Workflow = z.object({
  schema: z.literal(WORKFLOW_SCHEMA),
  slug: z.string(),
  title: z.string(),
  summary: z.string(),
  goal: z.string(),
  whenToUse: z.array(z.string()),
  status: z.enum(['draft', 'approved']),
  version: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  approvedAt: z.string().nullable(),
  apps: z.array(z.string()),
  parameters: z.array(Parameter),
  rules: z.array(z.string()),
  nodes: z.array(WorkflowNode),
  edges: z.array(WorkflowEdge),
  knowledge: z.array(Knowledge),
  sources: z.array(WorkflowSource),
});
export type Workflow = z.infer<typeof Workflow>;

// ---------------------------------------------------------------------------
// Meeting notes: recordings/<id>/notes.json — what was decided, who does what, what was stated
// ---------------------------------------------------------------------------

export const NoteDecision = z.object({
  id: z.string(),
  text: z.string(),
  madeBy: z.string().nullable(),
  t: z.number().nullable(),
  quote: z.string().nullable(),
  taskId: z.string().nullable(),
});
export type NoteDecision = z.infer<typeof NoteDecision>;

export const NoteAction = z.object({
  id: z.string(),
  text: z.string(),
  owner: z.string().nullable(),
  /** As said ("by Friday", "next sprint"); never invented. */
  due: z.string().nullable(),
  t: z.number().nullable(),
  quote: z.string().nullable(),
  taskId: z.string().nullable(),
});
export type NoteAction = z.infer<typeof NoteAction>;

export const NoteFactKind = z.enum(['fact', 'rule', 'risk']);
export type NoteFactKind = z.infer<typeof NoteFactKind>;

export const NoteFact = z.object({
  id: z.string(),
  kind: NoteFactKind,
  text: z.string(),
  speaker: z.string().nullable(),
  t: z.number().nullable(),
  quote: z.string().nullable(),
  taskId: z.string().nullable(),
});
export type NoteFact = z.infer<typeof NoteFact>;

/** Model output of the notes stage (portable subset). */
export const NotesResult = z.object({
  summary: z.string(),
  topics: z.array(z.string()),
  decisions: z.array(NoteDecision),
  actions: z.array(NoteAction),
  facts: z.array(NoteFact),
});
export type NotesResult = z.infer<typeof NotesResult>;

/** Who spoke, from the transcript (code, not a model). */
export const SpeakerStat = z.object({ name: z.string(), seconds: z.number(), turns: z.number(), firstT: z.number() });
export type SpeakerStat = z.infer<typeof SpeakerStat>;

export const MeetingNotes = NotesResult.extend({
  schema: z.literal(NOTES_SCHEMA),
  recordingId: z.string(),
  createdAt: z.string(),
  people: z.array(SpeakerStat),
  /** Every question asked in the recording, answered or not. */
  qa: z.array(SegQA),
  workflows: z.array(z.string()),
});
export type MeetingNotes = z.infer<typeof MeetingNotes>;

// ---------------------------------------------------------------------------
// Projects: projects/<slug>/project.json — a living knowledge base merged from many recordings
// ---------------------------------------------------------------------------

export const FactKind = z.enum(['decision', 'action', 'fact', 'rule', 'risk', 'qa']);
export type FactKind = z.infer<typeof FactKind>;

/** The moment a fact was said or shown. */
export const LearningStep = z.object({
  workflow: z.string().min(1).max(128),
  version: z.number().int().positive(),
  node: z.string().min(1).max(160),
});
export type LearningStep = z.infer<typeof LearningStep>;

export const FactSource = z.object({
  learning: z.object({
    kind: z.enum(['document', 'run']),
    step: LearningStep.nullable().default(null),
    /** Local corroboration supplied by the reviewer or agent. Never published as a quote. */
    observation: z.string().max(600).nullable().default(null),
  }).nullable().default(null),
  recordingId: z.string(),
  recordingTitle: z.string(),
  /** When the recording was made (ISO). */
  recordedAt: z.string(),
  t: z.number().nullable(),
  speaker: z.string().nullable(),
  quote: z.string().nullable(),
});
export type FactSource = z.infer<typeof FactSource>;

export const FactVersion = z.object({
  /** When a person approved this wording. Older project files may have no record. */
  approvedAt: z.string().nullable().default(null),
  version: z.number(),
  text: z.string(),
  owner: z.string().nullable(),
  due: z.string().nullable(),
  at: z.string(),
  /** The recording that brought this version; null for a person's edit. */
  recordingId: z.string().nullable(),
  change: z.enum(['created', 'updated', 'edited']),
  note: z.string().nullable(),
});
export type FactVersion = z.infer<typeof FactVersion>;

export const FactFlag = z.object({
  /** contradicts = another fact says otherwise (factId); changed = a later recording revised this fact. */
  kind: z.enum(['contradicts', 'changed']),
  factId: z.string().nullable(),
  recordingId: z.string().nullable(),
  note: z.string(),
  at: z.string(),
});
export type FactFlag = z.infer<typeof FactFlag>;

export const Fact = z.object({
  id: z.string(),
  kind: FactKind,
  /** The statement; for Q&A, the answer. */
  text: z.string(),
  question: z.string().nullable(),
  owner: z.string().nullable(),
  due: z.string().nullable(),
  /** Agents get approved facts only (unless they ask for drafts, which are labelled). */
  status: z.enum(['draft', 'approved', 'rejected']),
  version: z.number(),
  history: z.array(FactVersion),
  sources: z.array(FactSource),
  /** Open flags a person must resolve; cleared by review. */
  flags: z.array(FactFlag),
  createdAt: z.string(),
  updatedAt: z.string(),
  approvedAt: z.string().nullable(),
});
export type Fact = z.infer<typeof Fact>;

export const Project = z.object({
  schema: z.literal(PROJECT_SCHEMA),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  facts: z.array(Fact),
  /** Recordings whose notes were merged, with a key of those notes (a reprocessed recording merges again). */
  merged: z.array(z.object({ recordingId: z.string(), key: z.string(), at: z.string() })),
});
export type Project = z.infer<typeof Project>;

/** Reconcile (model output): how each new item relates to the project's existing facts. Code applies it. */
export const ReconcileResult = z.object({
  pairs: z.array(
    z.object({
      newId: z.string(),
      existingId: z.string().nullable(),
      relation: z.enum(['same', 'updates', 'contradicts', 'new']),
      note: z.string().nullable(),
    }),
  ),
});
export type ReconcileResult = z.infer<typeof ReconcileResult>;

// ---------------------------------------------------------------------------
// Automation: workflows/<slug>/automation.json — what an agent needs to run the workflow without the UI
// ---------------------------------------------------------------------------

/**
 * Something the workflow doesn't say, as a question for its owner. `assumption` is what the agent would go on if
 * nobody answers (null = it would not guess: stop and ask), `confidence` how likely that is right, 0–1.
 * Both default to null so files written before they existed still read.
 */
export const Gap = z.object({
  question: z.string(),
  nodeId: z.string().nullable(),
  why: z.string(),
  assumption: z.string().nullable().default(null),
  confidence: z.number().nullable().default(null),
});
export type Gap = z.infer<typeof Gap>;

export const AutomationMode = z.enum(['api', 'cli', 'mcp', 'ui', 'human']);
export type AutomationMode = z.infer<typeof AutomationMode>;

export const BriefResult = z.object({
  summary: z.string(),
  trigger: z.object({ kind: z.enum(['event', 'schedule', 'request', 'unknown']), description: z.string(), signals: z.array(z.string()) }),
  inputs: z.array(z.object({ name: z.string(), description: z.string(), source: z.string().nullable(), example: z.string().nullable() })),
  outputs: z.array(z.object({ name: z.string(), description: z.string(), destination: z.string().nullable() })),
  systems: z.array(
    z.object({
      name: z.string(),
      usedFor: z.string(),
      access: z.enum(['api', 'cli', 'mcp', 'ui', 'unknown']),
      /** e.g. "GitHub REST: POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun" — a suggestion to check, never verified. */
      suggestion: z.string().nullable(),
    }),
  ),
  /** One entry per action/check/decision node: how an agent does it, and how it confirms it worked. */
  steps: z.array(z.object({ nodeId: z.string(), mode: AutomationMode, how: z.string(), verify: z.string().nullable() })),
  rules: z.array(z.string()),
  exceptions: z.array(z.object({ condition: z.string(), check: z.string(), handling: z.string() })),
  askHuman: z.array(z.object({ when: z.string(), why: z.string(), nodeId: z.string().nullable() })),
  gaps: z.array(Gap),
});
export type BriefResult = z.infer<typeof BriefResult>;

/** A rehearsal on paper: an agent walks the workflow with example inputs and reports where it would get stuck. */
export const DryRunResult = z.object({
  scenario: z.string(),
  inputs: z.array(z.object({ name: z.string(), value: z.string() })),
  /** For an unclear step: what the agent would assume in order to go on, and how sure it is (0–1). */
  walkthrough: z.array(
    z.object({
      nodeId: z.string(),
      outcome: z.enum(['ready', 'unclear', 'blocked']),
      note: z.string(),
      assumption: z.string().nullable().default(null),
      confidence: z.number().nullable().default(null),
    }),
  ),
  verdict: z.enum(['ready', 'needs-answers', 'not-ready']),
  gaps: z.array(Gap),
});
export type DryRunResult = z.infer<typeof DryRunResult>;

export const Automation = z.object({
  schema: z.literal(AUTOMATION_SCHEMA),
  slug: z.string(),
  /** The workflow version the brief was written for; an edited workflow needs a new brief. */
  workflowVersion: z.number(),
  createdAt: z.string(),
  engine: z.string().nullable(),
  brief: BriefResult,
  dryRun: DryRunResult.nullable(),
});
export type Automation = z.infer<typeof Automation>;

// ---------------------------------------------------------------------------
// Questions for the recording's owner: workflows/<slug>/questions.jsonl (append-only, so the app, the CLI and
// agents over MCP can all add to it safely)
// ---------------------------------------------------------------------------

export const QuestionSource = z.enum(['dry-run', 'agent', 'reviewer']);
export type QuestionSource = z.infer<typeof QuestionSource>;

export const QuestionEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('asked'),
    id: z.string(),
    at: z.string(),
    question: z.string(),
    nodeId: z.string().nullable(),
    why: z.string().nullable(),
    source: QuestionSource,
    /** The agent or person who asked. */
    by: z.string().nullable(),
    /** What the asker goes on until someone answers, and how sure it is (0–1). Null on older lines. */
    assumption: z.string().nullable().default(null),
    confidence: z.number().nullable().default(null),
  }),
  z.object({ type: z.literal('answered'), id: z.string(), at: z.string(), answer: z.string(), by: z.string().nullable() }),
  z.object({ type: z.literal('dismissed'), id: z.string(), at: z.string() }),
]);
export type QuestionEvent = z.infer<typeof QuestionEvent>;

export interface OwnerQuestion {
  id: string;
  question: string;
  nodeId: string | null;
  why: string | null;
  source: QuestionSource;
  by: string | null;
  /** What the asker assumes until this is answered ("if nobody answers, I'll …"), and how sure it is, 0–1. */
  assumption: string | null;
  confidence: number | null;
  askedAt: string;
  status: 'open' | 'answered' | 'dismissed';
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
}


// ---------------------------------------------------------------------------
// Settings and processing runs
// ---------------------------------------------------------------------------

export const ProviderId = z.enum(['claude-code', 'codex', 'anthropic', 'openai', 'handoff', 'fake']);
export type ProviderId = z.infer<typeof ProviderId>;

export const EngineConfig = z.object({
  provider: ProviderId,
  model: z.string().nullable(),
  /** OpenAI-compatible endpoints only (OpenAI, NVIDIA NIM, Ollama, LM Studio, vLLM). */
  baseUrl: z.string().nullable(),
  /** Name of the environment variable that carries the API key for this run. */
  apiKeyEnv: z.string().nullable(),
  /** Hand-off engine only. */
  handoffDir: z.string().nullable(),
  /** Explicit path to the CLI binary (claude / codex); null = discover. */
  binary: z.string().nullable(),
});
export type EngineConfig = z.infer<typeof EngineConfig>;

export const InstallTarget = z.enum(['claude', 'codex', 'agents']);
export type InstallTarget = z.infer<typeof InstallTarget>;

export const Settings = z.object({
  schema: z.literal('visuallearner/settings@1'),
  library: z.string().nullable(),
  engines: z.object({ perception: EngineConfig, reasoning: EngineConfig }),
  /** "Keep everything on this computer": only local engines (Ollama / LM Studio / vLLM on localhost, hand-off). */
  localOnly: z.boolean(),
  maxFrames: z.number(),
  autoInstall: z.array(InstallTarget),
  capture: CaptureOptions,
  speechModel: z.string(),
  speakerSeparation: z.object({ count: z.number().int().min(2).max(8).nullable() }).nullable().default(null),
  speechServer: z.object({ url: z.string().max(128), model: z.string().max(160) }).nullable().default(null),
  /** Show the small always-on-top controls while a window or a link is being recorded. */
  recordingPill: z.boolean().default(true),
  /** The person's name, recorded as who answered a question or confirmed an assumption. Null: the computer's user name. */
  ownerName: z.string().nullable().default(null),
});
export type Settings = z.infer<typeof Settings>;

export const RunConfig = z.object({
  recordingDir: z.string(),
  library: z.string(),
  engines: z.object({ perception: EngineConfig, reasoning: EngineConfig }),
  maxFrames: z.number(),
  install: z.array(InstallTarget),
  /** Merge into these existing workflow slugs when the task matches; empty = create new workflows. */
  mergeInto: z.array(z.string()),
  speechModel: z.string(),
  modelsDir: z.string(),
  /** Ignore cached results for these stages. */
  fresh: z.array(z.string()),
});
export type RunConfig = z.infer<typeof RunConfig>;

/** JSON-lines progress printed by `visuallearner process --json`. */
export type ProgressEvent =
  | { type: 'stage'; stage: StageName; status: 'start' | 'done' | 'cached' | 'skipped' | 'failed'; seconds?: number; detail?: string }
  | { type: 'progress'; stage: StageName; done: number; total: number; message?: string }
  | { type: 'warning'; stage?: StageName; message: string; fix?: string }
  | { type: 'usage'; calls: number; cachedCalls: number; inputTokens: number; outputTokens: number }
  | { type: 'result'; workflows: string[]; summary: RunSummary }
  | { type: 'error'; stage?: StageName; message: string; fix: string | null; summary?: RunSummary }
  | { type: 'log'; message: string };

