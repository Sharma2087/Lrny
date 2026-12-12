// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateGraph } from '../src/core/graph.ts';
import { assembleWorkflow } from '../src/core/pipeline/assemble.ts';
import { buildEvidence, renderEvidence } from '../src/core/pipeline/evidence.ts';
import { selectTaskImages, spread, uncitedClicks, taskInputs } from '../src/core/pipeline/extract.ts';
import { mergeWorkflows } from '../src/core/pipeline/merge.ts';
import { planBatches, narrationAround, fallbackPerception } from '../src/core/pipeline/perceive.ts';
import { groundQuestion, mergeSegments, similarTitles, splitWindows } from '../src/core/pipeline/segment.ts';
import type { ClickEvent, DraftWorkflow, FrameInfo, FramePerception, SegQA, SegTask, TimelineEvent } from '../src/core/schemas.ts';
import { fmtT } from '../src/core/pipeline/context.ts';
import { draftNode } from './helpers.ts';

const frame = (id: string, t: number, kind: FrameInfo['kind'], clickId: string | null = null, zoom = kind === 'before'): FrameInfo => ({
  id,
  t,
  kind,
  clickId,
  score: 0,
  file: `frames/${id}.jpg`,
  zoomFile: zoom ? `frames/${id}-zoom.jpg` : null,
  app: 'BuildBoard',
  window: 'Build #1842',
  click: clickId ? { x: 10, y: 10, nx: 0.1, ny: 0.1, label: 'Logs' } : null,
});

const click = (id: string, t: number, name: string | null = 'Save'): ClickEvent => ({
  type: 'click',
  t,
  id,
  button: 'left',
  x: 100,
  y: 100,
  nx: 0.1,
  ny: 0.1,
  count: 1,
  app: 'BuildBoard',
  window: 'Build #1842',
  url: null,
  control: name ? { role: 'AXButton', name, value: null } : null,
});

test('perceive batches keep a click’s before, zoom and after frames together and respect the image cap', () => {
  // Rapid clicks interleave: c1 before, c2 before, c1 after, c2 after.
  const frames = [frame('f1', 1, 'before', 'c1'), frame('f2', 1.2, 'before', 'c2'), frame('f3', 1.5, 'after', 'c1'), frame('f4', 1.8, 'after', 'c2'), frame('f5', 30, 'coverage')];
  const batches = planBatches(frames, 6);
  for (const b of batches) assert.ok(b.images <= 6);
  const groupOf = (id: string) => batches.findIndex((b) => b.groups.some((g) => g.frames.some((f) => f.id === id)));
  assert.equal(groupOf('f1'), groupOf('f3'));
  assert.equal(groupOf('f2'), groupOf('f4'));
  assert.equal(batches.flatMap((b) => b.groups).find((g) => g.clickId === 'c1')?.images, 3);
});

test('narration context is ±6 s around the frames', () => {
  const segs = [
    { start: 0, end: 2, speaker: 'Maya', channel: 'left' as const, text: 'early' },
    { start: 10, end: 12, speaker: 'Maya', channel: 'left' as const, text: 'near' },
    { start: 30, end: 31, speaker: 'Alex', channel: 'right' as const, text: 'late' },
  ];
  assert.deepEqual(narrationAround(segs, [16]).map((s) => s.text), ['near']);
});

test('fallback perception uses recorded metadata', () => {
  const p = fallbackPerception(frame('f1', 1, 'before', 'c1'));
  assert.equal(p.app, 'BuildBoard');
  assert.equal(p.target?.label, 'Logs');
});

test('evidence log is chronological and cites click and frame ids', () => {
  const timeline: TimelineEvent[] = [
    { type: 'focus', t: 0.5, app: 'BuildBoard', title: 'Build #1842', url: null },
    click('c1', 2),
    { type: 'typing', t: 3, chars: 4, durationSec: 0.8, app: 'BuildBoard' },
    { type: 'key', t: 4, combo: 'Cmd+S', app: 'BuildBoard' },
  ];
  const frames = [frame('f1', 1.75, 'before', 'c1'), frame('f2', 2.6, 'after', 'c1', false)];
  const perceptions: FramePerception[] = [{ frameId: 'f2', app: 'BuildBoard', screen: 'Settings', target: null, changed: 'Toast “Saved” appeared', texts: ['Memory limit (MB)'], alerts: ['Saved'], summary: 'Settings saved' }];
  const log = buildEvidence([{ start: 1, end: 2, speaker: 'Maya Chen', channel: 'left', text: 'Now I save it.' }], timeline, frames, perceptions);
  const text = renderEvidence(log.lines);
  assert.match(text, /CLICK c1: click on axbutton “Save”|CLICK c1: click on button “Save”/);
  assert.match(text, /before f1, after f2/);
  assert.match(text, /TYPING 4 characters/);
  assert.match(text, /Alerts: “Saved”/);
  const ts = log.lines.map((l) => l.t);
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b));
  assert.equal(fmtT(65.25), '01:05.3');
});

test('long logs split into overlapping windows of whole lines', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `[${i}] ${'x'.repeat(60)}`);
  const windows = splitWindows(lines, 120_000, 100_000, 20_000);
  assert.ok(windows.length >= 2);
  for (const w of windows) assert.ok(w.join('\n').length <= 100_000);
  assert.equal(windows[0]?.[0], lines[0]);
  assert.equal(windows.at(-1)?.at(-1), lines.at(-1));
  // overlap: the second window starts before the first one ends
  const firstEnd = lines.indexOf(windows[0]?.at(-1) as string);
  const secondStart = lines.indexOf(windows[1]?.[0] as string);
  assert.ok(secondStart < firstEnd);
  assert.equal(splitWindows(['short'], 120_000).length, 1);
});

test('segment windows merge same-title tasks and remap Q&A ids', () => {
  const t = (id: string, title: string, start: number, end: number): SegTask => ({ id, title, goal: 'g', trigger: null, start, end, mode: 'shown' });
  const qa = (id: string, question: string, taskId: string, at: number): SegQA => ({ id, question, answer: 'a', asker: 'Alex', answerer: 'Maya', t: at, answerT: at + 2, taskId });
  const merged = mergeSegments([
    { tasks: [t('t1', 'Triage a failed build', 10, 100)], qa: [qa('q1', 'What if it is a timeout?', 't1', 80)] },
    { tasks: [t('t1', 'Triage a Failed Build!', 90, 200), t('t2', 'Rotate keys', 300, 400)], qa: [qa('q1', 'What if it is a timeout?', 't1', 80), qa('q2', 'Who owns it?', 't2', 350)] },
  ]);
  assert.equal(merged.tasks.length, 2);
  assert.deepEqual([merged.tasks[0]?.start, merged.tasks[0]?.end], [10, 200]);
  assert.deepEqual(merged.qa.map((q) => [q.id, q.taskId]), [
    ['q1', 't1'],
    ['q2', 't2'],
  ]);
});

test('windows that name one task slightly differently merge when their spans overlap', () => {
  const t = (id: string, title: string, start: number, end: number): SegTask => ({ id, title, goal: id, trigger: null, start, end, mode: 'shown' });
  const merged = mergeSegments([
    { tasks: [t('t1', 'Triage a failed CI build', 8, 2390)], qa: [] },
    { tasks: [t('t1', 'Triage and resolve a failed CI build', 2110, 2482), t('t2', 'Rotate the API keys', 2200, 2300)], qa: [] },
  ]);
  assert.deepEqual(merged.tasks.map((x) => [x.title, x.start, x.end]), [
    ['Triage a failed CI build', 8, 2482],
    ['Rotate the API keys', 2200, 2300],
  ]);
  assert.equal(similarTitles('Triage a failed build', 'Deploy the web app'), false);
  assert.equal(similarTitles('Approve this invoice if the supplier is verified', 'Approve this invoice if the supplier is not verified'), false);
  assert.equal(similarTitles('Use the refund process for invoices < 500', 'Use the refund process for invoices > 500'), false);
});

test('task images: click-before frames and alert frames first, at most 10, spread in time', () => {
  const frames: FrameInfo[] = [];
  for (let i = 0; i < 14; i++) frames.push(frame(`b${i}`, i * 10, 'before', `c${i}`));
  frames.push(frame('alert', 55, 'change'));
  const p = new Map<string, FramePerception>([['alert', { ...fallbackPerception(frame('alert', 55, 'change')), alerts: ['OOMKilled'] }]]);
  const chosen = selectTaskImages(frames, p, 10);
  assert.equal(chosen.length, 10);
  assert.ok(chosen.every((f) => f.kind === 'before'));
  assert.equal(chosen[0]?.id, 'b0');
  assert.equal(chosen.at(-1)?.id, 'b13');
  const few = selectTaskImages(frames.slice(10), p, 10);
  assert.ok(few.some((f) => f.id === 'alert'));
  assert.deepEqual(spread([1, 2, 3, 4, 5], 3), [1, 3, 5]);
});

const baseDraft = (): DraftWorkflow => ({
  title: 'Triage a failed build',
  summary: 'Fix a build that ran out of memory.',
  goal: 'Get the build green.',
  whenToUse: ['Build failed: OOMKilled (exit code 137)'],
  apps: ['BuildBoard'],
  parameters: [{ name: 'memory_limit', description: 'Memory limit in MB', examples: ['4096'] }],
  rules: ['Always re-run after changing a limit.'],
  nodes: [
    draftNode('start', 'start', 'Start'),
    draftNode('n1', 'action', 'Open the **Logs** tab', { targetLabel: 'Logs', evidence: [{ kind: 'click', grade: 'high', t: 2, frameId: null, clickId: 'c1', qaId: null, quote: null }] }),
    draftNode('n2', 'decision', 'Is it memory or a timeout?', { question: 'Memory or timeout?', evidence: [{ kind: 'qa', grade: 'high', t: 20, frameId: null, clickId: null, qaId: 'q1', quote: null }] }),
    draftNode('n3', 'action', 'Set **Memory limit (MB)** to {{memory_limit}}', { value: '{{memory_limit}}', example: '4096', evidence: [{ kind: 'click', grade: 'high', t: 5, frameId: 'f9', clickId: 'c2', qaId: null, quote: null }] }),
    draftNode('n4', 'action', 'Open the **Tests** tab', { evidence: [{ kind: 'speech', grade: 'medium', t: 25, frameId: null, clickId: null, qaId: null, quote: 'open the Tests tab' }] }),
    draftNode('n5', 'action', 'Ghost step', { evidence: [{ kind: 'screen', grade: 'high', t: 9, frameId: 'f999', clickId: null, qaId: null, quote: null }] }),
    draftNode('end', 'end', 'Done'),
  ],
  edges: [
    { from: 'start', to: 'n1', label: null },
    { from: 'n1', to: 'n2', label: null },
    { from: 'n2', to: 'n3', label: 'OOMKilled' },
    { from: 'n2', to: 'n4', label: 'Timeout' },
    { from: 'n3', to: 'end', label: null },
    { from: 'n4', to: 'end', label: null },
    { from: 'n5', to: 'missing', label: null },
  ],
  knowledge: [{ id: 'k1', kind: 'qa', text: 'Open the Tests tab…', question: 'paraphrased', answer: 'paraphrased', asker: 'wrong', answerer: 'wrong', t: 20, qaId: 'q1', nodeIds: ['n2', 'n4'], quote: null }],
});

const qa1: SegQA = { id: 'q1', question: 'What if it’s not memory but a timeout?', answer: 'Open the Tests tab; quarantine it if it’s flaky, otherwise assign it to the owning team.', asker: 'Alex Rivera', answerer: 'Maya Chen', t: 20, answerT: 23, taskId: 't1' };
const task1: SegTask = { id: 't1', title: 'Triage a failed build', goal: 'Green build', trigger: 'Build failed', start: 0, end: 60, mode: 'mixed' };

test('assemble attaches valid evidence, computes confidence, adds qa evidence and repairs the graph', () => {
  const frames = [frame('f1', 1.75, 'before', 'c1'), frame('f2', 2.6, 'after', 'c1', false), frame('f9', 4.75, 'before', 'c2')];
  const r = assembleWorkflow({ recordingId: 'rec1', recordingTitle: 'Meeting', task: task1, draft: baseDraft(), clicks: [click('c1', 2, 'Logs'), click('c2', 5, 'Memory limit (MB)')], frames, qa: [qa1], slug: 'triage-a-failed-build' });
  const wf = r.workflow;
  assert.deepEqual(validateGraph(wf).filter((i) => i.severity === 'error'), []);
  assert.equal(wf.status, 'draft');
  const n1 = wf.nodes.find((n) => n.id === 'n1');
  assert.equal(n1?.evidence[0]?.frameId, 'f1', 'a click citation gets its before frame');
  assert.equal(n1?.confidence, 0.9);
  const n5 = wf.nodes.find((n) => n.id === 'n5');
  assert.equal(n5?.evidence.length, 0, 'a reference to a frame that does not exist is dropped');
  assert.ok(r.dropped >= 1);
  const n4 = wf.nodes.find((n) => n.id === 'n4');
  assert.ok(n4?.evidence.some((e) => e.kind === 'qa' && e.qaId === 'q1'), 'the answer adds qa evidence to the steps it refines');
  assert.ok((n4?.confidence ?? 0) > 0.9);
  const k = wf.knowledge[0];
  assert.equal(k?.asker, 'Alex Rivera');
  assert.equal(k?.answerer, 'Maya Chen');
  assert.equal(k?.question, qa1.question, 'Q&A provenance comes from the segment verbatim');
  assert.equal(wf.sources[0]?.recordingId, 'rec1');
});

test('switching services never borrows a screenshot, clock or click from an unrelated step', () => {
  const draft = baseDraft();
  const clickRef = draft.nodes[1]!.evidence[0]!;
  const a = frame('a', 1.8, 'before', 'c1');
  const b = { ...frame('b', 4.8, 'before', 'c2'), app: 'Release desk' };
  const after = { ...frame('dest', 2.6, 'after', 'c1'), app: 'Release desk' };
  draft.nodes[1]!.evidence = [
    { ...clickRef, kind: 'screen', frameId: 'a-zoom', clickId: null },
    { ...clickRef, frameId: 'b', quote: 'An invented approval' },
  ];
  draft.nodes[2]!.evidence = [{ ...clickRef, kind: 'screen', frameId: 'dest', t: 909 }];
  draft.nodes[3]!.evidence = [{ ...clickRef, kind: 'screen', frameId: 'b' }];
  draft.nodes[4]!.evidence = [{ ...clickRef, kind: 'speech', quote: 'Ask before sending', frameId: 'a' }];
  draft.knowledge = [{ ...draft.knowledge[0]!, qaId: null, kind: 'warning', text: 'All changes approved', t: 2, quote: 'All changes approved' }];
  const { workflow: w } = assembleWorkflow({ recordingId: 'demo', recordingTitle: 'CI handover', task: task1, draft,
    clicks: [click('c1', 2, 'Logs'), click('c2', 5, 'Submit')], frames: [a, b, after], qa: [], slug: 'triage',
    transcript: [{ start: 2, end: 3, text: 'Ask before sending', speaker: 'Alex', channel: null }] });
  const step = (id: string) => w.nodes.find(n => n.id === id)!;
  assert.deepEqual(step('n1').evidence.map(e => [e.kind, e.frameId, e.t, e.quote]), [['click', 'a', 2, null]]);
  assert.equal(step('n1').confidence, 0.9);
  assert.deepEqual(step('n2').surfaces, [{kind: 'app', value: 'Release desk'}]);
  assert.deepEqual(step('n2').evidence.map(e => [e.t, e.clickId]), [[2.6, null]]);
  assert.equal(step('n3').evidence.length, 0);
  assert.deepEqual(step('n4').evidence.map(e => [e.frameId, e.clickId]), [[null, null]]);
  assert.doesNotMatch(JSON.stringify(w), /All changes approved/);
});

test('assembly isolates task Q&A, binds repeated wording by ID and keeps unanswered questions open', () => {
  const draft = baseDraft();
  draft.whenToUse = [' '];
  const open = { ...qa1, answer: null, asker: null, answerer: null, answerT: null };
  const other = { ...qa1, id: 'q2', taskId: 't2', answer: 'Unrelated finance decision.' };
  const specific = { ...qa1, id: 'q3', answer: 'Call the owner.', answerT: 42, answerer: null };
  draft.knowledge.push({ ...draft.knowledge[0]!, qaId: other.id, text: other.answer, nodeIds: ['n3'] },
    { ...draft.knowledge[0]!, qaId: specific.id, nodeIds: ['n3'] });
  const ref = draft.nodes.find(n => n.id === 'n2')!.evidence[0]!;
  ref.quote = 'Unverified guess';
  draft.nodes.find(n => n.id === 'n3')!.evidence = [{ ...ref, qaId: specific.id }, { ...ref, qaId: specific.id }];
  const { workflow: wf } = assembleWorkflow({ recordingId: 'r', recordingTitle: 'Stand-up', task: task1, draft, clicks: [], frames: [], qa: [open, other, specific], slug: 'triage' });
  assert.doesNotMatch(JSON.stringify(wf), /Unrelated finance|Unverified guess|paraphrased|wrong/);
  assert.deepEqual(wf.whenToUse, ['Build failed']);
  assert.equal(wf.knowledge.length, 2);
  assert.equal(wf.knowledge[0]!.answer, null);
  assert.equal(wf.knowledge[0]!.asker, null);
  assert.equal(wf.nodes.find(n => n.id === 'n2')!.confidence, 0);
  assert.deepEqual(wf.nodes.find(n => n.id === 'n3')!.evidence.map(e => [e.qaId, e.t, e.quote]), [['q3', 42, 'Call the owner.']]);
  assert.equal(wf.knowledge[1]!.answerer, null);
});

test('repeated click references and zoom crops count only once and use the observed time', () => {
  const draft = baseDraft();
  const clicks = draft.nodes.find(n => n.id === 'n1')!.evidence;
  clicks.push({ ...clicks[0]!, t: 17 });
  const images = draft.nodes.find(n => n.id === 'n5')!.evidence;
  images.push({ ...images[0]!, frameId: 'f999-zoom' });
  const { workflow } = assembleWorkflow({ recordingId: 'demo', recordingTitle: 'Test', task: task1, draft,
    clicks: [click('c1', 3, 'Logs')], frames: [frame('f999', 9, 'change')], qa: [], slug: 'triage' });
  const n = workflow.nodes.find(n => n.id === 'n1')!;
  assert.equal(n.confidence, 0.9);
  assert.deepEqual(n.evidence.map(e => e.t), [3]);
  assert.equal(workflow.nodes.find(n => n.id === 'n5')!.evidence.length, 1);
});

test('grounded Q&A uses the timed source, abstains on ambiguous voices and rejects invented answers', () => {
  const transcript = [
    { start: 20.04, end: 22, text: qa1.question, speaker: 'Ana', channel: null },
    { start: 23.01, end: 24, text: 'Keep it', speaker: 'Meeting audio', channel: null },
    { start: 24, end: 26, text: 'below 1.5.', speaker: 'Meeting audio', channel: null },
  ];
  const item = { ...qa1, answer: 'Keep it below 1.5.' };
  const result = groundQuestion(item, transcript);
  assert.equal(result.asker, 'Ana');
  assert.equal(result.answerer, 'Meeting audio');
  assert.equal(result.answer, item.answer);
  assert.equal(groundQuestion({ ...item, answer: 'Keep it below 15.' }, transcript).answer, null);
  assert.equal(groundQuestion({ ...item, answerT: 3 }, transcript).answerer, null);
  const overlap = [...transcript, { ...transcript[1]!, speaker: 'Bea', text: item.answer }];
  assert.equal(groundQuestion(item, overlap).answerer, null);
});

test('window merge preserves distinct tasks, speakers, scope, repeated questions and opposite answers', () => {
  const next = { ...task1, id: 't2', start: 120, end: 150 };
  const part = { tasks: [task1, next], qa: [qa1, { ...qa1, t: 24, answer: 'No', asker: 'Bea' }, { ...qa1, taskId: 't2', t: 127 }] };
  const result = mergeSegments([part, { tasks: [next], qa: [{ ...qa1, taskId: 't2', t: 127 }, { ...qa1, taskId: 't2', t: 127, answer: 'No' }] }]);
  assert.equal(result.tasks.length, 2);
  assert.deepEqual(result.qa.map(q => q.taskId), ['t1', 't1', 't2', 't2']);
});

test('uncited clicks: meaningful clicks no node cites', () => {
  const draft = baseDraft();
  const inputs = taskInputs(task1, [], [click('c1', 2, 'Logs'), click('c2', 5, 'Memory limit (MB)'), click('c3', 7, 'Re-run'), click('c4', 8, null)], [frame('f1', 1.75, 'before', 'c1')], [qa1]);
  assert.deepEqual(uncitedClicks(draft, inputs, new Map()).map((c) => c.id), ['c3']);
});

test('merge pools evidence on matched steps, inserts new steps and turns an approved workflow back into a draft', () => {
  const frames = [frame('f1', 1.75, 'before', 'c1'), frame('f9', 4.75, 'before', 'c2')];
  const base = assembleWorkflow({ recordingId: 'rec1', recordingTitle: 'A', task: task1, draft: baseDraft(), clicks: [click('c1', 2, 'Logs'), click('c2', 5)], frames, qa: [qa1], slug: 'triage' }).workflow;
  const approved = { ...base, status: 'approved' as const, approvedAt: '2026-01-02T00:00:00.000Z' };
  const d2 = baseDraft();
  // Second recording: same steps plus a new "Re-run" after setting the limit.
  d2.nodes.splice(4, 0, draftNode('n7', 'action', 'Click **Re-run**', { evidence: [{ kind: 'click', grade: 'high', t: 9, frameId: null, clickId: 'c3', qaId: null, quote: null }] }));
  d2.edges = d2.edges.map((e) => (e.from === 'n3' && e.to === 'end' ? { from: 'n3', to: 'n7', label: null } : e));
  d2.edges.push({ from: 'n7', to: 'end', label: null });
  const incoming = assembleWorkflow({ recordingId: 'rec2', recordingTitle: 'B', task: task1, draft: d2, clicks: [click('c1', 2, 'Logs'), click('c2', 5), click('c3', 9, 'Re-run')], frames, qa: [qa1], slug: 'triage' }).workflow;
  const pairs = incoming.nodes.map((n) => ({ newId: n.id, existingId: n.id === 'n7' ? null : n.id }));
  const m = mergeWorkflows(approved, incoming, { sameTask: true, pairs }, new Date('2026-02-01T00:00:00Z'));
  const wf = m.workflow;
  assert.equal(m.added.length, 1);
  assert.equal(wf.status, 'draft');
  assert.equal(wf.version, approved.version + 1);
  const n1 = wf.nodes.find((n) => n.id === 'n1');
  assert.equal(n1?.support, 2);
  assert.equal(n1?.evidence.filter((e) => e.kind === 'click').length, 2);
  assert.ok((n1?.confidence ?? 0) > 0.98, 'confidence compounds across recordings');
  const added = wf.nodes.find((n) => n.id === m.added[0]);
  assert.equal(added?.title, 'Click **Re-run**');
  // n3 → Re-run → end (the old shortcut n3 → end is gone)
  assert.ok(wf.edges.some((e) => e.from === 'n3' && e.to === added?.id));
  assert.ok(!wf.edges.some((e) => e.from === 'n3' && e.to === 'end'));
  assert.equal(wf.sources.length, 2);
  assert.deepEqual(validateGraph(wf).filter((i) => i.severity === 'error'), []);
});

test('merge keeps a question the new recording answered differently, and sends the workflow back to review', () => {
  const frames = [frame('f1', 1.75, 'before', 'c1')];
  const base = assembleWorkflow({ recordingId: 'rec1', recordingTitle: 'A', task: task1, draft: baseDraft(), clicks: [click('c1', 2, 'Logs')], frames, qa: [qa1], slug: 'triage' }).workflow;
  const approved = { ...base, status: 'approved' as const, approvedAt: '2026-01-02T00:00:00.000Z' };
  const changed = { ...qa1, answer: 'Leave it for the on-call engineer.' };
  const incoming = assembleWorkflow({ recordingId: 'rec2', recordingTitle: 'B', task: task1, draft: baseDraft(), clicks: [click('c1', 2, 'Logs')], frames, qa: [changed], slug: 'triage' }).workflow;
  const pairs = incoming.nodes.map((n) => ({ newId: n.id, existingId: n.id }));
  const m = mergeWorkflows(approved, incoming, { sameTask: true, pairs });
  assert.equal(m.added.length, 0);
  assert.equal(m.changedAnswers, 1);
  assert.deepEqual(m.workflow.knowledge.filter((k) => k.question === qa1.question).map((k) => k.answer), [qa1.answer, changed.answer], 'both kept, newest last');
  assert.equal(m.workflow.status, 'draft');
  const same = mergeWorkflows(approved, assembleWorkflow({ recordingId: 'rec3', recordingTitle: 'C', task: task1, draft: baseDraft(), clicks: [click('c1', 2, 'Logs')], frames, qa: [qa1], slug: 'triage' }).workflow, { sameTask: true, pairs });
  assert.equal(same.changedAnswers, 0);
  assert.equal(same.workflow.status, 'approved', 'the same answer again changes nothing that needs review');
});
