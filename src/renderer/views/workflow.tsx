// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Workflow: the graph beside Steps / Knowledge / Files, live validation, undo, Approve, and adding the pack to
// Claude Code, Codex or other agents after workflow approval. Edits save through saveWorkflow.
import { ReturnLink } from '../components/return-link.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { afterQuestionReview, reviewAfterEdit, type ReviewPosition } from '../../core/workflow-review.ts';
import { structure, type GraphIssue, type StepItem, LOW_CONFIDENCE } from '../../core/graph.ts';
import { confirmNode, unconfirmNode, updateNode, type NodePatch, deleteNode, deletionImpact, issues as validate, issuesByNode } from '../../core/review.ts';
import type { InstallTarget, OwnerQuestion, Workflow, WorkflowNode } from '../../core/schemas.ts';
import { understand } from '../../core/understanding.ts';
import { WORKFLOW_CHANGED, type WorkflowDetail } from '../../shared/api.ts';
import { useSearchTarget } from '../components/search-target.ts';
import { Dialog, Lightbox, type LightboxItem } from '../components/dialog.tsx';
import { WorkflowGraph } from '../components/graph.tsx';
import { IconChat, IconAlert, IconBranch, IconCheck, IconFile, IconPlus, IconTrash, IconUndo } from '../components/icons.tsx';
import { Button, Confidence, LinkButton, Loading, Notice, StateBadge, StatusBadge, Tabs, cx } from '../components/ui.tsx';
import { plainTitle, plural, when } from '../format.ts';
import type { AnswerScope, Route, WorkflowTab } from '../../shared/routes.ts';
import { explainError, useApp, type Problem } from '../state.tsx';
import { TARGET_LABEL } from './library.tsx';
import { ProjectChip } from './project-pick.tsx';
import { AnswerFlow, flowItems, type FlowItem } from './understanding.tsx';
import { AutomationTab } from './workflow-automation.tsx';
import { FilesTab, KnowledgeTab } from './workflow-knowledge.tsx';
import { tracePath } from '../../shared/workflow-trace.ts';
import { TraceInspector } from './trace-inspector.tsx';
import { SkillTest } from './skill-checks.tsx';
import { SkillPreview } from './skill-dialogs.tsx';
import { QuestionReview } from './question-review.tsx';
import { confirmReads, openQuestions } from '../../core/question-review.ts';
import { WorkflowReview } from './workflow-review.tsx';
import { StepsTab, type StepsCtx } from './workflow-steps.tsx';

const TARGET_HOME: Record<InstallTarget, string> = { claude: '~/.claude/skills', codex: '~/.codex/skills', agents: '~/.agents/skills' };
const TARGETS: InstallTarget[] = ['claude', 'agents', 'codex'];

type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; problem: Problem };

function numbering(items: StepItem[], into = new Map<string, string>()): Map<string, string> {
  for (const it of items) {
    if (it.kind === 'goto') continue;
    into.set(it.node.id, it.number);
    if (it.kind === 'decision') for (const b of it.branches) numbering(b.items, into);
  }
  return into;
}

/** Opens a workflow on a particular step, including on reload and browser Back. */
export function openWorkflowStep(navigate: (r: Route) => void, slug: string, nodeId: string) {
  navigate({ view: 'workflow', slug, tab: 'steps', nodeId });
}

export function WorkflowView({ saveBeforeExit, slug, tab, flow: requestedFlow, scope, nodeId, questionId }: { saveBeforeExit: { current: (() => Promise<boolean>) | null }; slug: string; tab: WorkflowTab; flow?: 'review' | 'answer'; scope?: AnswerScope; nodeId?: string; questionId?: string }) {
  const { api, navigate, attempt, notify, library, labels } = useApp();
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [wf, setWfState] = useState<Workflow | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [manualSelection, setSelected] = useState<string | null>(null);
  const selected = nodeId ?? manualSelection;
  useSearchTarget(tab === 'steps' && nodeId ? 'step-head-' + nodeId : undefined, Boolean(wf));
  const [save, setSave] = useState<SaveState>({ state: 'idle' });
  const [undoCount, setUndoCount] = useState(0);
  const [busy, setBusy] = useState<InstallTarget | 'approve' | 'delete' | null>(null);
  const [writing, setWriting] = useState(false);
  const [autoInstall, setAutoInstall] = useState<InstallTarget[]>([]);
  useEffect(() => {
    if (requestedFlow === 'review') void api.getSettings().then((s) => setAutoInstall(s.autoInstall)).catch(() => {});
  }, [api, requestedFlow]);
  const [askRemove, setAskRemove] = useState<InstallTarget | null>(null);
  const [askDelete, setAskDelete] = useState<string | null>(null);
  const [askDeleteWorkflow, setAskDeleteWorkflow] = useState(false);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; start: number; title: string } | null>(null);
  const [trail, setTrail] = useState<string[] | null>(null);
  const path = useMemo(() => wf && tracePath(wf, trail ?? []), [wf?.nodes, wf?.edges, trail]);
  const trace = trail && path;
  useEffect(() => {
    if (trail && (!trace || requestedFlow)) setTrail(null);
  }, [trail, trace, requestedFlow]);
  const [testing, setTesting] = useState(false);
  const [preview, setPreview] = useState(false);
  const [fullHeading, setFullHeading] = useState(false);
  const [clipped, setClipped] = useState(false);
  const heading = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!heading.current || fullHeading) return;
    const fields = [...heading.current.querySelectorAll<HTMLElement>('h1, .wf-summary')];
    const measure = () => setClipped(fields.some(el => el.scrollHeight > el.clientHeight + 1));
    const observer = new ResizeObserver(measure);
    fields.forEach(el => observer.observe(el));
    measure();
    return () => observer.disconnect();
  }, [wf?.title, wf?.summary, fullHeading]);
  const [expanded, setExpanded] = useState(false);
  const [graphW, setGraphW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('vl.graphWidth'));
      return v >= 240 ? v : 0;
    } catch {
      return 0;
    }
  });
  const bodyRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!nodeId && !questionId) tabRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  useEffect(() => {
    try {
      if (graphW) localStorage.setItem('vl.graphWidth', String(graphW));
      else localStorage.removeItem('vl.graphWidth');
    } catch {
      // Storage unavailable: the width just isn't remembered.
    }
  }, [graphW]);
  const clampGraph = (w: number) => {
    const body = bodyRef.current;
    return Math.round(Math.min(Math.max(w, 260), (body?.clientWidth ?? 1200) - 380));
  };
  const startDrag = (e: PointerEvent) => {
    const body = bodyRef.current;
    if (!body) return;
    e.preventDefault();
    const left = body.getBoundingClientRect().left;
    const move = (ev: PointerEvent) => setGraphW(clampGraph(ev.clientX - left));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-resizing');
    };
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const wfRef = useRef<Workflow | null>(null);
  const history = useRef<Workflow[]>([]);
  const savedVersion = useRef<number | undefined>(undefined);
  const acceptDetail = (d: WorkflowDetail) => {
    savedVersion.current = d.workflow.version;
    setDetail(d);
  };
  const saver = useRef<{ pending: Workflow | null; running: Promise<void> | null }>({ pending: null, running: null });

  const setWf = (next: Workflow) => {
    wfRef.current = next;
    setWfState(next);
  };

  const load = async () => {
    try {
      const d = await api.getWorkflow(slug);
      acceptDetail(d);
      setWf(d.workflow);
      setProblem(null);
    } catch (err) {
      setProblem(explainError(err, 'Go back to the Library and open the workflow again.'));
    }
  };
  useEffect(() => {
    void load();
  }, [slug]);

  // Another writer (a recording merged into this workflow, an approval elsewhere) bumps the version on disk: show it,
  // unless an edit of ours is on its way (its save then reports the conflict). Undo can't reach back past it.
  const refreshId = useRef(0);
  const refresh = async () => {
    if (saver.current.running || saver.current.pending) return;
    const request = ++refreshId.current;
    const versionAtStart = wfRef.current?.version;
    const d = await api.getWorkflow(slug).catch(() => null);
    if (!d || request !== refreshId.current || saver.current.running || saver.current.pending) return;
    if (wfRef.current?.version !== versionAtStart || (versionAtStart !== undefined && d.workflow.version < versionAtStart)) return;
    acceptDetail(d);
    if (wfRef.current && d.workflow.version !== wfRef.current.version) {
      history.current = [];
      setUndoCount(0);
      setWf(d.workflow);
    }
  };
  useEffect(() => api.on('library-changed', () => void refresh()), [slug]);

  // Saves run one at a time; only the newest pending edit is sent next.
  const drain = async () => {
    setSave({ state: 'saving' });
    while (saver.current.pending) {
      const next = saver.current.pending;
      saver.current.pending = null;
      try {
        const d = await api.saveWorkflow(next, savedVersion.current);
        acceptDetail(d);
      } catch (err) {
        saver.current.running = null;
        if (String(err instanceof Error ? err.message : err).includes(WORKFLOW_CHANGED)) {
          saver.current.pending = null;
          history.current = [];
          setUndoCount(0);
          await load();
          setSave({ state: 'idle' });
          notify({ kind: 'info', message: 'This workflow changed while it was open, so it was reloaded.', fix: 'Your last change wasn’t saved: make it again.' });
          return;
        }
        // Preserve the newest local edit across library refreshes until Retry succeeds.
        saver.current.pending ??= next;
        setSave({ state: 'error', problem: explainError(err, 'Your edits are kept on screen. Press Retry to save them again.') });
        return;
      }
    }
    saver.current.running = null;
    setSave({ state: 'saved' });
  };
  const queueSave = (next: Workflow) => {
    saver.current.pending = next;
    if (!saver.current.running) saver.current.running = drain();
  };
  // Actions that consume the saved workflow must stop if a write failed.
  const flush = async (expectedVersion?: number) => {
    while (saver.current.running) await saver.current.running;
    if (saver.current.pending || wfRef.current?.version !== savedVersion.current) {
      notify({ kind: 'info', message: 'Save your workflow first.', fix: 'Press Retry to save your edits.' });
      return false;
    }
    if (expectedVersion !== undefined && expectedVersion !== savedVersion.current) {
      notify({ kind: 'info', message: 'The workflow changed. Review its latest version.' });
      return false;
    }
    return true;
  };

  useLayoutEffect(() => {
    saveBeforeExit.current = async () => {
      if (!saver.current.running && !saver.current.pending) return true;
      return flush();
    };
    return () => { saveBeforeExit.current = null; };
  }, []);

  const apply = (edit: (w: Workflow) => Workflow) => {
    const cur = wfRef.current;
    if (!cur) return;
    const edited = edit(cur);
    const next = reviewAfterEdit(cur, edited);
    if (next === cur) return;
    history.current = [...history.current.slice(-49), cur];
    setUndoCount(history.current.length);
    setWf(next);
    queueSave(next);
  };

  const undo = () => {
    const prev = history.current.pop();
    const cur = wfRef.current;
    if (!prev || !cur) return;
    setUndoCount(history.current.length);
    const restored: Workflow = { ...prev, status: cur.status, approvedAt: cur.approvedAt, version: cur.version + 1, updatedAt: new Date().toISOString() };
    const next = reviewAfterEdit(cur, restored);
    setWf(next);
    queueSave(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('[role=dialog]') || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && history.current.length) {
        e.preventDefault();
        undo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const items = useMemo(() => (wf ? structure(wf) : []), [wf?.nodes, wf?.edges]);
  const numbers = useMemo(() => numbering(items), [items]);
  // What is known, assumed and needed: drives the Automation tab's panel, the graph's badges and the answer flow.
  const und = useMemo(() => (wf && detail ? understand(wf, detail.automation, detail.questions, detail.automationCurrent) : null), [wf, detail?.automation, detail?.questions, detail?.automationCurrent]);
  const flow = useMemo(() => {
    if (!und || !wf) return [];
    const stepOf = (id: string | null) => {
      const n = id ? wf.nodes.find((x) => x.id === id) : undefined;
      return n ? { nodeId: n.id, number: numbers.get(n.id) ?? '–', title: plainTitle(n.type === 'decision' ? n.question || n.title : n.title) } : null;
    };
    return flowItems(und, slug, stepOf);
  }, [und, numbers]);
  /** The answer flow: closed, or open at an item (null = from the first). */
  const resume = useRef<ReviewPosition | undefined>(undefined);
  useEffect(() => { if (requestedFlow !== 'review') resume.current = undefined; }, [requestedFlow, slug]);
  const [checking, setChecking] = useState<{ step?: string; question?: string } | null>(null);
  const [flowAt, setFlowAt] = useState<{ key: string | null } | null>(null);
  const found = useMemo(() => (wf ? validate(wf) : []), [wf?.nodes, wf?.edges]);
  const nodeIssues = useMemo(() => (wf ? issuesByNode(wf, found) : new Map<string, GraphIssue[]>()), [found]);
  const edgeIssues = useMemo(() => {
    const m = new Map<string, GraphIssue[]>();
    for (const i of found) if (i.edgeId) m.set(i.edgeId, [...(m.get(i.edgeId) ?? []), i]);
    return m;
  }, [found]);
  const problemNodes = useMemo(() => new Set([...nodeIssues.entries()].filter(([, l]) => l.some((i) => i.severity === 'error')).map(([id]) => id)), [nodeIssues]);

  if (!wf || !detail) {
    return (
      <div class="page">
        <ReturnLink />
        {problem ? <Notice tone="danger" title={problem.message} fix={problem.fix} actions={<Button onClick={() => void load()}>Try again</Button>} /> : <Loading />}
      </div>
    );
  }

  const errors = found.filter((i) => i.severity === 'error');

  const work = wf.nodes.filter((n) => n.type === 'action' || n.type === 'check' || n.type === 'decision');
  const stepCount = work.filter(n => n.type !== 'decision').length;
  const lowCount = work.filter((n) => !n.confirmed && n.confidence < LOW_CONFIDENCE).length;
  const meanConfidence = work.length ? work.reduce((a, n) => a + n.confidence, 0) / work.length : 1;
  const inFlow = new Set(numbers.keys());
  const orphans = wf.nodes.filter((n) => n.type !== 'start' && n.type !== 'end' && !inFlow.has(n.id));
  const installed = detail.installedTo;
  const saved = save.state !== 'saving' && save.state !== 'error' && detail.workflow.version === wf.version;

  const questions = openQuestions(wf, detail.questions);
  const closeReview = () => navigate({ view: 'workflow', slug, tab: 'steps' }, { replace: true });
  const startReview = () => { setExpanded(false); setTrail(null); navigate({ view: 'workflow', slug, tab: 'steps', flow: 'review' }); };
  const saveReviewedStep = async (id: string | string[], version: number, patch?: NodePatch) => {
    if (!await flush(version)) return;
    const before = wfRef.current;
    if (!before) return;
    const edit = Array.isArray(id) ? confirmReads(before, questions, detail.frames, id)
      : patch ? updateNode(before, id, patch) : confirmNode(before, id);
    if (edit === before) return detail;
    const next = patch && typeof id === 'string' ? unconfirmNode(edit, id) : edit;
    const d = await attempt(() => api.saveWorkflow(next, version), 'Check the latest workflow and try this step again.');
    if (!d) { await refresh(); return; }
    if (wfRef.current && wfRef.current.version > d.workflow.version) return;
    ++refreshId.current;
    history.current = [...history.current.slice(-49), before];
    setUndoCount(history.current.length);
    acceptDetail(d);
    setWf(d.workflow);
    return d;
  };
  const select = (id: string | null) => {
    setTrail(null);
    setSelected(id);
    if (nodeId || (id && tab !== 'steps')) navigate({ view: 'workflow', slug, tab: 'steps', ...(id ? { nodeId: id } : {}) }, { replace: true });
  };

  const approve = async (expectedVersion: number): Promise<WorkflowDetail | undefined> => {
    if (!await flush(expectedVersion)) return;
    setBusy('approve');
    const d = await attempt(() => api.approveWorkflow(slug, expectedVersion), 'Fix the problems listed on this page, then approve again.');
    setBusy(null);
    if (!d) { await refresh(); return undefined; }
    ++refreshId.current;
    acceptDetail(d);
    setWf(d.workflow);
    history.current = [];
    setUndoCount(0);
    notify({
      kind: 'success',
      message: d.installedTo.length ? `Approved and added to ${d.installedTo.map((t) => TARGET_LABEL[t]).join(', ')}.` : 'Approved. Add it to your agents with the buttons at the top.',
    });
    return d;
  };

  const install = async (target: InstallTarget) => {
    if (!await flush()) return;
    setBusy(target);
    const res = await attempt(() => api.installWorkflow(slug, [target]), `Check that ${TARGET_HOME[target]} exists and is writable, then try again.`);
    setBusy(null);
    if (!res) return;
    setDetail((d) => (d ? { ...d, installedTo: res } : d));
    notify({ kind: 'success', message: `Added to ${TARGET_LABEL[target]} (${TARGET_HOME[target]}/${slug}).` });
  };

  const uninstall = async (target: InstallTarget) => {
    setBusy(target);
    const res = await attempt(() => api.uninstallWorkflow(slug, [target]), `Inspect the installed copy at ${TARGET_HOME[target]}/${slug} and keep any edits you need.`);
    setBusy(null);
    setAskRemove(null);
    if (!res) return;
    setDetail((d) => (d ? { ...d, installedTo: res } : d));
    notify({ kind: 'success', message: `Removed from ${TARGET_LABEL[target]}.` });
  };

  const onTarget = (t: InstallTarget) => {
    if (installed.includes(t)) setAskRemove(t);
    else if (wf.status === 'draft') startReview();
    else void install(t);
  };

  const requestDelete = (id: string) => {
    const impact = deletionImpact(wf, id);
    if (impact.removed.length > 1) {
      setAskDelete(id);
      return;
    }
    const node = wf.nodes.find((n) => n.id === id);
    apply((w) => deleteNode(w, id));
    setSelected(null);
    notify({ kind: 'info', message: `Deleted “${plainTitle(node?.title ?? 'step')}”. The steps around it are reconnected.`, action: { label: 'Undo', run: undo } });
  };

  const deleteWorkflow = async () => {
    if (!await flush()) return;
    setBusy('delete');
    const ok = await attempt(() => api.deleteWorkflow(slug).then(() => true), `Close any app using the workflow folder, then try again — or delete it in ${labels.fileManager}.`);
    setBusy(null);
    if (!ok) return;
    notify({ kind: 'success', message: `Deleted “${wf.title}”${installed.length ? ' and removed it from your agents' : ''}.` });
    navigate({ view: 'library' }, { replace: true });
  };

  // The brief is written for the saved workflow, so pending edits are saved first.
  const writeBrief = async () => {
    if (!await flush()) return;
    setWriting(true);
    const d = await attempt(() => api.refreshAutomation(slug), 'Check Settings → Engines, then press Write the brief again.');
    setWriting(false);
    if (!d) return;
    await refresh();
    const open = d.questions.filter((q) => q.status === 'open').length;
    notify({
      kind: 'success',
      message: `Automation brief written.${d.automation?.dryRun ? ` Dry run: ${d.automation.dryRun.verdict === 'ready' ? 'ready' : d.automation.dryRun.verdict === 'needs-answers' ? 'needs answers' : 'not ready'}.` : ''}${open ? ` ${plural(open, 'question')} for you.` : ''}`,
    });
  };

  // An answer becomes Q&A knowledge on the workflow: take the saved workflow back (undo starts afresh, as after approving).
  const takeAnswered = async (save: () => Promise<WorkflowDetail>): Promise<boolean> => {
    if (!await flush()) return false;
    const d = await attempt(save, 'Try again in a moment; your answer is still in the box.');
    if (!d) return false;
    acceptDetail(d);
    setWf(d.workflow);
    history.current = [];
    setUndoCount(0);
    return true;
  };
  /** From the answer flow or the panel: a question on file, or a dry-run assumption that becomes one as it is settled. */
  const answerItem = (item: FlowItem, answer: string): Promise<boolean> =>
    takeAnswered(() =>
      item.question
        ? api.answerQuestion(slug, item.question.id, answer, wf.version)
        : api.settleAssumption(slug, { nodeId: item.step?.nodeId ?? null, assumption: item.assumption?.text ?? '', confidence: item.assumption?.confidence ?? null, because: item.assumption?.because ?? null, answer }),
    );
  const confirmItem = async (item: FlowItem): Promise<boolean> => {
    if (!item.assumption) return false;
    const ok = await answerItem(item, item.assumption.text);
    if (ok) notify({ kind: 'success', message: 'Confirmed. It’s now knowledge on its step, with your name.' });
    return ok;
  };
  const answerQuestion = async (q: OwnerQuestion, answer: string): Promise<boolean> => {
    if (!(await takeAnswered(() => api.answerQuestion(slug, q.id, answer, wf.version)))) return false;
    notify({ kind: 'success', message: 'Answered. It’s now Q&A knowledge on this workflow, so agents can follow it.', action: { label: 'Show', run: () => navigate({ view: 'workflow', slug, tab: 'knowledge' }, { replace: true }) } });
    return true;
  };
  const dismissQuestion = async (q: OwnerQuestion, quiet = false): Promise<boolean> => {
    const d = await attempt(() => api.dismissQuestion(slug, q.id), 'Try again in a moment.');
    if (!d) return false;
    setDetail((cur) => (cur ? { ...cur, questions: d.questions, automation: d.automation, automationCurrent: d.automationCurrent } : d));
    if (!quiet) notify({ kind: 'info', message: 'Question dismissed.' });
    return true;
  };

  const ctx: StepsCtx = {
    wf,
    frames: detail.frames,
    evidenceSpeakers: detail.evidenceSpeakers,
    project: detail.project,
    stepNotes: wf.status === 'approved' && wf.version === detail.workflow.version ? detail.stepNotes : [],
    selected,
    onSelect: select,
    apply,
    nodeIssues,
    edgeIssues,
    openLightbox: (list, start, title) => setLightbox({ items: list, start, title }),
    requestDelete,
  };

  const sources = wf.sources.map((s) => ({ ...s, exists: !!library?.recordings.some((r) => r.id === s.recordingId) }));
  const askDeleteImpact = askDelete ? deletionImpact(wf, askDelete) : null;
  const askDeleteNode = askDelete ? wf.nodes.find((n) => n.id === askDelete) : undefined;

  return (
    <div class="wf-page">
      {checking && saved ? <QuestionReview key={slug} detail={detail} questions={questions} step={checking.step} question={checking.question}
        onClose={() => setChecking(null)} onUpdate={d => {
          if (wfRef.current && wfRef.current.version > d.workflow.version) return;
          ++refreshId.current;
          resume.current = afterQuestionReview(resume.current, wf, d.workflow);
          acceptDetail(d);
          setWf(d.workflow);
          history.current = [];
          setUndoCount(0);
        }} /> : requestedFlow === 'review' && saved ? <WorkflowReview resume={resume.current} questions={questions} onQuestions={position => {
          resume.current = position;
          setChecking({ step: position.queue[position.index] });
        }} detail={detail} numbers={numbers} autoInstall={autoInstall} onSave={saveReviewedStep} onApprove={approve} onInstall={install} onTest={() => { closeReview(); setTesting(true); }} onClose={closeReview} onProjectFolders={detail.project ? () => navigate({ view: 'project', slug: detail.project!.slug, tab: 'agents', skill: detail.workflow.slug }) : undefined}
        onInspect={(id) => { setSelected(id ?? null); closeReview(); }} /> : null}
      {!checking && (flowAt || requestedFlow === 'answer') ? (
        <AnswerFlow
          key={scope ?? 'all'}
          scope={scope}
          items={flow}
          startKey={flowAt?.key ?? undefined}
          onCheckProject={saved ? question => setChecking({ question }) : undefined}
          onAnswer={answerItem}
          onDismiss={(item) => (item.question ? dismissQuestion(item.question, true) : Promise.resolve(false))}
          onClose={() => { setFlowAt(null); if (requestedFlow === 'answer') navigate({ view: 'workflow', slug, tab }, { replace: true }); }}
          onShowKnowledge={() => navigate({ view: 'workflow', slug, tab: 'knowledge' })}
        />
      ) : null}
      {testing && saved && !requestedFlow && <SkillTest key={detail.workflow.version} detail={detail}
        onClose={() => setTesting(false)}
        onTrace={edges => { setTesting(false); setExpanded(false); setTrail(edges); }}
        onInspect={id => { setTesting(false); setExpanded(false); select(id); }}
        onReview={() => { setTesting(false); startReview(); }}
        onAutomation={() => { setTesting(false); setExpanded(false); setTrail(null); navigate({view:'workflow', slug,tab:'automation'}, {replace:true}); }}/>}
      {preview && <SkillPreview detail={detail} onClose={() => setPreview(false)}
        onReview={() => { setPreview(false); startReview(); }}
        onFiles={() => { setPreview(false); setExpanded(false); setTrail(null); navigate({ view: 'workflow', slug, tab: 'files' }, { replace: true }); }}/>}
      <header ref={heading} class={cx('wf-head', fullHeading && 'is-full')}>
        <ReturnLink />
        <div class="wf-title-row">
          <h1>{wf.title}</h1>
          <StatusBadge status={wf.status} />
          {detail.project ? <ProjectChip slug={detail.project.slug} title={detail.project.title} link /> : null}
          <span class="spacer" />
          <SaveIndicator save={save} onRetry={() => wfRef.current && queueSave(wfRef.current)} onDiscard={() => {
            if (saver.current.running) return;
            saver.current.pending = null;
            history.current = [];
            setUndoCount(0);
            setWf(detail.workflow);
            setSave({ state: 'idle' });
            void refresh();
          }} />
          {undoCount ? (
            <Button variant="ghost" size="sm" icon={<IconUndo size={14} />} title={`Undo (${api.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'})`} onClick={undo}>
              Undo
            </Button>
          ) : null}
          <div class="wf-skill-actions">
            {!!questions.length && <Button size="sm" variant="ghost" icon={<IconChat size={15} />} disabled={!saved}
              title="Check open questions against project knowledge and recording evidence" onClick={() => setChecking({})}>{plural(questions.length, 'question')}</Button>}
            <Button variant="ghost" class="check-skill" icon={<IconBranch size={15} />} disabled={!saved} onClick={() => setTesting(true)}
              title="Check each path and compare agent replies">Test skill</Button>
            <Button icon={<IconFile size={15} />} class="preview-skill"
              disabled={!saved}
              title="Preview the saved skill and its SKILL.md instructions" onClick={() => setPreview(true)}>Preview skill</Button>
            {wf.status === 'draft' && <Button variant="primary" icon={<IconCheck size={15} />} disabled={!saved} onClick={startReview}>
              Review workflow
            </Button>}
          </div>
        </div>
        <p class="wf-summary">{wf.summary}</p>
        {(clipped || fullHeading) && <button type="button" class="link wf-disclosure" aria-expanded={fullHeading} onClick={() => setFullHeading(!fullHeading)}>
          {fullHeading ? 'Show less' : 'Show full title and summary'}
        </button>}
        <div class="wf-meta-row">
          <div class="wf-meta">
            <span>{plural(stepCount, 'step')}</span>
            {work.some((n) => n.type === 'decision') ? <span>{plural(work.filter((n) => n.type === 'decision').length, 'decision')}</span> : null}
            <span class="wf-meta-conf">
              <Confidence value={meanConfidence} />
            </span>
            {lowCount ? <button class="link is-warn" type="button" title="Open the first low-confidence step" onClick={() => {
              const first = work.find(n => !n.confirmed && n.confidence < LOW_CONFIDENCE);
              if (first) { setExpanded(false); select(first.id); }
            }}>{lowCount} to check</button> : null}
            {und && und.steps.ready + und.steps.assumed + und.steps.needsYou > 0 ? (
              <button type="button" class="wf-ready" title="Where this stands for an agent — open Automation" onClick={() => { setTrail(null); setExpanded(false); navigate({ view: 'workflow', slug, tab: 'automation' }); }}>
                {und.steps.ready ? (
                  <span class="is-ready">
                    <i />
                    {und.steps.ready} clear
                  </span>
                ) : null}
                {und.steps.assumed ? (
                  <span class="is-assumed">
                    <i />
                    {und.steps.assumed} assumed
                  </span>
                ) : null}
                {und.steps.needsYou ? (
                  <span class="is-needs">
                    <i />
                    {und.steps.needsYou} {und.steps.needsYou === 1 ? 'needs' : 'need'} you
                  </span>
                ) : null}
              </button>
            ) : null}
            {wf.apps.length ? <span>{wf.apps.join(', ')}</span> : null}
            {sources.map((s) =>
              s.exists ? (
                <LinkButton key={s.recordingId} onClick={() => navigate({ view: 'recording', id: s.recordingId })}>
                  From “{s.title}”
                </LinkButton>
              ) : (
                <span key={s.recordingId}>From “{s.title}”</span>
              ),
            )}
            {wf.status === 'approved' && wf.approvedAt ? <span>Approved {when(wf.approvedAt)}</span> : null}
          </div>
          {wf.status === 'approved' || installed.length ? <div class="agents" role="group" aria-label="Add to agents">
            <span class="agents-label">Add skill to</span>
            {TARGETS.filter((t) => installed.includes(t) || (t !== 'codex' && wf.status === 'approved')).map((t) => (
              <Button
                key={t}
                size="sm"
                variant={installed.includes(t) ? 'secondary' : 'ghost'}
                class={cx('agent-btn', installed.includes(t) && 'is-installed')}
                busy={busy === t}
                pressed={installed.includes(t)}
                icon={installed.includes(t) ? <IconCheck size={13} /> : <IconPlus size={13} />}
                title={installed.includes(t) ? `In ${TARGET_HOME[t]} — click to remove` : `Copy to ${TARGET_HOME[t]}`}
                disabled={!installed.includes(t) && !saved}
                onClick={() => onTarget(t)}
              >
                {TARGET_LABEL[t]}
              </Button>
            ))}
          </div> : null}
        </div>
        {errors.length || found.length ? <IssuesBar issues={found} wf={wf} numbers={numbers} onShow={(id) => select(id)} /> : null}
      </header>

      <div class={cx("wf-body", expanded && "is-map-only")} ref={bodyRef} style={!expanded && graphW ? { gridTemplateColumns: `clamp(260px, ${graphW}px, 100% - 380px) 0 minmax(0, 1fr)` } : undefined}>
        <section class="wf-graph-pane" aria-label="Graph">
          <WorkflowGraph
            wf={wf}
            selected={selected}
            onSelect={select}
            path={path}
            history={trail}
            setHistory={setTrail}
            expanded={expanded}
            onExpand={() => setExpanded(!expanded)}
            problems={problemNodes}
            numbers={numbers}
            readiness={und && (detail.automation || detail.questions.length) ? und.readiness : undefined}
          />
        </section>
        <div
          class="wf-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the graph"
          tabIndex={0}
          onPointerDown={startDrag}
          onDblClick={() => setGraphW(0)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const cur = graphW || (bodyRef.current?.querySelector<HTMLElement>('.wf-graph-pane')?.offsetWidth ?? 420);
            setGraphW(clampGraph(cur + (e.key === 'ArrowRight' ? 32 : -32)));
          }}
        />
        {trace && trail ? <TraceInspector detail={detail} wf={wf} trace={trace} numbers={numbers}
          onMove={setTrail} onInspect={() => select(trace.current.type === 'start' || trace.complete ? null : trace.current.id)}/> :
        <section class="wf-tabs-pane">
          <div class="wf-tabs-bar">
            <Tabs
              label="Workflow sections"
              value={tab}
              onChange={(t) => navigate({ view: 'workflow', slug, tab: t }, { replace: true })}
              tabs={[
                { value: 'steps', label: 'Steps', count: stepCount },
                { value: 'knowledge', label: 'Knowledge', count: wf.knowledge.length },
                { value: 'automation', label: 'Automation', count: detail.questions.filter((q) => q.status === 'open').length },
                { value: 'files', label: 'Files', count: detail.files.length },
              ]}
            />
            <Button size="sm" variant="danger-quiet" icon={<IconTrash size={14} />} label="Delete workflow" title="Delete workflow" onClick={() => setAskDeleteWorkflow(true)} />
          </div>
          <div class="wf-tab-content" role="tabpanel" ref={tabRef}>
            {tab === 'steps' ? <StepsTab items={items} orphans={orphans} ctx={ctx} /> : null}
            {tab === 'knowledge' ? <KnowledgeTab wf={wf} numbers={numbers} onShowStep={(id) => select(id)} /> : null}
            {tab === 'automation' ? (
              <AutomationTab
                questionId={questionId}
                detail={detail}
                wf={wf}
                numbers={numbers}
                onShowStep={(id) => select(id)}
                writing={writing}
                onWrite={() => void writeBrief()}
                onAnswer={answerQuestion}
                onDismiss={dismissQuestion}
                und={und}
                flow={flow}
                onStartFlow={(key) => setFlowAt({ key: key ?? null })}
                onConfirm={confirmItem}
                onShowKnowledge={() => navigate({ view: 'workflow', slug, tab: 'knowledge' })}
              />
            ) : null}
            {tab === 'files' ? <FilesTab detail={detail} saved={saved} onReview={startReview} /> : null}
          </div>
        </section>}
      </div>

      {askRemove ? (
        <Dialog
          title={`Remove from ${TARGET_LABEL[askRemove]}?`}
          onClose={() => setAskRemove(null)}
          actions={
            <>
              <Button onClick={() => setAskRemove(null)} autoFocus>
                Keep it
              </Button>
              <Button variant="danger" busy={busy === askRemove} onClick={() => void uninstall(askRemove)}>
                Remove
              </Button>
            </>
          }
        >
          <p>
            The copy in <code>{TARGET_HOME[askRemove]}/{slug}</code> is deleted. The workflow stays in your library, and you can add it again any time.
          </p>
        </Dialog>
      ) : null}

      {askDelete && askDeleteImpact && askDeleteNode ? (
        <Dialog
          title={askDeleteNode.type === 'decision' ? 'Delete this decision?' : 'Delete this step?'}
          tone="danger"
          onClose={() => setAskDelete(null)}
          actions={
            <>
              <Button onClick={() => setAskDelete(null)} autoFocus>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const id = askDelete;
                  setAskDelete(null);
                  setSelected(null);
                  apply((w) => deleteNode(w, id));
                  notify({ kind: 'info', message: `Deleted ${plural(askDeleteImpact.removed.length, 'step')}.`, action: { label: 'Undo', run: undo } });
                }}
              >
                Delete {plural(askDeleteImpact.removed.length, 'step')}
              </Button>
            </>
          }
        >
          {askDeleteNode.type === 'decision' ? (
            <p>
              Only the first branch{askDeleteImpact.keptBranch ? <> (“{askDeleteImpact.keptBranch}”)</> : null} is kept, and its steps follow straight on. These steps are only in the other branches and are deleted too:
            </p>
          ) : (
            <p>These steps can only be reached through it and are deleted too:</p>
          )}
          <ul class="dialog-list">
            {askDeleteImpact.removed
              .filter((n) => n.id !== askDelete)
              .map((n: WorkflowNode) => (
                <li key={n.id}>
                  <span class="muted">{numbers.get(n.id) ?? '–'}</span> {plainTitle(n.title)}
                </li>
              ))}
          </ul>
          <p class="muted">You can undo this.</p>
        </Dialog>
      ) : null}

      {askDeleteWorkflow ? (
        <Dialog
          title={`Delete “${wf.title}”?`}
          tone="danger"
          onClose={() => setAskDeleteWorkflow(false)}
          actions={
            <>
              <Button onClick={() => setAskDeleteWorkflow(false)} autoFocus>
                Keep it
              </Button>
              <Button variant="danger" busy={busy === 'delete'} onClick={() => void deleteWorkflow()}>
                Delete workflow
              </Button>
            </>
          }
        >
          <p>
            The workflow pack is deleted from the library{installed.length ? <> and removed from {installed.map((t) => TARGET_LABEL[t]).join(', ')}</> : null}. The recordings it came from are kept, so you can process them again.
          </p>
        </Dialog>
      ) : null}

      {lightbox ? <Lightbox items={lightbox.items} start={lightbox.start} title={lightbox.title} onClose={() => setLightbox(null)} /> : null}
    </div>
  );

}


function SaveIndicator({ save, onRetry, onDiscard }: { save: SaveState; onRetry: () => void; onDiscard: () => void }) {
  if (save.state === 'saving')
    return (
      <span class="save-state" role="status">
        <StateBadge busy tone="accent">Saving…</StateBadge>
      </span>
    );
  if (save.state === 'saved')
    return (
      <span class="save-state is-saved" role="status">
        <StateBadge tone="success">Saved</StateBadge>
      </span>
    );
  if (save.state === 'error')
    return (
      <span class="save-state is-error" role="alert" title={save.problem.fix}>
        <StateBadge tone="danger">Not saved</StateBadge> {save.problem.message}
        <Button size="sm" variant="ghost" onClick={onRetry}>
          Retry
        </Button>
        <Button size="sm" variant="ghost" onClick={onDiscard}>Discard unsaved changes</Button>
      </span>
    );
  return null;
}

function IssuesBar({ issues, wf, numbers, onShow }: { issues: GraphIssue[]; wf: Workflow; numbers: Map<string, string>; onShow: (id: string) => void }) {
  const errors = issues.filter((i) => i.severity === 'error');
  const nodeOf = (i: GraphIssue) => i.nodeId ?? (i.edgeId ? (wf.edges.find((e) => e.id === i.edgeId)?.from ?? null) : null);
  return (
    <div class={cx('issues', errors.length ? 'is-error' : 'is-warning')} role={errors.length ? 'alert' : 'status'}>
      <div class="issues-title">
        <IconAlert size={15} />
        {errors.length ? `${plural(errors.length, 'problem')} to fix before approving` : plural(issues.length, 'note')}
      </div>
      <ul>
        {issues.slice(0, 6).map((i, k) => {
          const id = nodeOf(i);
          return (
            <li key={k}>
              <span>{i.message}</span>
              {id && id !== 'start' ? (
                <LinkButton onClick={() => onShow(id)}>
                  Show {numbers.get(id) ? `step ${numbers.get(id)}` : 'step'}
                </LinkButton>
              ) : null}
            </li>
          );
        })}
        {issues.length > 6 ? <li class="muted">and {issues.length - 6} more</li> : null}
      </ul>
    </div>
  );
}

