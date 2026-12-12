// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Ground truth for the Teamspace / BuildBoard fixture: the steps, branches, decision and Q&A a perfect pack contains.
// Keyword terms: AND over groups, OR within a group; whole words/phrases, a trailing * allows any word ending.
import { CONTROL_LABELS } from './screens.ts';
import { LINES, PEOPLE, REPLY_TEXT, TARGETS, type Plan, type TargetId } from './scenario.ts';

export const GROUND_TRUTH_SCHEMA = 'visuallearner/ground-truth@1';

export type Terms = string[][];

export interface TruthStep {
  id: string;
  title: string;
  kind: 'action' | 'check';
  /** Matched against the node's title, detail, target label, value and example. */
  any: Terms;
  /** Must also appear in the node's why/expect, or in the next two nodes (e.g. a separate check). */
  also?: Terms;
  /** A check may be the same node as the step before it ("expect: the build passes"). */
  shareNode?: boolean;
  /** Branch steps only: steps whose nodes must not sit in the same branch. */
  separateFrom?: string[];
  mode: 'shown' | 'described';
  app: string | null;
  clickIds: string[];
  /** First time the step is shown or described on the video clock. */
  t: number | null;
}

export interface TruthBranch {
  label: string;
  terms: Terms;
  /** Step ids, any of which marks this branch. */
  anchors: string[];
}

export interface TruthDecision {
  id: string;
  question: string;
  branches: TruthBranch[];
  /** A distinct fallback that asks for help and ends before acting. */
  stop?: { label: Terms; handoff: Terms };
}

export interface TruthQA {
  id: string;
  question: string;
  answer: string;
  asker: string;
  answerer: string;
  t: number | null;
  answerT: number | null;
  questionTerms: Terms;
  answerTerms: Terms;
  /** Steps (or decisions) the knowledge item should link to; any one counts. */
  links: string[];
}

export interface TruthExpectation {
  id: string;
  description: string;
  where: ('why' | 'expect' | 'detail' | 'rules' | 'knowledge' | 'whenToUse' | 'parameters')[];
  terms: Terms;
}

export interface GroundTruth {
  schema: typeof GROUND_TRUTH_SCHEMA;
  fixture: string;
  title: string;
  goal: string;
  generatedAt: string | null;
  durationSec: number | null;
  participants: { name: string; role: 'me' | 'them'; channel: 'left' | 'right' }[];
  points: { main: number; branch: number; decisions: number; qa: number; evidence: number };
  mainSteps: TruthStep[];
  branchSteps: TruthStep[];
  decisions: TruthDecision[];
  qa: TruthQA[];
  evidence: {
    /** Node actions that are clicks: their nodes must cite a frame. */
    clickActions: string[];
    /** Click ids in timeline.jsonl; evidence may cite only these. */
    clickIds: string[];
    /** Every action/check node needs at least this much evidence. */
    minPerNode: number;
  };
  clicks: { id: string; t: number; app: string; label: string | null; step: string }[];
  knownLabels: string[];
  screenTexts: string[];
  narration: { speaker: string; start: number | null; end: number | null; text: string }[];
  /** Nodes matching any of these are small talk turned into steps. */
  smallTalk: Terms[];
  /** Reported, not scored: what a good pack also carries. */
  expectations: TruthExpectation[];
}

const CLICK_STEP: Record<string, string> = {
  'ts-channel': 'open-build',
  'ts-alert': 'open-build',
  'bb-tab-logs': 'logs',
  'bb-tab-tests': 'tests',
  'bb-tab-settings': 'settings',
  'bb-memory': 'memory',
  'bb-save': 'save',
  'bb-rerun': 'rerun',
  'bb-tab-summary': 'passed',
  'ts-reply': 'reply',
  'ts-send': 'reply',
} satisfies Partial<Record<TargetId, string>>;

const LINE_STEP: Record<string, string> = {
  'm-tests': 'tests',
  'm-flaky': 'quarantine',
  'm-assign': 'assign',
  'm-passed': 'passed',
};

const MEMORY_FIX = ['settings', 'memory', 'save'];
const TIMEOUT = [['timeout', 'timeouts', 'timed out', 'time out', 'times out']];

type StepDef = Omit<TruthStep, 'clickIds' | 't'>;

const MAIN: StepDef[] = [
  {
    id: 'open-build',
    title: 'Open the failed build from the #build-alerts alert (Build #1842 failed on main)',
    kind: 'action',
    any: [['1842', 'failed on main', 'build alerts', 'build alert', 'alert', 'alerts']],
    mode: 'shown',
    app: 'Teamspace',
  },
  {
    id: 'logs',
    title: 'Open the Logs tab; the job was OOMKilled (exit code 137)',
    kind: 'action',
    any: [['logs', 'log']],
    also: [['oom*', 'out of memory']],
    mode: 'shown',
    app: 'BuildBoard',
  },
  { id: 'settings', title: 'Open the Settings tab', kind: 'action', any: [['settings']], mode: 'shown', app: 'BuildBoard' },
  {
    id: 'memory',
    title: 'Set Memory limit (MB) to 4096',
    kind: 'action',
    any: [['memory']],
    also: [['4096']],
    mode: 'shown',
    app: 'BuildBoard',
  },
  { id: 'save', title: 'Click Save (a Saved toast appears)', kind: 'action', any: [['save']], mode: 'shown', app: 'BuildBoard' },
  {
    id: 'rerun',
    title: 'Click Re-run',
    kind: 'action',
    any: [['re run', 'rerun', 're runs', 'reruns', 'run again', 'run it again', 'retry', 'restart', 'rebuild']],
    mode: 'shown',
    app: 'BuildBoard',
  },
  {
    id: 'passed',
    title: 'Confirm the build passes',
    kind: 'check',
    any: [['pass', 'passed', 'passes', 'passing', 'green', 'succeed*', 'success*']],
    shareNode: true,
    mode: 'shown',
    app: 'BuildBoard',
  },
  {
    id: 'reply',
    title: 'Reply in the #build-alerts thread that the build is fixed',
    kind: 'action',
    any: [['reply', 'replies', 'respond*', 'post', 'send', 'message']],
    also: [['teamspace', 'channel', 'build alerts', 'thread', 'fixed']],
    mode: 'shown',
    app: 'Teamspace',
  },
];

const BRANCH: StepDef[] = [
  {
    id: 'tests',
    title: 'If it is a timeout: open the Tests tab',
    kind: 'action',
    any: [['tests tab', 'tests']],
    separateFrom: MEMORY_FIX,
    mode: 'shown',
    app: 'BuildBoard',
  },
  {
    id: 'quarantine',
    title: 'If the test is flaky: quarantine it',
    kind: 'action',
    any: [['quarantin*']],
    separateFrom: [...MEMORY_FIX, 'assign'],
    mode: 'described',
    app: 'BuildBoard',
  },
  {
    id: 'assign',
    title: 'Otherwise: assign it to the owning team',
    kind: 'action',
    // An escalation to the job owner is a different branch. Require an assignment.
    any: [['assign*', 'hand off to', 'hand it to', 'route to', 'route it to']],
    separateFrom: [...MEMORY_FIX, 'quarantine'],
    mode: 'described',
    app: 'BuildBoard',
  },
];

const DECISIONS: TruthDecision[] = [
  {
    id: 'root-cause',
    question: 'Does the log confirm OOMKilled, a timeout or neither?',
    stop: { label: [['unclear', 'unknown', 'missing', 'other', 'otherwise', 'neither', 'unconfirmed', 'inconclusive', '137 alone']], handoff: [['owner', 'human', 'person', 'escalat*']] },
    branches: [
      { label: 'Memory: confirmed OOMKilled', terms: [['memory', 'oom*', 'out of memory']], anchors: MEMORY_FIX },
      { label: 'Timeout', terms: TIMEOUT, anchors: ['tests', 'quarantine', 'assign'] },
    ],
  },
  {
    id: 'flaky',
    question: 'Is the test flaky?',
    branches: [
      { label: 'Flaky', terms: [['flaky']], anchors: ['quarantine'] },
      { label: 'Not flaky (otherwise)', terms: [['not flaky', 'otherwise', 'else', 'no', 'consistent*', 'real']], anchors: ['assign'] },
    ],
  },
];

export function buildGroundTruth(plan: Plan | null, screenTexts: readonly string[] = [], generatedAt: string | null = null): GroundTruth {
  const clicks = (plan?.clicks ?? []).map((c) => ({
    id: c.id,
    t: c.t,
    app: c.target.startsWith('ts-') ? 'Teamspace' : 'BuildBoard',
    label: TARGETS[c.target].name,
    step: CLICK_STEP[c.target] ?? 'other',
  }));
  const lineT = (id: string) => plan?.lines.find((l) => l.id === id)?.start ?? null;
  const step = (d: StepDef): TruthStep => {
    const ids = clicks.filter((c) => c.step === d.id).map((c) => c.id);
    const lineId = Object.entries(LINE_STEP).find(([, s]) => s === d.id)?.[0];
    const first = clicks.find((c) => c.step === d.id)?.t ?? (lineId ? lineT(lineId) : null);
    return { ...structuredClone(d), clickIds: ids, t: first };
  };
  const question = plan?.lines.find((l) => l.id === 'a-timeout');
  const answer = plan?.lines.find((l) => l.id === 'm-tests');
  return {
    schema: GROUND_TRUTH_SCHEMA,
    fixture: 'teamspace',
    title: 'Triage a failed CI build',
    goal: 'Find why a build failed from its #build-alerts alert, fix an out-of-memory job by raising its memory limit, re-run it, and tell the channel.',
    generatedAt,
    durationSec: plan?.durationSec ?? null,
    participants: [
      { name: PEOPLE.maya.name, role: 'me', channel: 'left' },
      { name: PEOPLE.alex.name, role: 'them', channel: 'right' },
    ],
    points: { main: 40, branch: 15, decisions: 10, qa: 15, evidence: 20 },
    mainSteps: MAIN.map(step),
    branchSteps: BRANCH.map(step),
    decisions: structuredClone(DECISIONS),
    qa: [
      {
        id: 'qa-timeout',
        question: "What if it's not memory but a timeout?",
        answer: 'Open the Tests tab. If the test is flaky, quarantine it; otherwise assign it to the owning team.',
        asker: PEOPLE.alex.name,
        answerer: PEOPLE.maya.name,
        t: question?.start ?? null,
        answerT: answer?.start ?? null,
        questionTerms: TIMEOUT,
        answerTerms: [['tests'], ['quarantin*'], ['assign*', 'hand off to', 'hand it to', 'route to', 'route it to']],
        links: ['tests', 'quarantine', 'assign', 'root-cause'],
      },
    ],
    evidence: { clickActions: ['click', 'double_click', 'right_click', 'select'], clickIds: clicks.map((c) => c.id), minPerNode: 1 },
    clicks,
    knownLabels: [...CONTROL_LABELS],
    screenTexts: [...new Set([...screenTexts, REPLY_TEXT])],
    narration: (plan?.lines ?? LINES.map((l) => ({ ...l, start: null, end: null }))).map((l) => ({
      speaker: PEOPLE[l.speaker].name,
      start: l.start,
      end: l.end,
      text: l.text,
    })),
    smallTalk: [
      [['see my screen', 'see your screen', 'see the screen', 'share my screen', 'share your screen', 'screen share']],
      [['jumping on', 'thanks for joining', 'hop on', 'join the call']],
      [['ping me', 'get stuck']],
    ],
    expectations: [
      { id: 'why-137', description: 'Why: exit code 137 alone does not establish memory exhaustion', where: ['why', 'detail', 'expect', 'knowledge'], terms: [['137'], ['alone', 'insufficient', 'reason', 'confirm*'], ['memory', 'oom*']] },
      { id: 'why-4096', description: 'Why: 4096 is what the team uses for the integration suite', where: ['why', 'detail', 'knowledge', 'parameters'], terms: [['4096'], ['integration']] },
      { id: 'expect-saved', description: 'Expect: a Saved message after Save', where: ['expect', 'detail'], terms: [['saved']] },
      { id: 'expect-passed', description: 'Expect: the re-run passes', where: ['expect', 'detail'], terms: [['pass*', 'green', 'succeed*']] },
      {
        id: 'rule-scope',
        description: 'Use the approved limit only for this test suite and ask before changing other limits',
        where: ['rules', 'knowledge', 'why', 'detail'],
        terms: [['suite', 'integration'], ['4096'], ['ask*', 'owner', 'approved']],
      },
      { id: 'param-memory', description: 'The memory value is a {{parameter}} with example 4096', where: ['parameters'], terms: [['4096']] },
      { id: 'when-oom', description: 'whenToUse quotes the alert or error text', where: ['whenToUse'], terms: [['failed on main', 'oomkilled', 'exit code 137', 'failed']] },
    ],
  };
}
