// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Shared fixtures for the export, install and MCP tests: a small "triage a failed build" workflow whose decision
// branches rejoin, one that ends inside a branch, and a fake library with a recording's .vl/frames.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { blankNode } from '../src/core/graph.ts';
import { WORKFLOW_SCHEMA, type Evidence, type FrameInfo, type TranscriptSegment, type Workflow, type WorkflowNode } from '../src/core/schemas.ts';
import type { PackInputs } from '../src/core/export/pack.ts';

export function ev(kind: Evidence['kind'], grade: Evidence['grade'], t: number | null, frameId: string | null, quote: string | null = null, recordingId: string | null = 'rec1'): Evidence {
  return { kind, grade, t, frameId, clickId: kind === 'click' ? `c-${frameId}` : null, qaId: kind === 'qa' ? 'q1' : null, quote, recordingId };
}

export function node(id: string, type: WorkflowNode['type'], title: string, extra: Partial<WorkflowNode> = {}): WorkflowNode {
  const n = { ...blankNode(id, type, title), ...extra };
  if (n.type !== 'start' && n.type !== 'end' && extra.confidence === undefined) n.confidence = n.evidence.length ? 0.9 : 0.2;
  return n;
}

export function edges(list: [string, string, string?][]): Workflow['edges'] {
  return list.map(([from, to, label], i) => ({ id: `e${i + 1}`, from, to, label: label ?? null }));
}

/** start → n1 → n2 → d1 {OOMKilled: n3 → n4 | A test timed out: n5 → n6} → n8 (join) → n9 → end */
export function triageWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  const nodes: WorkflowNode[] = [
    node('start', 'start', 'Start'),
    node('n1', 'action', 'Open the failed build', {
      app: 'BuildBoard',
      screen: 'Builds',
      action: 'click',
      target: { label: 'Build #1234', role: 'link' },
      why: 'The red build is the one to triage.',
      expect: 'The build page opens and shows the error OOMKilled.',
      evidence: [ev('click', 'high', 12, 'f001'), ev('screen', 'high', 13, 'f002')],
    }),
    node('n2', 'action', 'Open the Logs tab', { app: 'BuildBoard', screen: 'Build #1234', action: 'click', target: { label: 'Logs', role: 'tab' }, evidence: [ev('click', 'high', 20, 'f003')] }),
    node('d1', 'decision', 'Decide what failed', { question: 'What does the log show?', evidence: [ev('speech', 'medium', 25, null, "if it's OOMKilled, raise the limit")] }),
    node('n3', 'action', 'Raise the memory limit', {
      app: 'BuildBoard',
      screen: 'Settings',
      action: 'type',
      target: { label: 'Memory limit', role: 'text field' },
      value: '{{memory_limit}}',
      example: '4096',
      expect: 'The field shows 4096.',
      why: 'The job ran out of memory.',
      evidence: [ev('click', 'high', 30, 'f004')],
    }),
    node('n4', 'action', 'Save the settings', { app: 'BuildBoard', action: 'click', target: { label: 'Save', role: 'button' }, expect: 'A “Saved” toast appears.', evidence: [ev('click', 'high', 35, 'f005')] }),
    node('n5', 'action', 'Open the Tests tab', { app: 'BuildBoard', action: 'click', target: { label: 'Tests', role: 'tab' }, confidence: 0.15, evidence: [ev('speech', 'low', 60, null, 'open the Tests tab')] }),
    node('n6', 'check', 'Whether the test is flaky', { evidence: [ev('qa', 'high', 62, null, 'quarantine the test if it is flaky')] }),
    node('n8', 'action', 'Re-run the build', { app: 'BuildBoard', action: 'click', target: { label: 'Re-run', role: 'button' }, evidence: [ev('click', 'high', 40, 'f006')] }),
    node('n9', 'action', 'Reply in the channel', {
      app: 'Teamspace',
      screen: '#builds',
      action: 'type',
      target: { label: 'Message', role: 'text field' },
      value: 'Fixed: raised memory to {{memory_limit}} MiB',
      evidence: [ev('click', 'high', 50, 'f007')],
    }),
    node('end', 'end', 'Done'),
  ];
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'triage-a-failed-build',
    title: 'Triage a failed build',
    summary: 'Find why a CI build failed and fix it, then tell the team.',
    goal: 'Get the build green again',
    whenToUse: ['A build fails with "OOMKilled"', 'A CI build in BuildBoard is red'],
    status: 'draft',
    version: 1,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
    approvedAt: null,
    apps: ['BuildBoard', 'Teamspace'],
    parameters: [{ name: 'memory_limit', description: 'New memory limit in MiB', examples: ['4096'] }],
    rules: ['Never lower the memory limit below what it was.'],
    nodes,
    edges: edges([
      ['start', 'n1'],
      ['n1', 'n2'],
      ['n2', 'd1'],
      ['d1', 'n3', 'OOMKilled'],
      ['d1', 'n5', 'A test timed out'],
      ['n3', 'n4'],
      ['n4', 'n8'],
      ['n5', 'n6'],
      ['n6', 'n8'],
      ['n8', 'n9'],
      ['n9', 'end'],
    ]),
    knowledge: [
      {
        id: 'k1',
        kind: 'qa',
        text: "What if it's not memory but a timeout?",
        question: "What if it's not memory but a timeout?",
        answer: "Open the Tests tab; quarantine the test if it's flaky, otherwise assign it to the owning team.",
        asker: 'Alex',
        answerer: 'Maya',
        t: 58,
        nodeIds: ['d1', 'n5'],
        quote: 'open the Tests tab',
        recordingId: 'rec1',
      },
      { id: 'k2', kind: 'warning', text: "Don't restart the runner; it loses the logs.", question: null, answer: null, asker: null, answerer: null, t: 41, nodeIds: ['n8'], quote: null, recordingId: 'rec1' },
      { id: 'k3', kind: 'tip', text: 'Copy the build number before you reply.', question: null, answer: null, asker: null, answerer: null, t: null, nodeIds: ['n9'], quote: null, recordingId: 'rec1' },
    ],
    sources: [{ recordingId: 'rec1', title: 'Build triage demo', taskId: 't1', start: 10, end: 70, mode: 'shown' }],
    ...overrides,
  };
}

/** A decision whose branches never rejoin: Flaky → quarantine → end; Not flaky → assign → reply → end. */
export function branchEndWorkflow(): Workflow {
  const base = triageWorkflow();
  return {
    ...base,
    slug: 'handle-a-failing-test',
    title: 'Handle a failing test',
    nodes: [
      node('start', 'start', 'Start'),
      node('a1', 'action', 'Open the Tests tab', { action: 'click', target: { label: 'Tests', role: 'tab' }, evidence: [ev('click', 'high', 5, 'f001')] }),
      node('d', 'decision', 'Flaky?', { question: 'Is the test flaky?', evidence: [ev('qa', 'high', 6, null)] }),
      node('q', 'action', 'Quarantine the test', { action: 'click', target: { label: 'Quarantine', role: 'button' }, evidence: [ev('click', 'high', 7, 'f002')] }),
      node('as', 'action', 'Assign it to the owning team', { evidence: [ev('speech', 'high', 8, null)] }),
      node('r', 'action', 'Reply in the channel', { evidence: [ev('click', 'high', 9, 'f003')] }),
      node('end', 'end', 'Test handled'),
    ],
    edges: edges([
      ['start', 'a1'],
      ['a1', 'd'],
      ['d', 'q', 'Flaky'],
      ['d', 'as', 'Not flaky'],
      ['q', 'end'],
      ['as', 'r'],
      ['r', 'end'],
    ]),
    knowledge: [],
  };
}

const created: string[] = [];
after(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A fresh folder under the OS temp dir, removed when the test file finishes. */
export async function tempDir(prefix = 'vl-export-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export const CITED = ['f001', 'f002', 'f003', 'f004', 'f005', 'f006', 'f007'];

/** A recording folder with .vl/frames (cited frames, a zoom crop for f004, and an uncited f099). */
export async function fakeRecording(library: string, id = 'rec1'): Promise<PackInputs['recordings'][number]> {
  const dir = join(library, 'recordings', id);
  await mkdir(join(dir, '.vl', 'frames'), { recursive: true });
  const frames: FrameInfo[] = [];
  for (const [i, fid] of [...CITED, 'f099'].entries()) {
    await writeFile(join(dir, '.vl', 'frames', `${fid}.jpg`), `JPEG-${fid}`);
    const zoom = fid === 'f004' ? `frames/${fid}-zoom.jpg` : null;
    if (zoom) await writeFile(join(dir, '.vl', zoom), `JPEG-${fid}-zoom`);
    frames.push({ id: fid, t: 10 + i * 5, kind: 'before', clickId: null, score: 0, file: `frames/${fid}.jpg`, zoomFile: zoom, app: 'BuildBoard', window: null, click: null });
  }
  const transcript: TranscriptSegment[] = [
    { start: 1, end: 3, speaker: null, channel: 'left', text: 'Small talk before the task.' },
    { start: 24, end: 27, speaker: 'Maya', channel: 'left', text: "If it's OOMKilled, raise the limit." },
    { start: 57, end: 59, speaker: 'Alex', channel: 'right', text: "What if it's not memory but a timeout?" },
    { start: 300, end: 305, speaker: 'Maya', channel: 'left', text: 'Unrelated chat much later.' },
  ];
  const evidenceLog = ['[00:01] SPEECH Me: Small talk before the task.', '[00:12] CLICK BuildBoard "Build #1234" (link)', '[00:24] SPEECH Maya: If it\'s OOMKilled, raise the limit.', '[00:30] TYPING 4 chars', '[05:00] SPEECH Maya: Unrelated chat much later.'];
  return { id, dir, frames, transcript, evidenceLog };
}
