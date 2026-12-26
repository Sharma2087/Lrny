// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { desktopSpot, isPlacement, readerLayout, readReaderPreferences, type ReaderPlacement, type ReaderRect } from '../shared/reader-placement.ts';
import type { PrompterScript } from '../shared/teleprompter.ts';

// Realistic in-memory data for the browser preview: the "Triage a failed build" recording and workflow (the fixture's
// Teamspace/BuildBoard task, with Alex's timeout question answered by Maya), an approved deploy workflow, a workflow
// produced by the recording that processes live in the preview, and generated frames. Also the "Build reliability"
// project (facts in every state), meeting notes, automation briefs with dry runs, and questions for the owner.
import { LOW_CONFIDENCE, blankNode, confidenceOf } from '../core/graph.ts';
import { AUTOMATION_SCHEMA, NOTES_SCHEMA, PROJECT_SCHEMA, WORKFLOW_SCHEMA } from '../core/constants.ts';
import type { Automation, Evidence, Fact, FactSource, Knowledge, MeetingNotes, OwnerQuestion, Project, Session, Workflow, WorkflowEdge, WorkflowNode } from '../core/schemas.ts';
import type { WorkflowFile, SpeechModelInfo } from '../shared/api.ts';
import { plainTitle } from './format.ts';
import { buildboard, desktop, frame, teamspace, terminal, thumbnail, zoom, TAB_X, type Click } from './mock-screens.ts';

import { workspaceStarters, workspaceStarterPrompt } from '../shared/project-scope.ts';
import type { ProjectDetail } from '../shared/api.ts';

// The browser preview has no window compositor. Exercise the same opaque fallback as older PCs.
export const previewGlass = (enabled: boolean) => enabled ? 'frosted' : 'solid';

export function previewStarter(detail: ProjectDetail, folder: string, path: string, syncedAt: string) {
  const link = detail.agentFolders.find(l => l.path === folder && l.syncedAt === syncedAt);
  const choice = link && workspaceStarters(link, detail.project.slug, detail.workflows).flatMap(r => r.choices).find(c => (c.workflow ?? c.knowledge) === path);
  if (!choice) throw new Error('The selected skill changed. Choose Sync now and check the folder.');
  return workspaceStarterPrompt(choice);
}

export const speechPreview = (): SpeechModelInfo[] => [
  { id: 'parakeet-tdt-0.6b-v3-int8', kind: 'asr', name: 'Parakeet TDT 0.6B v3 (int8)', description: 'NVIDIA speech recognition for 25 European languages.', sizeBytes: 672287000, diskBytes: 672287000 },
  { id: 'cohere-transcribe-2.0-nano', kind: 'asr', name: 'Cohere Transcribe 2 Nano', description: 'Compact 450M model for everyday calls. Auto-detects 14 languages.', sizeBytes: 285506233, diskBytes: 492000000 },
  { id: 'cohere-transcribe-2.0', kind: 'asr', name: 'Cohere Transcribe 2', description: 'Larger 2B model for detailed transcripts. Auto-detects 14 languages.', sizeBytes: 2297381481, diskBytes: 3466000000 },
  { id: 'speakers-pyannote-titanet-v1', kind: 'speakers', name: 'Separate speakers', description: 'Group voices within a recording. No voice profiles are saved.', sizeBytes: 46250196, diskBytes: 46250196 },
  { id: 'silero-vad', kind: 'vad', name: 'Silero VAD', description: 'Detects speech.', sizeBytes: 1807522, diskBytes: 1807522 },
].map(m => ({ ...m, kind: m.kind as SpeechModelInfo['kind'], installed: m.kind === 'vad', receivedBytes: m.kind === 'vad' ? m.sizeBytes : 0, downloading: false, error: null }));

export const LIBRARY = '/Users/maya/Documents/VisualLearner';

const day = (offsetDays: number, h: number, m: number) => {
  const d = new Date();
  d.setDate(d.getDate() - offsetDays);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

type Ev = Omit<Evidence, 'recordingId' | 'frameId' | 'clickId' | 'qaId' | 'quote' | 't'> & Partial<Evidence>;

function evidence(recordingId: string, list: Ev[]): Evidence[] {
  return list.map((e) => ({ t: null, frameId: null, clickId: null, qaId: null, quote: null, ...e, recordingId }));
}

function step(id: string, type: WorkflowNode['type'], title: string, fields: Partial<WorkflowNode> = {}): WorkflowNode {
  const n: WorkflowNode = { ...blankNode(id, type, title), ...fields };
  n.confidence = type === 'start' || type === 'end' || n.confirmed ? 1 : confidenceOf(n.evidence);
  return n;
}

function edges(list: [string, string, string?][]): WorkflowEdge[] {
  return list.map(([from, to, label], i) => ({ id: `e${i + 1}`, from, to, label: label ?? null }));
}

export const REVIEW_SAMPLE: import('../core/schemas.ts').MeetingReview = {
  id: '4ec8e03f-0265-4919-8b03-ec0551a60b47', title: 'Returns operations handover', version: 1, revision: '3'.repeat(64),
  setAside:null, createdAt: '2026-11-26T16:00:00Z', transcript: {source:'imported',model:null,segments:[
    {start:12,end:19,speaker:'Sam',channel:null,text:'Today we are walking through a return with a payment exception.'},
    {start:728,end:751,speaker:'Sam',channel:null,text:'Open the return, locate the original payment and compare its reference with the receipt.'},
    {start:765,end:781,speaker:'Alex',channel:null,text:'If the references differ, stop. The returns lead reviews the exception.'},
    {start:1480,end:1504,speaker:'Alex',channel:null,text:'The approval limit might have changed. We need the regional policy owner to confirm it.'},
    {start:2380,end:2401,speaker:'Sam',channel:null,text:'We could automatically collect the payment reference in a future version.'},
    {start:3540,end:3600,speaker:'Lee',channel:null,text:'I will send the supplier spreadsheet on Friday.'}
  ]}, items:[
    {id:'d3713394-fa3f-48ed-a186-0f88bc16b9fd', kind:'procedure',title:'Check a return against its original payment',context:'Use when a return needs payment verification.',lines:['Open the return and locate the original payment.','Compare the payment reference with the receipt.','Stop on a mismatch and ask the returns lead.'],decision:{condition:'Do the references match?',yes:'Continue the return review.',no:'Stop and ask the returns lead.'},check:'The original payment and receipt have the same reference.',question:'Who approves an exception during a policy change?',answer:'',cues:[1,2,3],savedTo:null},
    {id:'8d36e920-9b15-420b-9107-d5ba69aba600',kind:'automation',title:'Collect the original payment reference',context:'When an operator opens a return.',lines:['Propose a read-only lookup of the original reference.'],decision:null,check:'Compare against a sample receipt.',question:'Which system may supply this field?',answer:'',cues:[4],savedTo:null},
    {id:'d8ded506-53c0-4c0b-82a4-1a4ae64acdb6',kind:'action',title:'Send the supplier spreadsheet on Friday',context:'',lines:['Send the spreadsheet on Friday.'],decision:null,check:'',question:null,answer:'',cues:[5],savedTo:null}
  ]
};

export const MOCK_COMMAND_PATH = { darwin: '/Users/demo/bin/visuallearner', win32: 'C:\\Users\\demo\\bin\\visuallearner.cmd' };

function knowledge(recordingId: string, k: Partial<Knowledge> & Pick<Knowledge, 'id' | 'kind' | 'text'>): Knowledge {
  return { question: null, answer: null, asker: null, answerer: null, t: null, nodeIds: [], quote: null, recordingId, ...k };
}

// ---------------------------------------------------------------------------
// Triage a failed build
// ---------------------------------------------------------------------------

const TRIAGE = 'rec-triage';

const c = {
  alert: { x: 430, y: 299 },
  logs: { x: TAB_X.Logs + 16, y: 197 },
  settings: { x: TAB_X.Settings + 34, y: 197 },
  memory: { x: 220, y: 356 },
  save: { x: 88, y: 587 },
  rerun: { x: 1185, y: 125 },
  composer: { x: 600, y: 738 },
} satisfies Record<string, Click>;

interface FrameSpec {
  id: string;
  screen: () => string;
  click?: Click;
}

const TRIAGE_FRAMES: FrameSpec[] = [
  { id: 'f01', screen: () => teamspace(), click: c.alert },
  { id: 'f02', screen: () => buildboard({ tab: 'Summary' }) },
  { id: 'f03', screen: () => buildboard({ tab: 'Summary' }), click: c.logs },
  { id: 'f04', screen: () => buildboard({ tab: 'Logs' }) },
  { id: 'f05', screen: () => buildboard({ tab: 'Logs' }), click: c.settings },
  { id: 'f06', screen: () => buildboard({ tab: 'Settings' }) },
  { id: 'f07', screen: () => buildboard({ tab: 'Settings' }), click: c.memory },
  { id: 'f08', screen: () => buildboard({ tab: 'Settings', memory: '4096', focusMemory: true }) },
  { id: 'f09', screen: () => buildboard({ tab: 'Settings', memory: '4096' }), click: c.save },
  { id: 'f10', screen: () => buildboard({ tab: 'Settings', memory: '4096', saved: true }) },
  { id: 'f11', screen: () => buildboard({ tab: 'Summary', memory: '4096' }), click: c.rerun },
  { id: 'f12', screen: () => buildboard({ tab: 'Summary', memory: '4096', running: true }) },
  { id: 'f13', screen: () => buildboard({ tab: 'Tests' }) },
  { id: 'f15', screen: () => teamspace({ focusComposer: true }), click: c.composer },
  { id: 'f16', screen: () => teamspace({ focusComposer: true, composer: 'Raised the memory limit to 4096 MB and re-ran #482.' }) },
  { id: 'f17', screen: () => teamspace({ replied: true }) },
];

let triageFrameCache: Record<string, string> | null = null;

/** Frame URLs keyed by frameId and by "<recordingId>/<frameId>", with "-zoom" crops for click frames. */
export function triageFrames(): Record<string, string> {
  if (triageFrameCache) return triageFrameCache;
  const out: Record<string, string> = {};
  for (const f of TRIAGE_FRAMES) {
    const s = f.screen();
    out[f.id] = out[`${TRIAGE}/${f.id}`] = frame(s, f.click);
    if (f.click) out[`${f.id}-zoom`] = out[`${TRIAGE}/${f.id}-zoom`] = zoom(s, f.click);
  }
  triageFrameCache = out;
  return out;
}

export function triageWorkflow(): Workflow {
  const ev = (list: Ev[]) => evidence(TRIAGE, list);
  const nodes: WorkflowNode[] = [
    step('start', 'start', 'Start'),
    step('n1', 'action', 'Click **Open in BuildBoard** on the failed-build alert', {
      serviceUse: { service: 'Teamspace', tool: null, component: 'Build alerts', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://teamspace.example' }],
      app: 'Teamspace',
      screen: '#builds',
      target: { label: 'Open in BuildBoard', role: 'button' },
      action: 'click',
      why: 'The alert links straight to the failed run.',
      expect: 'BuildBoard opens run {{build_number}} with the status Failed.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 8.4, frameId: 'f01', clickId: 'c1' },
        { kind: 'screen', grade: 'high', t: 10.1, frameId: 'f02' },
        { kind: 'speech', grade: 'medium', t: 6.2, quote: 'I’ll open it from the alert in builds.' },
      ]),
    }),
    step('n2', 'action', 'Open the **Logs** tab', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job logs', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Run page',
      target: { label: 'Logs', role: 'tab' },
      action: 'click',
      expect: 'The job log shows how the job ended.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 18.2, frameId: 'f03', clickId: 'c2' },
        { kind: 'screen', grade: 'high', t: 19.6, frameId: 'f04' },
      ]),
    }),
    step('n3', 'check', 'Read how the job ended in the last lines of the log', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job logs', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Logs',
      detail: 'Look for `OOMKilled` or `Timed out`. If all you see is exit code 137, stop and check the cause with the job owner.',
      expect: 'The log ends with “Container exited: OOMKilled (exit code 137)”.',
      evidence: ev([
        { kind: 'screen', grade: 'high', t: 21.0, frameId: 'f04' },
        { kind: 'speech', grade: 'high', t: 22.4, quote: 'There — OOMKilled, exit code 137. It ran out of memory.' },
      ]),
    }),
    step('n4', 'decision', 'Check the failure reason', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job logs', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      question: 'What failure does the log confirm?',
      app: 'BuildBoard',
      evidence: ev([
        { kind: 'speech', grade: 'high', t: 65.3, quote: 'What if it’s not memory but a timeout?' },
        { kind: 'qa', grade: 'high', t: 69.0, qaId: 'q1' },
      ]),
    }),
    step('n5', 'action', 'Open the **Settings** tab', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job settings', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Run page',
      target: { label: 'Settings', role: 'tab' },
      action: 'click',
      expect: 'The Resources form opens.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 31.0, frameId: 'f05', clickId: 'c3' },
        { kind: 'screen', grade: 'high', t: 32.3, frameId: 'f06' },
      ]),
    }),
    step('n6', 'action', 'Set **Memory limit (MB)** to {{memory_limit}}', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job settings', scope: null, operations: ['write'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Settings · Resources',
      target: { label: 'Memory limit (MB)', role: 'text field' },
      action: 'type',
      value: '{{memory_limit}}',
      example: '4096',
      why: '4096 MB is enough for the integration suite.',
      expect: 'The field shows the new limit.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 36.5, frameId: 'f07', clickId: 'c4' },
        { kind: 'screen', grade: 'high', t: 41.0, frameId: 'f08' },
        { kind: 'speech', grade: 'high', t: 38.1, quote: 'Settings, memory limit — 4096 is enough for the integration suite.' },
      ]),
    }),
    step('n7', 'action', 'Click **Save**', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Job settings', scope: null, operations: ['write'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Settings · Resources',
      target: { label: 'Save', role: 'button' },
      action: 'click',
      expect: 'A “Saved” confirmation appears.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 44.2, frameId: 'f09', clickId: 'c5' },
        { kind: 'screen', grade: 'high', t: 45.3, frameId: 'f10' },
      ]),
    }),
    step('n8', 'action', 'Click **Re-run**', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Build attempts', scope: null, operations: ['execute'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Run page',
      target: { label: 'Re-run', role: 'button' },
      action: 'click',
      expect: 'The run restarts and its status changes to Running.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 50.1, frameId: 'f11', clickId: 'c6' },
        { kind: 'screen', grade: 'medium', t: 51.4, frameId: 'f12' },
        { kind: 'speech', grade: 'high', t: 49.0, quote: 'Save, and re-run.' },
      ]),
    }),
    step('n9', 'action', 'Open the **Tests** tab', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Test results', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Run page',
      target: { label: 'Tests', role: 'tab' },
      action: 'click',
      expect: 'The failing test is listed with its recent history.',
      evidence: ev([
        { kind: 'speech', grade: 'medium', t: 70.2, quote: 'Then open the Tests tab.' },
        { kind: 'screen', grade: 'low', t: 72.0, frameId: 'f13' },
      ]),
    }),
    step('n10', 'decision', 'Is the test flaky?', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Test results', scope: null, operations: ['read'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      question: 'Does the failing test pass on some runs and fail on others?',
      app: 'BuildBoard',
      screen: 'Tests',
      evidence: ev([
        { kind: 'qa', grade: 'medium', t: 73.8, qaId: 'q1', quote: 'If the test is flaky, quarantine it.' },
        { kind: 'screen', grade: 'medium', t: 72.0, frameId: 'f13' },
      ]),
    }),
    step('n11', 'action', 'Click **Quarantine** next to the test', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Test quarantine', scope: null, operations: ['write'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Tests',
      target: { label: 'Quarantine', role: 'button' },
      action: 'click',
      why: 'A quarantined test no longer blocks the pipeline while it is fixed.',
      evidence: ev([{ kind: 'speech', grade: 'medium', t: 74.1, quote: 'If the test is flaky, quarantine it.' }]),
    }),
    step('n12', 'action', 'Assign the test to {{owning_team}}', {
      serviceUse: { service: 'BuildBoard', tool: null, component: 'Test ownership', scope: null, operations: ['write'] },
      surfaces: [{ kind: 'origin', value: 'https://buildboard.example' }],
      app: 'BuildBoard',
      screen: 'Tests',
      target: { label: 'Assign', role: 'menu button' },
      action: 'select',
      value: '{{owning_team}}',
      example: 'payments-team',
      evidence: ev([{ kind: 'speech', grade: 'medium', t: 77.5, quote: 'Otherwise assign it to the owning team.' }]),
    }),
    step('n13', 'action', 'Reply in **#builds** with what you did', {
      serviceUse: { service: 'Teamspace', tool: null, component: 'Build alerts', scope: null, operations: ['send'] },
      surfaces: [{ kind: 'origin', value: 'https://teamspace.example' }],
      app: 'Teamspace',
      screen: '#builds',
      target: { label: 'Message #builds', role: 'text field' },
      action: 'type',
      value: '{{reply}}',
      example: 'Raised the memory limit to 4096 MB and re-ran #482.',
      why: 'So the channel knows the alert is handled.',
      expect: 'Your reply appears under the alert.',
      evidence: ev([
        { kind: 'click', grade: 'high', t: 120.5, frameId: 'f15', clickId: 'c8' },
        { kind: 'screen', grade: 'high', t: 128.0, frameId: 'f16' },
        { kind: 'screen', grade: 'high', t: 131.2, frameId: 'f17' },
        { kind: 'speech', grade: 'high', t: 118.4, quote: 'And always reply in the channel so people know.' },
      ]),
    }),
    step('pause', 'end', 'Ask the job owner', {
      detail: 'The failure reason is unclear. Leave the limit unchanged and wait for a diagnosis.',
    }),
    step('end', 'end', 'Done'),
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'triage-a-failed-build',
    title: 'Triage a failed build',
    summary: 'Check the BuildBoard log, follow the right recovery steps and report verified results in #builds. If the cause is unclear, stop and ask the job owner.',
    goal: 'Resolve the failure or identify who needs to investigate.',
    whenToUse: ['A BuildBoard alert in #builds says “Build #482 failed”.', 'A job log ends with “OOMKilled (exit code 137)” or “Timed out”.'],
    status: 'draft',
    version: 2,
    createdAt: day(0, 10, 52),
    updatedAt: day(0, 10, 52),
    approvedAt: null,
    apps: ['Teamspace', 'BuildBoard'],
    parameters: [
      { name: 'build_number', description: 'The failed run, from the alert.', examples: ['482'] },
      { name: 'memory_limit', description: 'New memory limit in MB; never above 8192.', examples: ['4096'] },
      { name: 'owning_team', description: 'The team that owns the failing test.', examples: ['payments-team'] },
      { name: 'reply', description: 'What you did, in one sentence.', examples: ['Raised the memory limit to 4096 MB and re-ran #482.'] },
    ],
    rules: ['If the cause is unclear, stop and ask the job owner.', 'Never raise the memory limit above 8192 MB.', 'Always reply in #builds after acting on an alert.'],
    nodes,
    edges: edges([
      ['start', 'n1'],
      ['n1', 'n2'],
      ['n2', 'n3'],
      ['n3', 'n4'],
      ['n4', 'n5', 'OOMKilled'],
      ['n5', 'n6'],
      ['n6', 'n7'],
      ['n7', 'n8'],
      ['n8', 'n13'],
      ['n4', 'n9', 'Timed out'],
      ['n4', 'pause', 'Cause unclear'],
      ['n9', 'n10'],
      ['n10', 'n11', 'Flaky'],
      ['n10', 'n12', 'Not flaky'],
      ['n11', 'n13'],
      ['n12', 'n13'],
      ['n13', 'end'],
    ]),
    knowledge: [
      knowledge(TRIAGE, {
        id: 'k1',
        kind: 'qa',
        text: 'Timeouts are handled from the Tests tab, not in Settings.',
        question: 'What if it’s not memory but a timeout?',
        answer: 'Then open the Tests tab. If the test is flaky, quarantine it; otherwise assign it to the owning team.',
        asker: 'Alex Rivera',
        answerer: 'Maya Chen',
        t: 65.3,
        nodeIds: ['n4', 'n9', 'n10', 'n11', 'n12'],
        quote: 'If the test is flaky, quarantine it. Otherwise assign it to the owning team.',
      }),
      knowledge(TRIAGE, {
        id: 'k2',
        kind: 'qa',
        text: 'Report back in the channel every time.',
        question: 'Do we need to tell anyone after the re-run?',
        answer: 'Yes — always reply in #builds so people know it’s handled.',
        asker: 'Alex Rivera',
        answerer: 'Maya Chen',
        t: 114.0,
        nodeIds: ['n13'],
        quote: 'And always reply in the channel so people know.',
      }),
      knowledge(TRIAGE, {
        id: 'k3',
        kind: 'tip',
        text: 'The log confirmed OOMKilled on this run. Exit code 137 alone is insufficient.',
        t: 22.4,
        nodeIds: ['n3', 'n6'],
        quote: 'OOMKilled, exit code 137. It ran out of memory.',
      }),
      knowledge(TRIAGE, {
        id: 'k4',
        kind: 'warning',
        text: 'Don’t go above 8192 MB: the runners only have 8 GB.',
        t: 40.2,
        nodeIds: ['n6'],
        quote: 'Never above 8192, the runners only have eight gigs.',
      }),
      knowledge(TRIAGE, { id: 'k5', kind: 'fact', text: 'The integration suite needs about 3.5 GB of memory.', t: 39.0, nodeIds: ['n6'] }),
    ],
    sources: [{ recordingId: TRIAGE, title: 'Triage a failed build', taskId: 't1', start: 4.0, end: 134.0, mode: 'mixed' }],
  };
}

// ---------------------------------------------------------------------------
// Restart a stuck deploy (approved)
// ---------------------------------------------------------------------------

const DEPLOY = 'rec-deploy';

/** The approved take before a later recording supplied the concrete memory limit. */
export function triageApprovedVersion(): Workflow {
  const wf = triageWorkflow();
  const setLimit = wf.nodes.find((n) => n.id === 'n6');
  if (setLimit) { setLimit.why = null; setLimit.example = null; }
  return { ...wf, status: 'approved', version: Math.max(1, wf.version - 1), approvedAt: wf.createdAt };
}

export function deployWorkflow(): Workflow {
  const ev = (list: Ev[]) => evidence(DEPLOY, list);
  const access = (operation: 'read' | 'execute') => ({
    serviceUse: { service: 'BuildBoard', tool: null, component: 'Deployments', scope: 'staging/checkout-web', operations: [operation] },
  });
  const sure = (t: number): Evidence[] => ev([{ kind: 'click', grade: 'high', t }, { kind: 'screen', grade: 'high', t: t + 1 }]);
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'restart-a-stuck-deploy',
    title: 'Restart a stuck deploy',
    summary: 'Restart a BuildBoard deploy that has been stuck in Pending for more than ten minutes, then confirm it goes live.',
    goal: 'The deploy reaches Live.',
    whenToUse: ['A deploy shows “Pending” for more than 10 minutes.'],
    status: 'approved',
    version: 4,
    createdAt: day(6, 15, 4),
    updatedAt: day(5, 9, 12),
    approvedAt: day(5, 9, 12),
    apps: ['BuildBoard'],
    parameters: [{ name: 'service', description: 'The service whose deploy is stuck.', examples: ['checkout-web'] }],
    rules: ['Only restart a deploy that has been pending for more than 10 minutes.'],
    nodes: [
      step('start', 'start', 'Start'),
      step('a1', 'action', 'Open **Deploys** for {{service}}', { ...access('read'), app: 'BuildBoard', screen: 'Pipeline', target: { label: 'Deploys', role: 'tab' }, action: 'click', evidence: sure(5) }),
      step('a2', 'action', 'Click the deploy marked **Pending**', { ...access('read'), app: 'BuildBoard', screen: 'Deploys', target: { label: 'Pending', role: 'row' }, action: 'click', evidence: sure(14) }),
      step('a3', 'check', 'Check it has been pending for more than 10 minutes', { ...access('read'), app: 'BuildBoard', screen: 'Deploy', expect: 'The started time is over 10 minutes ago.', evidence: ev([{ kind: 'screen', grade: 'high', t: 20 }]) }),
      step('a4', 'action', 'Click **Restart**', { ...access('execute'), app: 'BuildBoard', screen: 'Deploy', target: { label: 'Restart', role: 'button' }, action: 'click', expect: 'The status changes to Deploying.', evidence: sure(31) }),
      step('a5', 'action', 'Wait until the status is **Live**', { ...access('read'), app: 'BuildBoard', screen: 'Deploy', action: 'wait', expect: 'The status shows Live.', evidence: ev([{ kind: 'screen', grade: 'medium', t: 88 }]), confirmed: true }),
      step('end', 'end', 'Done'),
    ],
    edges: edges([
      ['start', 'a1'],
      ['a1', 'a2'],
      ['a2', 'a3'],
      ['a3', 'a4'],
      ['a4', 'a5'],
      ['a5', 'end'],
    ]),
    knowledge: [knowledge(DEPLOY, { id: 'k1', kind: 'tip', text: 'Restarting twice in a row never helps; ask in #deploys instead.', t: 95, nodeIds: ['a4'] })],
    sources: [{ recordingId: DEPLOY, title: 'Restart a stuck deploy', taskId: 't1', start: 2, end: 104, mode: 'shown' }],
  };
}

// ---------------------------------------------------------------------------
// Add a teammate to Teamspace (produced when the live-processing recording finishes)
// ---------------------------------------------------------------------------

export const ONBOARD = 'rec-onboard';

export function teammateWorkflow(now = new Date().toISOString()): Workflow {
  const ev = (list: Ev[]) => evidence(ONBOARD, list);
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'add-a-teammate-to-teamspace',
    title: 'Add a teammate to Teamspace',
    summary: 'Invite a new person to the Acme workspace as a member or a guest, and give guests access to the right channels.',
    goal: 'The new teammate receives an invite with the right access.',
    whenToUse: ['Someone new joins the team or a contractor needs access.'],
    status: 'draft',
    version: 1,
    createdAt: now,
    updatedAt: now,
    approvedAt: null,
    apps: ['Teamspace'],
    parameters: [{ name: 'email', description: 'Work email of the new teammate.', examples: ['sam@acme.dev'] }],
    rules: [],
    nodes: [
      step('start', 'start', 'Start'),
      step('b1', 'action', 'Open **Admin** → **Members**', { app: 'Teamspace', target: { label: 'Members', role: 'menu item' }, action: 'click', evidence: ev([{ kind: 'click', grade: 'high', t: 62 }, { kind: 'screen', grade: 'medium', t: 63 }]) }),
      step('b2', 'action', 'Click **Invite people**', { app: 'Teamspace', screen: 'Members', target: { label: 'Invite people', role: 'button' }, action: 'click', evidence: ev([{ kind: 'click', grade: 'high', t: 71 }]) }),
      step('b3', 'action', 'Enter {{email}}', { app: 'Teamspace', screen: 'Invite', target: { label: 'Email address', role: 'text field' }, action: 'type', value: '{{email}}', example: 'sam@acme.dev', evidence: ev([{ kind: 'click', grade: 'medium', t: 80 }]) }),
      step('b4', 'decision', 'Guest or member?', { question: 'Is the person a contractor (guest) or an employee (member)?', evidence: ev([{ kind: 'speech', grade: 'medium', t: 95 }, { kind: 'qa', grade: 'medium', t: 99 }]) }),
      step('b5', 'action', 'Pick the channels the guest can see', { app: 'Teamspace', screen: 'Invite', target: { label: 'Channels', role: 'combo box' }, action: 'select', evidence: ev([{ kind: 'speech', grade: 'low', t: 104 }]) }),
      step('b6', 'action', 'Click **Send invite**', { app: 'Teamspace', screen: 'Invite', target: { label: 'Send invite', role: 'button' }, action: 'click', evidence: ev([{ kind: 'click', grade: 'high', t: 118 }]) }),
      step('end', 'end', 'Done'),
    ],
    edges: edges([
      ['start', 'b1'],
      ['b1', 'b2'],
      ['b2', 'b3'],
      ['b3', 'b4'],
      ['b4', 'b5', 'Guest'],
      ['b4', 'b6', 'Member'],
      ['b5', 'b6'],
      ['b6', 'end'],
    ]),
    knowledge: [
      knowledge(ONBOARD, {
        id: 'k1',
        kind: 'qa',
        text: 'Contractors are always guests.',
        question: 'Do contractors get a full account?',
        answer: 'No, contractors are guests and only see the channels you pick.',
        asker: 'Sam Okafor',
        answerer: 'Priya Natarajan',
        t: 96,
        nodeIds: ['b4', 'b5'],
      }),
    ],
    sources: [{ recordingId: ONBOARD, title: 'Onboarding walkthrough', taskId: 't2', start: 58, end: 130, mode: 'mixed' }],
  };
}

// ---------------------------------------------------------------------------
// Pack preview: files and a SKILL.md rendering
// ---------------------------------------------------------------------------

export function packFiles(wf: Workflow): WorkflowFile[] {
  const frameIds = new Set(wf.nodes.flatMap((n) => n.evidence.map((e) => e.frameId).filter((x): x is string => !!x)));
  return [
    { path: 'SKILL.md', size: 4200 + wf.nodes.length * 180 },
    { path: 'workflow.json', size: 9000 + wf.nodes.length * 900 },
    { path: 'workflow.mmd', size: 600 + wf.edges.length * 40 },
    { path: 'references/steps.md', size: 2400 + wf.nodes.length * 220 },
    { path: 'references/knowledge.md', size: 400 + wf.knowledge.length * 260 },
    { path: 'references/timeline.md', size: 6100 },
    { path: 'references/transcript.md', size: 3800 },
    ...[...frameIds].sort().map((id, i) => ({ path: `frames/${id}.jpg`, size: 82_000 + ((i * 7919) % 40_000) })),
  ];
}

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

export interface MockTranscriptLine {
  start: number;
  speaker: string | null;
  text: string;
}

export function mockTranscript(lines: MockTranscriptLine[]): import('../core/schemas.ts').Transcript {
  return { source: 'imported', model: null, segments: lines.map((line, i) => ({ ...line, end: lines[i + 1]?.start ?? line.start + 1, channel: null })) };
}

export const TRIAGE_TRANSCRIPT: MockTranscriptLine[] = [
  { start: 2.1, speaker: 'Maya Chen', text: 'Build 482 on payments-service just failed, let’s take a look.' },
  { start: 6.2, speaker: 'Maya Chen', text: 'I’ll open it from the alert in builds.' },
  { start: 17.0, speaker: 'Maya Chen', text: 'Logs tab first.' },
  { start: 22.4, speaker: 'Maya Chen', text: 'There — OOMKilled, exit code 137. It ran out of memory.' },
  { start: 38.1, speaker: 'Maya Chen', text: 'Settings, memory limit — 4096 is enough for the integration suite. Never above 8192, the runners only have eight gigs.' },
  { start: 49.0, speaker: 'Maya Chen', text: 'Save, and re-run.' },
  { start: 65.3, speaker: 'Alex Rivera', text: 'What if it’s not memory but a timeout?' },
  { start: 69.0, speaker: 'Maya Chen', text: 'Then open the Tests tab. If the test is flaky, quarantine it. Otherwise assign it to the owning team.' },
  { start: 114.0, speaker: 'Alex Rivera', text: 'Do we need to tell anyone after the re-run?' },
  { start: 118.4, speaker: 'Maya Chen', text: 'And always reply in the channel so people know.' },
];

export const ONBOARD_TRANSCRIPT: MockTranscriptLine[] = [
  { start: 12.0, speaker: 'Priya Natarajan', text: 'Okay, this is how we add people to Teamspace.' },
  { start: 61.5, speaker: 'Priya Natarajan', text: 'Admin, then Members, then Invite people.' },
  { start: 95.2, speaker: 'Sam Okafor', text: 'Do contractors get a full account?' },
  { start: 99.0, speaker: 'Priya Natarajan', text: 'No, contractors are guests — pick only the channels they need.' },
];

export function session(id: string, init: Partial<Session> & Pick<Session, 'title' | 'createdAt' | 'source' | 'status'>): Session {
  return {
    schema: 'visuallearner/session@1',
    id,
    notes: '',
    recordedAt: null,
    link: null,
    project: null,
    display: init.source === 'live' ? { id: '1', name: 'Built-in Retina Display', width: 1512, height: 982, scaleFactor: 2, x: 0, y: 0 } : null,
    media: { file: 'recording.webm', durationSec: null, width: 1280, height: 800, fps: 10, mediaStartedAt: init.source === 'live' ? Date.parse(init.createdAt) : null, hasAudio: true },
    audioCheck: 'signal',
    idleEnding: null,
    audioLayout: init.source === 'live' ? 'stereo-me-them' : 'mixed',
    participants: [],
    transcript: null,
    capture: init.source === 'live' ? { microphone: true, systemAudio: true, clicks: true, controls: true, fieldText: false } : null,
    meetingConsent: true,
    warnings: [],
    workflows: [],
    lastRun: null,
    ...init,
  };
}

export function recordingThumbs(): Record<string, string> {
  return {
    [TRIAGE]: thumbnail(buildboard({ tab: 'Logs' })),
    [DEPLOY]: thumbnail(buildboard({ tab: 'Summary' })),
    [ONBOARD]: thumbnail(teamspace({ channel: 'general' })),
    'rec-release': thumbnail(teamspace({ channel: 'deploys' })),
    live: thumbnail(teamspace()),
  };
}

export function captureThumbs(): { screen1: string; screen2: string; bb: string; ts: string; term: string } {
  return {
    screen1: thumbnail(desktop(buildboard({ tab: 'Summary' }))),
    screen2: thumbnail(desktop(teamspace())),
    bb: thumbnail(buildboard({ tab: 'Summary' })),
    ts: thumbnail(teamspace()),
    term: thumbnail(terminal()),
  };
}

export { TRIAGE as TRIAGE_ID, DEPLOY as DEPLOY_ID };

// ---------------------------------------------------------------------------
// When the preview's recordings were made (shared by the recordings and the facts that cite them)
// ---------------------------------------------------------------------------

const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const after = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

export const HANDOVER_ID = 'rec-handover';
const CAPACITY = 'rec-capacity';

export const CREATED = {
  triage: ago(38 * MIN),
  deploy: ago(6 * DAY),
  handover: ago(20 * DAY + 180 * MIN),
  /** "Runner capacity review": merged into the project long ago, since deleted from the library. */
  capacity: ago(147 * DAY),
};

const TITLES: Record<string, string> = {
  [TRIAGE]: 'Triage a failed build',
  [DEPLOY]: 'Restart a stuck deploy',
  [HANDOVER_ID]: 'On-call handover (Zoom)',
  [CAPACITY]: 'Runner capacity review (Teams)',
};

const AT: Record<string, string> = { [TRIAGE]: CREATED.triage, [DEPLOY]: CREATED.deploy, [HANDOVER_ID]: CREATED.handover, [CAPACITY]: CREATED.capacity };

// ---------------------------------------------------------------------------
// Meeting notes
// ---------------------------------------------------------------------------

export function triageNotes(): MeetingNotes {
  return {
    schema: NOTES_SCHEMA,
    recordingId: TRIAGE,
    createdAt: after(CREATED.triage, 7 * MIN),
    summary:
      'Maya walks Alex through a failed payments-service build. The job was OOMKilled, so she raises the memory limit to 4096 MB, re-runs it and replies in #builds. Timed-out jobs go through the Tests tab instead: quarantine a flaky test, otherwise assign it to the owning team.',
    topics: ['Failed builds', 'Memory limits', 'Timeouts', 'Flaky tests', '#builds'],
    decisions: [{ id: 'd1', text: 'Use 4096 MB for this integration suite after a confirmed OOMKilled failure.', madeBy: 'Maya Chen', t: 38.1, quote: '4096 is enough for the integration suite.', taskId: 't1' }],
    actions: [{ id: 'a1', text: 'Take the next failed-build alert on your own.', owner: 'Alex Rivera', due: 'next on-call shift', t: 126.0, quote: 'Next one’s yours, Alex.', taskId: null }],
    facts: [
      { id: 'f1', kind: 'rule', text: 'Never set the memory limit above 8192 MB: the runners only have 8 GB.', speaker: 'Maya Chen', t: 40.2, quote: 'Never above 8192, the runners only have eight gigs.', taskId: 't1' },
      { id: 'f2', kind: 'fact', text: 'The integration suite needs about 3.5 GB of memory.', speaker: 'Maya Chen', t: 39.0, quote: 'It needs about three and a half gigs now.', taskId: 't1' },
      { id: 'f3', kind: 'rule', text: 'A timed-out job isn’t re-run: open the Tests tab and check whether the test is flaky.', speaker: 'Maya Chen', t: 69.0, quote: 'Then open the Tests tab.', taskId: 't1' },
    ],
    people: [
      { name: 'Maya Chen', seconds: 96, turns: 8, firstT: 2.1 },
      { name: 'Alex Rivera', seconds: 11, turns: 2, firstT: 65.3 },
    ],
    qa: [
      { id: 'q1', question: 'What if it’s not memory but a timeout?', answer: 'Then open the Tests tab. If the test is flaky, quarantine it; otherwise assign it to the owning team.', asker: 'Alex Rivera', answerer: 'Maya Chen', t: 65.3, answerT: 69.0, taskId: 't1' },
      { id: 'q2', question: 'Do we need to tell anyone after the re-run?', answer: 'Yes — always reply in #builds so people know it’s handled.', asker: 'Alex Rivera', answerer: 'Maya Chen', t: 114.0, answerT: 118.4, taskId: 't1' },
    ],
    workflows: ['triage-a-failed-build'],
  };
}

export function handoverNotes(): MeetingNotes {
  return {
    schema: NOTES_SCHEMA,
    recordingId: HANDOVER_ID,
    createdAt: after(CREATED.handover, 41 * MIN),
    summary:
      'Priya hands BuildBoard on-call over to Maya and Alex: how big the runners are, what to do with out-of-memory and timed-out jobs, and when a stuck deploy may be restarted. Two questions about dashboards and alerts were left open.',
    topics: ['On-call', 'Runner capacity', 'Memory limits', 'Timeouts', 'Deploys'],
    decisions: [{ id: 'd1', text: 'The team used 4096 MB for the failed integration job.', madeBy: 'Priya Natarajan', t: 402, quote: 'We just bump it to 4096 and re-run.', taskId: null }],
    actions: [
      { id: 'a1', text: 'Move the integration suite to the large runners.', owner: 'Priya Natarajan', due: 'by Friday 14 Nov', t: 1105, quote: 'I’ll move the suite to the large runners by Friday.', taskId: null },
      { id: 'a2', text: 'Add the memory-limit check to the #builds alert template.', owner: 'Alex Rivera', due: null, t: 1190, quote: 'I can add that to the alert template.', taskId: null },
    ],
    facts: [
      { id: 'f1', kind: 'fact', text: 'The integration suite fits in 2048 MB of memory.', speaker: 'Priya Natarajan', t: 388, quote: 'The suite fits in two gigs, easily.', taskId: null },
      { id: 'f2', kind: 'rule', text: 'A timed-out job is re-run once before anyone investigates.', speaker: 'Priya Natarajan', t: 840, quote: 'Timeouts, just re-run it once.', taskId: null },
      { id: 'f3', kind: 'rule', text: 'Only restart a deploy that has been pending for more than 10 minutes.', speaker: 'Priya Natarajan', t: 1502, quote: 'Give it ten minutes before you restart.', taskId: null },
      { id: 'f4', kind: 'risk', text: 'Raising memory limits on many jobs at once could exhaust the runner pool during release week.', speaker: 'Priya Natarajan', t: 1630, quote: null, taskId: null },
      { id: 'f5', kind: 'risk', text: 'BuildBoard may drop alerts during the change freeze.', speaker: 'Alex Rivera', t: 1712, quote: null, taskId: null },
    ],
    people: [
      { name: 'Priya Natarajan', seconds: 1210, turns: 41, firstT: 4 },
      { name: 'Maya Chen', seconds: 402, turns: 22, firstT: 61 },
      { name: 'Alex Rivera', seconds: 188, turns: 14, firstT: 233 },
    ],
    qa: [
      { id: 'q1', question: 'Who do we ask when a deploy is stuck for an hour?', answer: 'Ask in #deploys, and don’t restart it a second time.', asker: 'Alex Rivera', answerer: 'Priya Natarajan', t: 1530, answerT: 1536, taskId: null },
      { id: 'q2', question: 'Who owns the flaky-test dashboard now?', answer: null, asker: 'Alex Rivera', answerer: null, t: 1310, answerT: null, taskId: null },
      { id: 'q3', question: 'Can BuildBoard alert us when a deploy sits in Pending?', answer: null, asker: 'Maya Chen', answerer: null, t: 1580, answerT: null, taskId: null },
    ],
    workflows: [],
  };
}

/** Notes for the onboarding meeting (and for recordings made in the preview, with their own id). */
export function onboardNotes(recordingId: string, createdAt = new Date().toISOString()): MeetingNotes {
  return {
    schema: NOTES_SCHEMA,
    recordingId,
    createdAt,
    summary: 'Priya shows Sam how new teammates get access to Teamspace: invite them from Admin → Members, as a member or, for contractors, as a guest who only sees the channels picked.',
    topics: ['Onboarding', 'Teamspace', 'Guests'],
    decisions: [{ id: 'd1', text: 'Contractors join Teamspace as guests, never as members.', madeBy: 'Priya Natarajan', t: 99, quote: 'No, contractors are guests.', taskId: 't2' }],
    actions: [{ id: 'a1', text: 'Send Sam the guest invite checklist.', owner: 'Priya Natarajan', due: 'today', t: 1320, quote: null, taskId: null }],
    facts: [{ id: 'f1', kind: 'rule', text: 'Guests only see the channels picked in the invite.', speaker: 'Priya Natarajan', t: 104, quote: 'Pick only the channels they need.', taskId: 't2' }],
    people: [
      { name: 'Priya Natarajan', seconds: 980, turns: 30, firstT: 12 },
      { name: 'Sam Okafor', seconds: 310, turns: 12, firstT: 95.2 },
    ],
    qa: [{ id: 'q1', question: 'Do contractors get a full account?', answer: 'No, contractors are guests and only see the channels you pick.', asker: 'Sam Okafor', answerer: 'Priya Natarajan', t: 95.2, answerT: 99, taskId: 't2' }],
    workflows: [],
  };
}

/** The Teams release sync (no speaker names in its transcript, so nobody is credited and "who spoke" is empty). */
export function releaseNotes(createdAt = new Date().toISOString()): MeetingNotes {
  return {
    schema: NOTES_SCHEMA,
    recordingId: 'rec-release',
    createdAt,
    summary: 'The weekly release sync walks through this week’s checklist. The change freeze starts Thursday at noon, and the release notes go out on Friday.',
    topics: ['Release checklist', 'Change freeze'],
    decisions: [{ id: 'd1', text: 'The change freeze starts Thursday at noon.', madeBy: null, t: 31, quote: 'First, the change freeze starts Thursday at noon.', taskId: null }],
    actions: [{ id: 'a1', text: 'Send the release notes.', owner: null, due: 'Friday', t: 1880, quote: null, taskId: null }],
    facts: [{ id: 'f1', kind: 'rule', text: 'No deploys to production during the change freeze.', speaker: null, t: 44, quote: null, taskId: null }],
    people: [],
    qa: [],
    workflows: [],
  };
}

// ---------------------------------------------------------------------------
// The "Build reliability" project: facts in every state
// ---------------------------------------------------------------------------

export const PROJECT_SLUG = 'build-reliability';

export const exampleReport: import('../core/project-learning.ts').RunReport = {
  id: '9d265dd2-0cb2-4228-984f-24e5b5237323', at: day(1, 10, 40), outcome: 'success',
  step: { workflow: 'restart-a-stuck-deploy', version: 4, node: 'a5' },
  lesson: 'Check the new deployment ID before treating a Live badge as a successful restart.',
  observation: 'The new ID reached Live and the staging health check passed.',
};

function src(recordingId: string, t: number | null, speaker: string | null, quote: string | null = null): FactSource {
  return { learning: null, recordingId, recordingTitle: TITLES[recordingId] ?? recordingId, recordedAt: AT[recordingId] ?? CREATED.triage, t, speaker, quote };
}

function fact(id: string, kind: Fact['kind'], text: string, init: Partial<Fact> & Pick<Fact, 'sources' | 'status'>): Fact {
  const first = init.sources[0];
  const createdAt = init.createdAt ?? after(first?.recordedAt ?? CREATED.triage, 40 * MIN);
  const owner = init.owner ?? null;
  const due = init.due ?? null;
  return {
    id,
    kind,
    text,
    question: null,
    owner,
    due,
    version: 1,
    history: [{ approvedAt: init.status === 'approved' ? after(createdAt, DAY) : null, version: 1, text, owner, due, at: createdAt, recordingId: first?.recordingId ?? null, change: 'created', note: null }],
    flags: [],
    createdAt,
    updatedAt: createdAt,
    approvedAt: init.status === 'approved' ? after(createdAt, DAY) : null,
    ...init,
  };
}

export function buildReliabilityProject(): Project {
  const tNotes = after(CREATED.triage, 7 * MIN);
  const oldRule = 'A timed-out job is re-run once before anyone investigates.';
  const newRule = 'A timed-out job isn’t re-run: open the Tests tab and check whether the test is flaky.';
  const facts: Fact[] = [
    fact('k1', 'decision', 'Use 4096 MB for this integration suite after a confirmed OOMKilled failure.', {
      status: 'approved',
      sources: [src(HANDOVER_ID, 402, 'Priya Natarajan', 'We just bump it to 4096 and re-run.'), src(TRIAGE, 38.1, 'Maya Chen', '4096 is enough for the integration suite.')],
      updatedAt: tNotes,
    }),
    fact('k2', 'rule', 'Never set the memory limit above 8192 MB: the runners only have 8 GB.', {
      status: 'approved',
      sources: [src(TRIAGE, 40.2, 'Maya Chen', 'Never above 8192, the runners only have eight gigs.')],
      createdAt: tNotes,
      approvedAt: after(tNotes, 12 * MIN),
    }),
    fact('k3', 'qa', 'Open the Tests tab: quarantine the test if it’s flaky, otherwise assign it to the owning team.', {
      status: 'approved',
      question: 'What if it’s not memory but a timeout?',
      sources: [src(TRIAGE, 69.0, 'Maya Chen')],
      createdAt: tNotes,
      approvedAt: after(tNotes, 12 * MIN),
    }),
    fact('k4', 'qa', 'Yes — always reply in #builds so people know it’s handled.', {
      status: 'draft',
      question: 'Do we need to tell anyone after the re-run?',
      sources: [src(TRIAGE, 118.4, 'Maya Chen', 'And always reply in the channel so people know.')],
      createdAt: tNotes,
    }),
    fact('k5', 'action', 'Move the integration suite to the large runners.', {
      status: 'draft',
      owner: 'Priya Natarajan',
      due: 'by Friday 14 Nov',
      sources: [src(HANDOVER_ID, 1105, 'Priya Natarajan', 'I’ll move the suite to the large runners by Friday.')],
    }),
    fact('k6', 'action', 'Add the memory-limit check to the #builds alert template.', {
      status: 'approved',
      owner: 'Alex Rivera',
      sources: [src(HANDOVER_ID, 1190, 'Alex Rivera', 'I can add that to the alert template.')],
    }),
    fact('k7', 'fact', 'The integration suite fits in 2048 MB of memory.', {
      status: 'approved',
      sources: [src(HANDOVER_ID, 388, 'Priya Natarajan', 'The suite fits in two gigs, easily.')],
      flags: [{ kind: 'contradicts', factId: 'k8', recordingId: TRIAGE, note: 'Maya says the suite needs about 3.5 GB now.', at: tNotes }],
      updatedAt: tNotes,
    }),
    fact('k8', 'fact', 'The integration suite needs about 3.5 GB of memory.', {
      status: 'draft',
      sources: [src(TRIAGE, 39.0, 'Maya Chen', 'It needs about three and a half gigs now.')],
      flags: [{ kind: 'contradicts', factId: 'k7', recordingId: TRIAGE, note: 'Priya said in the handover that it fits in 2 GB.', at: tNotes }],
      createdAt: tNotes,
    }),
    fact('k9', 'rule', newRule, {
      status: 'draft',
      version: 2,
      history: [
        { approvedAt: after(CREATED.handover, DAY), version: 1, text: oldRule, owner: null, due: null, at: after(CREATED.handover, 41 * MIN), recordingId: HANDOVER_ID, change: 'created', note: null },
        { approvedAt: null, version: 2, text: newRule, owner: null, due: null, at: tNotes, recordingId: TRIAGE, change: 'updated', note: 'Maya now sends timeouts to the Tests tab.' },
      ],
      sources: [src(HANDOVER_ID, 840, 'Priya Natarajan', 'Timeouts, just re-run it once.'), src(TRIAGE, 69.0, 'Maya Chen', 'Then open the Tests tab.')],
      flags: [{ kind: 'changed', factId: null, recordingId: TRIAGE, note: `Was: “${oldRule}” — Maya now sends timeouts to the Tests tab.`, at: tNotes }],
      createdAt: after(CREATED.handover, 41 * MIN),
      updatedAt: tNotes,
    }),
    fact('k10', 'fact', 'Each BuildBoard runner has 8 GB of memory and 4 CPUs.', {
      status: 'approved',
      sources: [src(CAPACITY, 912, 'Priya Natarajan', 'Every runner is eight gigs, four cores.')],
    }),
    fact('k11', 'risk', 'BuildBoard may drop alerts during the change freeze.', {
      status: 'rejected',
      sources: [src(HANDOVER_ID, 1712, 'Alex Rivera')],
      updatedAt: after(CREATED.handover, DAY),
    }),
    fact('k12', 'risk', 'Raising memory limits on many jobs at once could exhaust the runner pool during release week.', {
      status: 'draft',
      sources: [src(HANDOVER_ID, 1630, 'Priya Natarajan')],
    }),
    fact('k13', 'rule', 'Only restart a deploy that has been pending for more than 10 minutes.', {
      status: 'approved',
      sources: [src(HANDOVER_ID, 1502, 'Priya Natarajan', 'Give it ten minutes before you restart.'), src(DEPLOY, 20, 'Maya Chen', 'It’s been pending fifteen minutes, so we can restart it.')],
      updatedAt: after(CREATED.deploy, 30 * MIN),
    }),
  ];
  return {
    schema: PROJECT_SCHEMA,
    slug: PROJECT_SLUG,
    title: 'Build reliability',
    description: 'How we keep BuildBoard green: failed builds, memory limits, flaky tests and stuck deploys.',
    createdAt: CREATED.capacity,
    updatedAt: tNotes,
    facts,
    merged: [CAPACITY, HANDOVER_ID, DEPLOY, TRIAGE].map((recordingId) => ({ recordingId, key: `${recordingId}-notes`, at: after(AT[recordingId] ?? CREATED.triage, 40 * MIN) })),
  };
}

// ---------------------------------------------------------------------------
// Automation briefs, dry runs and questions for the owner
// ---------------------------------------------------------------------------

export function triageAutomation(): Automation {
  return {
    schema: AUTOMATION_SCHEMA,
    slug: 'triage-a-failed-build',
    workflowVersion: 2,
    createdAt: after(CREATED.triage, 9 * MIN),
    engine: 'Claude Code (opus)',
    brief: {
      summary:
        'Read the job log. If the cause is unclear, ask the job owner. Check timeouts on the Tests tab. For a confirmed memory failure, verify the proposed limit and get approval before changing it or running the job again.',
      trigger: {
        kind: 'event',
        description: 'A BuildBoard alert in #builds says a run of payments-service failed.',
        signals: ['Build #482 failed', 'Container exited: OOMKilled (exit code 137)', 'Timed out'],
      },
      inputs: [
        { name: 'build_number', description: 'The failed run.', source: 'the alert in #builds', example: '482' },
        { name: 'memory_limit', description: 'The new memory limit in MB; never above 8192.', source: 'the approved value for this job', example: '4096' },
        { name: 'owning_team', description: 'The team that owns the failing test.', source: 'the Tests tab', example: 'payments-team' },
      ],
      outputs: [
        { name: 'rerun', description: 'A new run of the failed build, with the raised limit if it ran out of memory.', destination: 'BuildBoard' },
        { name: 'reply', description: 'One sentence on what was done, with the run number.', destination: 'Teamspace #builds, in the alert’s thread' },
      ],
      systems: [
        { name: 'Teamspace', usedFor: 'Reading the alert and replying under it', access: 'api', suggestion: 'POST /api/chat.postMessage with channel=#builds and the alert’s thread id' },
        { name: 'BuildBoard', usedFor: 'Logs, re-runs and test history', access: 'cli', suggestion: 'bb runs logs {{build_number}} --tail 50 · bb runs rerun {{build_number}}' },
        { name: 'BuildBoard settings', usedFor: 'Changing the memory limit', access: 'ui', suggestion: null },
      ],
      steps: [
        { nodeId: 'n1', mode: 'api', how: 'Read the alert message and take the run number from it.', verify: 'The message names a run of payments-service.' },
        { nodeId: 'n2', mode: 'cli', how: 'Fetch the job log instead of opening the tab: `bb runs logs {{build_number}}`.', verify: 'The command prints the log.' },
        { nodeId: 'n3', mode: 'cli', how: 'Look for an explicit OOMKilled or Timed out reason. Exit code 137 alone leaves the cause unclear.', verify: null },
        { nodeId: 'n4', mode: 'cli', how: 'If the reason is unclear, stop and ask the job owner. Leave the settings unchanged.', verify: null },
        { nodeId: 'n5', mode: 'ui', how: 'Open the run’s **Settings** tab in BuildBoard.', verify: 'The Resources form shows.' },
        { nodeId: 'n6', mode: 'ui', how: 'Confirm the job and limit with its owner. Set **Memory limit (MB)** to {{memory_limit}} only after approval. The example used 4096 MB for this suite. Never exceed 8192 MB.', verify: 'The field shows the new value.' },
        { nodeId: 'n7', mode: 'ui', how: 'Click **Save**.', verify: '“Saved” appears.' },
        { nodeId: 'n8', mode: 'cli', how: '`bb runs rerun {{build_number}}`', verify: 'Check the new run’s final result before reporting success. Running is still pending.' },
        { nodeId: 'n9', mode: 'cli', how: 'List the failing test’s recent results: `bb tests history {{build_number}}`.', verify: null },
        { nodeId: 'n10', mode: 'cli', how: 'A test that both passes and fails on the same commit is flaky.', verify: null },
        { nodeId: 'n11', mode: 'ui', how: 'Click **Quarantine** next to the test.', verify: 'The test shows Quarantined.' },
        { nodeId: 'n12', mode: 'human', how: 'Assign the test to {{owning_team}}; ask a person when no owner is listed.', verify: 'The test shows the team as its owner.' },
        { nodeId: 'n13', mode: 'api', how: 'Reply in the alert’s thread with what was done and the run number.', verify: 'The reply appears under the alert.' },
      ],
      rules: ['Never raise the memory limit above 8192 MB.', 'Report only verified results in #builds.', 'Re-run only after the new limit is saved.'],
      exceptions: [
        { condition: 'The log shows neither OOMKilled nor Timed out', check: 'Search the last 200 lines for “exit code”', handling: 'Stop and ask the job owner for the failure reason before making changes.' },
        { condition: 'The re-run is OOMKilled again at 4096 MB', check: 'The new run’s exit reason', handling: 'Stop and ask the job owner to investigate before changing the limit again.' },
      ],
      askHuman: [
        { when: 'The failing test has no owning team', why: 'Nobody said who gets tests without an owner.', nodeId: 'n12' },
        { when: 'The limit would have to go above 8192 MB', why: 'The runners only have 8 GB.', nodeId: 'n6' },
      ],
      gaps: [{ question: 'Which team gets a failing test when the Tests tab lists no owner?', nodeId: 'n12', why: 'The dry run reached “Assign the test” for a test with no owner.', assumption: 'A test with no owner goes to the team that owns the service, here payments-platform.', confidence: 0.45 }],
    },
    dryRun: {
      scenario: 'Build #517 of payments-service failed at 09:40 with “Timed out after 30 min” in the integration job.',
      inputs: [
        { name: 'build_number', value: '517' },
        { name: 'owning_team', value: '(none listed)' },
      ],
      walkthrough: [
        { nodeId: 'n1', outcome: 'ready', note: 'Run number 517 read from the alert.' , assumption: null, confidence: null },
        { nodeId: 'n2', outcome: 'ready', note: 'Log fetched.' , assumption: null, confidence: null },
        { nodeId: 'n3', outcome: 'ready', note: 'The log ends with “Timed out after 30 min”.' , assumption: null, confidence: null },
        { nodeId: 'n4', outcome: 'ready', note: 'Takes the timeout branch.' , assumption: null, confidence: null },
        { nodeId: 'n9', outcome: 'ready', note: 'Recent results listed.' , assumption: null, confidence: null },
        { nodeId: 'n10', outcome: 'unclear', note: 'Passed and failed on the same commit, but nobody said how far back to look.', assumption: 'A test is flaky when it both passed and failed on the same commit within its last 10 runs.', confidence: 0.8 },
        { nodeId: 'n11', outcome: 'ready', note: 'Quarantine is next to the test on the Tests tab.' , assumption: null, confidence: null },
        { nodeId: 'n12', outcome: 'blocked', note: 'The test lists no owner, and nobody said who gets those.' , assumption: null, confidence: null },
        { nodeId: 'n13', outcome: 'unclear', note: 'Reply drafted, but the recording never showed who must be mentioned.', assumption: 'The reply goes in the alert’s own thread and mentions nobody.', confidence: 0.3 },
      ],
      verdict: 'needs-answers',
      gaps: [{ question: 'Which team gets a failing test when the Tests tab lists no owner?', nodeId: 'n12', why: 'The dry run reached “Assign the test” for a test with no owner.', assumption: 'A test with no owner goes to the team that owns the service, here payments-platform.', confidence: 0.45 }],
    },
  };
}

export function triageQuestions(): OwnerQuestion[] {
  const q = (o: Partial<OwnerQuestion> & Pick<OwnerQuestion, 'id' | 'question' | 'source' | 'askedAt'>): OwnerQuestion => ({
    nodeId: null,
    why: null,
    by: null,
    assumption: null,
    confidence: null,
    status: 'open',
    answer: null,
    answeredBy: null,
    answeredAt: null,
    ...o,
  });
  return [
    q({
      id: 'q-agent-1',
      question: 'Is there a BuildBoard API or CLI command to change a job’s memory limit, or only the Settings form?',
      nodeId: 'n6',
      why: 'Asked while running the workflow: the agent wanted to raise the limit without operating the screen.',
      assumption: 'There is no API for it, so the limit is changed through the Settings form.',
      confidence: 0.6,
      source: 'agent',
      by: 'Claude Code',
      askedAt: ago(13 * MIN),
    }),
    q({
      id: 'q-triage-escalation',
      question: 'Who decides whether to pause releases after repeated build failures?',
      why: 'The recording ends after the second failure, before anyone makes that decision.',
      source: 'reviewer',
      by: 'Alex Rivera',
      askedAt: after(CREATED.triage, 16 * MIN),
    }),
    q({
      id: 'q-review-1',
      question: 'Should the reply in #builds include the run number?',
      nodeId: 'n13',
      source: 'reviewer',
      by: 'Alex Rivera',
      askedAt: after(CREATED.triage, 12 * MIN),
      status: 'answered',
      answer: 'Yes — always name the run, like “re-ran #482”.',
      answeredBy: 'Maya Chen',
      answeredAt: after(CREATED.triage, 15 * MIN),
    }),
    q({
      id: 'q-dry-1',
      question: 'Which team gets a failing test when the Tests tab lists no owner?',
      nodeId: 'n12',
      why: 'The dry run reached “Assign the test” for a test with no owner.',
      assumption: 'A test with no owner goes to the team that owns the service, here payments-platform.',
      confidence: 0.45,
      source: 'dry-run',
      askedAt: after(CREATED.triage, 9 * MIN),
    }),
  ];
}

export function deployAutomation(): Automation {
  return {
    schema: AUTOMATION_SCHEMA,
    slug: 'restart-a-stuck-deploy',
    // Written for an earlier version: the preview shows the "out of date" state.
    workflowVersion: 3,
    createdAt: after(CREATED.deploy, 50 * MIN),
    engine: 'Claude Code (opus)',
    brief: {
      summary: 'Restart a BuildBoard deploy that has been Pending for more than 10 minutes, then wait until it is Live. Every step has a CLI equivalent.',
      trigger: { kind: 'request', description: 'Someone asks for a stuck deploy to be restarted, or a deploy shows Pending for more than 10 minutes.', signals: ['Pending'] },
      inputs: [{ name: 'service', description: 'The service whose deploy is stuck.', source: 'the request', example: 'checkout-web' }],
      outputs: [{ name: 'deploy', description: 'The restarted deploy, Live.', destination: 'BuildBoard' }],
      systems: [{ name: 'BuildBoard', usedFor: 'Finding and restarting the deploy', access: 'cli', suggestion: 'bb deploys list --service {{service}} --status pending · bb deploys restart <id>' }],
      steps: [
        { nodeId: 'a1', mode: 'cli', how: 'List the service’s deploys: `bb deploys list --service {{service}}`.', verify: 'The list shows a Pending deploy.' },
        { nodeId: 'a2', mode: 'cli', how: 'Pick the deploy marked Pending.', verify: null },
        { nodeId: 'a3', mode: 'cli', how: 'Compare its start time with now.', verify: 'More than 10 minutes have passed.' },
        { nodeId: 'a4', mode: 'cli', how: '`bb deploys restart <id>`', verify: 'The status changes to Deploying.' },
        { nodeId: 'a5', mode: 'cli', how: 'Check the status every 30 seconds until it is Live.', verify: 'The status shows Live.' },
      ],
      rules: ['Only restart a deploy that has been pending for more than 10 minutes.', 'Never restart the same deploy twice in a row; ask in #deploys instead.'],
      exceptions: [{ condition: 'Still Pending 10 minutes after the restart', check: 'The deploy’s status', handling: 'Don’t restart again; ask in #deploys.' }],
      askHuman: [{ when: 'A restart didn’t help', why: 'Restarting twice in a row never helps.', nodeId: 'a4' }],
      gaps: [{ question: 'How long should an agent wait for Live before asking for help?', nodeId: 'a5', why: 'The recording waited about a minute; no limit was said.', assumption: 'Wait 10 minutes for Live, then ask in #deploys.', confidence: 0.55 }],
    },
    dryRun: {
      scenario: 'checkout-web’s deploy has been Pending for 14 minutes.',
      inputs: [{ name: 'service', value: 'checkout-web' }],
      walkthrough: [
        { nodeId: 'a1', outcome: 'ready', note: 'One Pending deploy found.' , assumption: null, confidence: null },
        { nodeId: 'a2', outcome: 'ready', note: 'Deploy d-2291.' , assumption: null, confidence: null },
        { nodeId: 'a3', outcome: 'ready', note: '14 minutes: over the limit.' , assumption: null, confidence: null },
        { nodeId: 'a4', outcome: 'ready', note: 'Restarted; now Deploying.' , assumption: null, confidence: null },
        { nodeId: 'a5', outcome: 'unclear', note: 'No limit for how long to wait before asking for help.', assumption: 'Wait 10 minutes for Live, then ask in #deploys.', confidence: 0.55 },
      ],
      verdict: 'needs-answers',
      gaps: [{ question: 'How long should an agent wait for Live before asking for help?', nodeId: 'a5', why: 'The recording waited about a minute; no limit was said.', assumption: 'Wait 10 minutes for Live, then ask in #deploys.', confidence: 0.55 }],
    },
  };
}

export function deployQuestions(): OwnerQuestion[] {
  return [
    {
      id: 'q-dry-d1',
      question: 'How long should an agent wait for Live before asking for help?',
      nodeId: 'a5',
      why: 'The recording waited about a minute; no limit was said.',
      source: 'dry-run',
      by: null,
      assumption: 'Wait 10 minutes for Live, then ask in #deploys.',
      confidence: 0.55,
      askedAt: after(CREATED.deploy, 50 * MIN),
      status: 'open',
      answer: null,
      answeredBy: null,
      answeredAt: null,
    },
  ];
}

/** A first brief for a workflow that has none: every step on screen, low-confidence steps become gaps. */
export function draftAutomation(wf: Workflow, now = new Date().toISOString()): Automation {
  const work = wf.nodes.filter((n) => n.type === 'action' || n.type === 'check' || n.type === 'decision');
  const gaps = work
    .filter((n) => !n.confirmed && n.confidence < LOW_CONFIDENCE)
    .map((n) => ({ question: `How should an agent do “${plainTitle(n.title)}”? The recording only mentions it in passing.`, nodeId: n.id, why: 'Too little was shown or said about this step to repeat it reliably.', assumption: 'It is done the way the recording shows, with the same values.', confidence: 0.5 }));
  const gapIds = new Set(gaps.map((g) => g.nodeId));
  return {
    schema: AUTOMATION_SCHEMA,
    slug: wf.slug,
    workflowVersion: wf.version,
    createdAt: now,
    engine: 'Claude Code (opus)',
    brief: {
      summary: `${wf.summary} No API was seen in the recording, so an agent would follow the screens as recorded.`,
      trigger: { kind: wf.whenToUse.length ? 'request' : 'unknown', description: wf.whenToUse[0] ?? 'Not said in the recording.', signals: [] },
      inputs: wf.parameters.map((p) => ({ name: p.name, description: p.description, source: null, example: p.examples[0] ?? null })),
      outputs: [{ name: 'result', description: wf.goal, destination: wf.apps[0] ?? null }],
      systems: wf.apps.map((app) => ({ name: app, usedFor: 'Every step', access: 'ui' as const, suggestion: null })),
      steps: work.map((n) => ({ nodeId: n.id, mode: 'ui' as const, how: n.type === 'decision' ? `Decide: ${n.question ?? plainTitle(n.title)}` : n.title, verify: n.expect })),
      rules: [...wf.rules],
      exceptions: [],
      askHuman: gaps.map((g) => ({ when: `Unsure how to do step “${plainTitle(work.find((n) => n.id === g.nodeId)?.title ?? '')}”`, why: g.why, nodeId: g.nodeId })),
      gaps,
    },
    dryRun: {
      scenario: `A request that matches “${wf.whenToUse[0] ?? wf.title}”${wf.parameters.length ? `, with ${wf.parameters.map((p) => `${p.name} = ${p.examples[0] ?? '…'}`).join(', ')}` : ''}.`,
      inputs: wf.parameters.map((p) => ({ name: p.name, value: p.examples[0] ?? '(not given)' })),
      walkthrough: work.map((n) => ({ nodeId: n.id, outcome: gapIds.has(n.id) ? ('unclear' as const) : ('ready' as const), note: gapIds.has(n.id) ? 'Not enough detail to do this without guessing.' : 'Clear from the recording.', assumption: gapIds.has(n.id) ? 'It is done the way the recording shows, with the same values.' : null, confidence: gapIds.has(n.id) ? 0.5 : null })),
      verdict: gaps.length ? 'needs-answers' : 'ready',
      gaps,
    },
  };
}

/** The same brief written again: steps the owner has answered for now pass the dry run. */
export function rewriteAutomation(a: Automation, wf: Workflow, questions: readonly OwnerQuestion[], now = new Date().toISOString()): Automation {
  const settled = new Map(questions.filter((q) => q.nodeId && q.status !== 'open').map((q) => [q.nodeId as string, q] as const));
  const ids = new Set(wf.nodes.map((n) => n.id));
  const walkthrough = (a.dryRun?.walkthrough ?? [])
    .filter((w) => ids.has(w.nodeId))
    .map((w) => {
      const q = settled.get(w.nodeId);
      return q && w.outcome !== 'ready' ? { ...w, outcome: 'ready' as const, note: q.answer ? `Follows the owner’s answer: “${q.answer}”` : 'Dismissed as not a real gap.' } : w;
    });
  const gaps = (a.dryRun?.gaps ?? []).filter((g) => !(g.nodeId && settled.has(g.nodeId)));
  return {
    ...a,
    createdAt: now,
    workflowVersion: wf.version,
    brief: { ...a.brief, steps: a.brief.steps.filter((s) => ids.has(s.nodeId)), gaps: a.brief.gaps.filter((g) => !(g.nodeId && settled.has(g.nodeId))) },
    dryRun: a.dryRun ? { ...a.dryRun, walkthrough, gaps, verdict: walkthrough.some((w) => w.outcome !== 'ready') ? 'needs-answers' : 'ready' } : null,
  };
}

/** An owner's answer as Q&A knowledge on the workflow (as core/questions.ts withAnswer does in the app). */
export function answerKnowledge(wf: Workflow, q: OwnerQuestion, answer: string, answeredBy: string | null): Knowledge {
  let n = wf.knowledge.length + 1;
  while (wf.knowledge.some((k) => k.id === `k${n}`)) n++;
  const asker = q.by ?? (q.source === 'dry-run' ? 'Dry run' : q.source === 'agent' ? 'An agent' : 'A reviewer');
  return {
    id: `k${n}`,
    kind: 'qa',
    text: answer,
    question: q.question,
    answer,
    asker,
    answerer: answeredBy ?? 'The owner',
    t: null,
    nodeIds: q.nodeId && wf.nodes.some((x) => x.id === q.nodeId) ? [q.nodeId] : [],
    quote: null,
    recordingId: null,
  };
}

// Browsers expose the current screen. The desktop app can also locate the built-in display.
export function createPreviewPrompter(changed: (mode: ReaderPlacement) => void) {
  let reader: Window | null = null;
  let prefs = readReaderPreferences(null);
  const key = 'vl.preview.reader-position';
  try { prefs = readReaderPreferences(JSON.parse(localStorage.getItem(key) ?? 'null')); } catch { /* Session only. */ }
  const save = () => {
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Session only. */ }
  };
  function display() {
    const s = window.screen as Screen & { availLeft?: number; availTop?: number };
    const area = { x: s.availLeft ?? 0, y: s.availTop ?? 0, width: s.availWidth, height: s.availHeight };
    return { id: 0, internal: false, bounds: area, workArea: area };
  }
  function bounds() {
    const screen = display();
    return readerLayout(prefs, [screen], screen, false).bounds;
  }
  function remember(rect: ReaderRect) {
    const clean = readReaderPreferences({ desktop: desktopSpot(rect, display()) }).desktop;
    if (clean) { prefs.desktop = clean; save(); }
  }
  function ownReader(): Window | null {
    if (!reader || reader.closed) return null;
    try { return reader.location.href === new URL('./teleprompter.html', location.href).href ? reader : null; }
    catch { return null; } // The person navigated the preview window elsewhere.
  }
  function sendPosition(child: Window) {
    child.postMessage({ kind: 'prompter-placement', mode: prefs.placement }, location.origin);
  }
  async function placement(mode?: ReaderPlacement): Promise<ReaderPlacement> {
    if (mode === undefined || mode === prefs.placement) return prefs.placement;
    if (!isPlacement(mode)) throw new Error('Choose a reader position.');
    const child = ownReader();
    if (child && (prefs.placement === 'desktop' || !prefs.desktop)) {
      remember({ x: child.screenX, y: child.screenY, width: child.outerWidth, height: child.outerHeight });
    }
    prefs.placement = mode;
    save();
    if (child) {
      const rect = bounds();
      child.resizeTo(rect.width, rect.height);
      child.moveTo(rect.x, rect.y);
      sendPosition(child);
    }
    changed(mode);
    return mode;
  }
  window.addEventListener('message', e => {
    if (!reader || e.source !== reader || e.origin !== location.origin) return;
    if (e.data?.kind === 'prompter-set-placement' && isPlacement(e.data.mode)) void placement(e.data.mode);
    if (e.data?.kind === 'prompter-closed' && prefs.placement === 'desktop') remember(e.data);
  });
  async function open(script: PrompterScript): Promise<boolean> {
    const existing = ownReader();
    if (existing) {
      existing.postMessage({ kind: 'prompter-script', script }, location.origin);
      existing.focus();
      return false;
    }
    const r = bounds();
    const features = 'popup,width=' + r.width + ',height=' + r.height + ',left=' + r.x + ',top=' + r.y;
    const child = window.open('./teleprompter.html', '_blank', features);
    if (!child) throw new Error('Allow a pop-up from this preview to open the reader.');
    reader = child;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timeout); window.removeEventListener('message', ready); };
      const ready = (e: MessageEvent) => {
        if (e.source !== child || e.origin !== location.origin || e.data !== 'prompter-ready') return;
        cleanup();
        sendPosition(child);
        child.postMessage({ kind: 'prompter-script', script }, location.origin);
        resolve();
      };
      const timeout = setTimeout(() => { cleanup(); child.close(); reject(new Error('The reader could not open. Try again.')); }, 6000);
      window.addEventListener('message', ready);
    });
    return false;
  }
  return { open, placement };
}

export function mockDiagnostics(detail: 'sanitized' | 'detailed' = 'sanitized') {
  const full = detail === 'detailed';
  const build = { version: '0.1.0', electron: '44', node: '24', packaged: true,
    ...(full ? { ramMiB: 16384, platform: 'darwin', arch: 'arm64', os: '27.0', cores: 8, fingerprint: '0123456789abcdef' } : {}) };
  return JSON.stringify({
    format: full ? 'lrny-diagnostics-1' : 'lrny-sanitized-1', detail, build, loggingIncomplete: false,
    events: [{ event: 'launch', build }, { event: 'capture', job: 1, audio: 'detected', phase: 'recording' },
      { event: 'unclean-exit' }, { event: 'launch', build }, { event: 'recovery', job: 1, phase: 'done', audio: 'signal' }]
      .map((row, i) => full ? { ...row, at: new Date(Date.UTC(2026, 10, 5, 10, i)).toISOString() } : row),
  }, null, 2) + '\n';
}

export const previewCheckRoute = { label: 'Preview · simulated on this computer', local: true, allowed: true, token: 'preview' };
