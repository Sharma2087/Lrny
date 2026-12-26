// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Project: one knowledge base built from every recording filed under it. Editable name and description, the counts,
// and three tabs — Knowledge (facts to review), Questions (for the owner, and unanswered ones from meetings) and
// Recordings (with the workflows made from them).
import { ReturnLink } from '../components/return-link.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import { inboxTotal, listInbox, type InboxKind } from '../../core/inbox.ts';
import { flowItems } from '../../core/answer-items.ts';
import { FactReviewFlow } from './fact-review.tsx';
import { factCounts, readyFacts, readySnapshot } from '../../core/knowledge.ts';
import type { AgentFolderLink, AgentFolderOptions, FactReview, ProjectDetail, ProjectQuestion } from '../../shared/api.ts';
import { Dialog } from '../components/dialog.tsx';
import { IconChat, IconCheck, IconFolder, IconPlus, IconRefresh, IconTrash } from '../components/icons.tsx';
import { Button, Checkbox, EmptyState, LinkButton, Loading, Notice, QuietInput, Select, StateBadge, StatusBadge, Tabs, cx } from '../components/ui.tsx';
import { duration, plainTitle, plural, when } from '../format.ts';
import type { AnswerScope, FactScope, ProjectTab } from '../../shared/routes.ts';
import { explainError, useApp, type Problem } from '../state.tsx';
import { RecordingRow, WorkflowCard } from './library.tsx';
import { OwnerQuestionList } from './owner-questions.tsx';
import { ProjectFileExport } from './project-file-export.tsx';
import { workspaceStarters } from '../../shared/project-scope.ts';
import { CreateSkill } from './skill-dialogs.tsx';
import { ProjectHandoffs } from './project-handoffs.tsx';
import { AskTab } from './project-ask.tsx';
import { ProjectKnowledge, type FactFilter } from './project-knowledge.tsx';
import { AnswerFlow, ReadinessBar, type FlowItem } from './understanding.tsx';
import { openWorkflowStep } from './workflow.tsx';

const REVIEW_DONE: Partial<Record<FactReview['type'], string>> = {
  approve: 'Approved. Agents can use it now.',
  reject: 'Rejected. Agents won’t see it; it stays under All, where you can reopen it.',
  reopen: 'Back to draft. Agents won’t see it until you approve it again.',
  edit: 'Saved as a new version. The old wording is kept in its history.',
  'accept-change': 'Change accepted. Approve it when you’re ready.',
};

function folderNeedsAttention(link: AgentFolderLink): boolean {
  return !!link.error || link.skipped.some(item => item.reason !== 'not approved yet');
}

export function ProjectView({ slug, tab, skill, flow: requestedFlow, scope, factId, askId }: { slug: string; tab: ProjectTab; skill?: string; factId?: string; askId?: string; flow?: 'review' | 'answer'; scope?: FactScope | AnswerScope }) {
  const { api, navigate, attempt, notify, labels, processing, library } = useApp();
  const [detail, showDetail] = useState<ProjectDetail | null>(null);
  const request = useRef(0);
  const setDetail = (data: ProjectDetail) => {
    ++request.current;
    showDetail(data);
  };
  const [flowOpen, setFlowOpen] = useState(false);
  /** 'add', 'sync', or the path of the folder being changed. */
  const [folderBusy, setFolderBusy] = useState<string | null>(null);
  const [askUnlink, setAskUnlink] = useState<string | null>(null);
  /** The question the reasoning engine is answering right now. */
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [filter, setFilter] = useState<FactFilter | null>(null);
  const [busy, setBusy] = useState<'delete' | 'ready' | null>(null);
  const [addRecording, setAddRecording] = useState(false);
  const [packOpen, setPackOpen] = useState(false);
  const [askDelete, setAskDelete] = useState(false);

  const load = async () => {
    const current = ++request.current;
    try {
      const data = await api.getProject(slug);
      if (request.current !== current) return;
      showDetail(data);
      setProblem(null);
    } catch (err) {
      if (request.current !== current) return;
      setProblem(explainError(err, 'Go back to the Library and open the project again.'));
    }
  };
  useEffect(() => {
    void load();
    const refreshReports = () => { if (!document.querySelector('[role="dialog"]')) void load(); };
    window.addEventListener('focus', refreshReports);
    const offLibrary = api.on('library-changed', () => void load());
    const offFolders = api.on('folders-synced', () => void load());
    return () => { window.removeEventListener('focus', refreshReports); offLibrary(); offFolders(); };
  }, [slug]);

  if (!detail) {
    return (
      <div class="page">
        <ReturnLink />
        {problem ? <Notice tone="danger" title={problem.message} fix={problem.fix} actions={<Button onClick={() => void load()}>Try again</Button>} /> : <Loading />}
      </div>
    );
  }

  const p = detail.project;
  const counts = factCounts(p);
  const factInbox = listInbox([], [p]);
  const reviewCount = inboxTotal(factInbox);
  const workflowSlugs = new Set(detail.workflows.map(w => w.slug));
  const projectInbox = [...factInbox, ...(library?.inbox ?? []).filter(item => item.route.view === 'workflow' && workflowSlugs.has(item.route.slug))];
  const countKind = (kind: InboxKind) => inboxTotal(projectInbox.filter(item => item.kind === kind));
  const ordinaryQuestions = countKind('questions');
  const assumptions = countKind('assumptions');
  const drafts = countKind('facts');
  const flagged = countKind('flagged');
  const openFacts = (what: FactScope) => navigate({ view: 'project', slug, tab: 'knowledge', flow: 'review', scope: what });
  const openAnswers = (what: AnswerScope) => navigate({ view: 'project', slug, tab: what === 'questions' ? 'questions' : 'automation', flow: 'answer', scope: what });
  // Until the person picks a filter: what needs review, if anything does.
  const shownFilter: FactFilter = factId ? 'all' : filter ?? (flagged ? 'flagged' : drafts ? 'review' : 'all');
  const go = (t: ProjectTab) => navigate({ view: 'project', slug, tab: t }, { replace: true });
  const showFacts = (f: FactFilter) => {
    setRecent([]);
    setFilter(f);
    go('knowledge');
  };

  const update = async (patch: { title?: string; description?: string }) => {
    const d = await attempt(() => api.updateProject(slug, patch), patch.title !== undefined ? 'Type a name for the project, or press Escape to keep the old one.' : 'Try again in a moment.');
    if (d) setDetail(d);
  };

  const saveReview = async (factId: string, r: FactReview) => {
    const d = await attempt(() => api.reviewFact(slug, factId, r), 'Reopen the project and check the latest wording.');
    if (d) setDetail(d);
    return d;
  };
  const review = async (factId: string, r: FactReview): Promise<boolean> => {
    const d = await saveReview(factId, r);
    if (!d) return false;
    const message =
      r.type === 'resolve'
        ? r.keep === 'both'
          ? 'Both facts are kept. Approve each one when you’re ready.'
          : `Kept ${r.keep === 'this' ? 'this fact' : 'the other fact'}; the one it contradicted is rejected.`
        : (REVIEW_DONE[r.type] ?? 'Saved.');
    if (r.type !== 'edit' || d.project.facts.find((f) => f.id === factId)?.version !== p.facts.find((f) => f.id === factId)?.version) notify({ kind: 'success', message });
    return true;
  };

  const approveReady = async () => {
    setBusy('ready');
    const n = readyFacts(p).length;
    const d = await attempt(() => api.approveReadyFacts(slug, readySnapshot(p)), 'Reopen the project and check the current drafts.');
    setBusy(null);
    if (!d) { await load(); return; }
    setDetail(d);
    const flagged = factCounts(d.project).flagged;
    notify({ kind: 'success', message: `Approved ${plural(n, 'fact')}. Agents can use ${n === 1 ? 'it' : 'them'} now${flagged ? `; ${plural(flagged, 'flagged fact')} still ${flagged === 1 ? 'waits' : 'wait'} for you` : ''}.` });
  };

  const remove = async () => {
    setBusy('delete');
    const ok = await attempt(() => api.deleteProject(slug).then(() => true), `Close any app using the project folder, then try again — or delete it in ${labels.fileManager}.`);
    setBusy(null);
    setAskDelete(false);
    if (!ok) return;
    notify({ kind: 'success', message: detail.recordings.length ? `Deleted “${p.title}”. Its recordings and workflows stay in the library.` : `Deleted “${p.title}”.` });
    navigate({ view: 'library' }, { replace: true });
  };

  const answer = async (q: ProjectQuestion, text: string): Promise<boolean> => {
    const d = await attempt(() => api.answerQuestion(q.slug, q.question.id, text), 'Try again in a moment; your answer is still in the box.');
    if (!d) return false;
    notify({ kind: 'success', message: `Answer saved on “${q.workflowTitle}”. Only approved workflows are shared with agents.` });
    await load();
    return true;
  };
  // Everything across the project's workflows that one answer settles: what blocks an agent first, then the
  // assumptions from the shakiest up.
  const flow: FlowItem[] = detail.readiness.flatMap(r => {
    const questions = detail.questions.filter(q => q.slug === r.slug && q.question.status === 'open');
    const stepOf = (nodeId: string | null): FlowItem['step'] => {
      if (!nodeId) return null;
      const step = questions.find(q => q.step?.nodeId === nodeId)?.step;
      const title = step?.title ?? r.assumedSteps[nodeId];
      return title ? { nodeId, number: step?.number ?? '', title: plainTitle(title) } : null;
    };
    return flowItems({ needs: questions.map(q => q.question), assumed: r.assumed }, r.slug, stepOf, r.title);
  }).sort((a, b) => Number(Boolean(a.assumption)) - Number(Boolean(b.assumption)) || (a.assumption?.confidence ?? 0) - (b.assumption?.confidence ?? 0));
  const answerItem = async (item: FlowItem, text: string): Promise<boolean> => {
    const d = await attempt(
      () =>
        item.question
          ? api.answerQuestion(item.slug, item.question.id, text)
          : api.settleAssumption(item.slug, { nodeId: item.step?.nodeId ?? null, assumption: item.assumption?.text ?? '', confidence: item.assumption?.confidence ?? null, because: item.assumption?.because ?? null, answer: text }),
      'Try again in a moment; your answer is still in the box.',
    );
    if (!d) return false;
    await load();
    return true;
  };
  const dismissItem = async (item: FlowItem): Promise<boolean> => {
    if (!item.question) return false;
    const d = await attempt(() => api.dismissQuestion(item.slug, item.question?.id ?? ''), 'Try again in a moment.');
    if (!d) return false;
    await load();
    return true;
  };
  const ask = async (question: string): Promise<boolean> => {
    setAsking(question);
    const d = await attempt(() => api.askProject(slug, question), 'Check the reasoning engine in Settings → Engines, then ask again. Your question is still in the box.');
    setAsking(null);
    if (!d) return false;
    setDetail(d);
    return true;
  };
  const resolveAsk = async (askId: string, answer: string): Promise<boolean> => {
    const d = await attempt(() => api.resolveAsk(slug, askId, answer), 'Try again in a moment; your text is still in the box.');
    if (!d) return false;
    setDetail(d);
    notify({ kind: 'success', message: 'Added as approved knowledge, with your name and today’s date. Agents can use it now.' });
    return true;
  };
  const folderChange = async (key: string, run: () => Promise<ProjectDetail>, fix: string): Promise<ProjectDetail | null> => {
    setFolderBusy(key);
    const d = await attempt(run, fix);
    setFolderBusy(null);
    if (d) setDetail(d);
    return d ?? null;
  };
  const addFolder = async () => {
    const folder = await attempt(() => api.pickFolder(), 'Try again in a moment.');
    if (!folder) return;
    const d = await folderChange('add', () => api.linkAgentFolder(slug, folder, {}), 'Choose the folder of a repo or workspace that you can write to — not your home folder itself.');
    const link = d?.agentFolders.find((l) => l.path === folder);
    if (link?.error) notify({ kind: 'error', message: 'Folder linked, but sync failed.', fix: 'Check the folder details and choose Sync now to retry.' });
    else if (link && folderNeedsAttention(link)) notify({ kind: 'info', message: 'Folder linked. Open the list of skipped items to see what needs attention.' });
    else if (link) notify({ kind: 'success', message: link.counts.workflows + link.counts.knowledge ? 'Saved there as skills. Review the sync result here after approvals or changes.' : 'Folder linked. Workflows and knowledge sync after approval. Choose a destination separately for meeting handoffs.' });
  };
  const syncFolders = async () => {
    const d = await folderChange('sync', () => api.syncAgentFolders(slug), 'Check that the folders still exist and can be written to, then try again.');
    if (d) notify(d.agentFolders.some(folderNeedsAttention) ? { kind: 'info', message: 'Sync finished with items to review. Check the affected folder below.' } : { kind: 'success', message: 'Up to date.' });
  };
  const folderOption = (path: string, patch: Partial<AgentFolderOptions>) => folderChange(path, () => api.linkAgentFolder(slug, path, patch), 'Try again in a moment.');
  const decisionRecords = async (path: string) => {
    setFolderBusy(`adr:${path}`);
    const r = await attempt(() => api.writeDecisionRecords(slug, path), 'Check that the folder still exists and can be written to, then try again.');
    setFolderBusy(null);
    if (r) notify({ kind: 'success', message: r.written.length ? `Wrote ${plural(r.written.length, 'decision record')} to docs/adr${r.kept.length ? `; ${r.kept.length} unchanged` : ''}.` : 'The decision records in docs/adr are up to date.', action: { label: labels.reveal, run: () => void api.revealPath(r.dir) } });
  };
  const unlinkFolder = async () => {
    if (!askUnlink) return;
    const path = askUnlink;
    const d = await folderChange(path, () => api.unlinkAgentFolder(slug, path), 'Close anything that has files open in that folder, then try again.');
    setAskUnlink(null);
    if (d) notify({ kind: 'success', message: 'Folder unlinked. Automatic updates have stopped.' });
  };
  const dismiss = async (q: ProjectQuestion): Promise<boolean> => {
    const d = await attempt(() => api.dismissQuestion(q.slug, q.question.id), 'Try again in a moment.');
    if (!d) return false;
    notify({ kind: 'info', message: 'Dismissed. Agents can ask again if it comes up.' });
    await load();
    return true;
  };

  const countItems: { label: string; value: number; tone?: string; onClick: () => void; title: string }[] = [
    { label: 'Approved', value: counts.approved, onClick: () => showFacts('approved'), title: 'Facts agents can see' },
    { label: 'Draft facts', value: drafts, tone: drafts ? 'warning' : undefined, onClick: () => drafts ? openFacts('drafts') : showFacts('review'), title: 'Review unflagged drafts' },
    { label: 'Flagged', value: flagged, tone: flagged ? 'danger' : undefined, onClick: () => flagged ? openFacts('flagged') : showFacts('flagged'), title: 'Contradictions and changes to settle' },
    { label: 'Possibly stale', value: counts.stale, tone: counts.stale ? 'warning' : undefined, onClick: () => showFacts('approved'), title: 'Approved, but not confirmed for 120 days' },
    { label: 'Recordings', value: detail.recordings.length, onClick: () => go('recordings'), title: 'Recordings filed under this project' },
    { label: 'Workflows', value: detail.workflows.length, onClick: () => go('recordings'), title: 'Workflows made from those recordings' },
    { label: 'Open questions', value: ordinaryQuestions, tone: ordinaryQuestions ? 'accent' : undefined, onClick: () => ordinaryQuestions ? openAnswers('questions') : go('questions'), title: 'Questions that need your answer' },
    { label: 'Assumptions', value: assumptions, tone: assumptions ? 'warning' : undefined, onClick: () => assumptions ? openAnswers('assumptions') : go('automation'), title: 'Assumptions waiting for confirmation' },
  ];

  return (
    <div class="page project-page">
      {askUnlink ? (
        <Dialog
          title="Unlink this folder?"
          onClose={() => setAskUnlink(null)}
          actions={
            <>
              <Button onClick={() => setAskUnlink(null)}>Keep it linked</Button>
              <Button variant="danger" busy={folderBusy === askUnlink} onClick={() => void unlinkFolder()}>
                Unlink and remove
              </Button>
            </>
          }
        >
          <p>
            Lrny removes its synced skills and instruction blocks from <code>{askUnlink}</code>. Meeting skills you copied separately, decision records and exports stay there until you remove them.
          </p>
        </Dialog>
      ) : null}
      {addRecording && <CreateSkill project={p} onClose={() => setAddRecording(false)} />}
      {requestedFlow === 'review' ? <FactReviewFlow key={scope ?? 'all'} scope={scope === 'flagged' || scope === 'drafts' ? scope : undefined} detail={detail} onReview={saveReview} onClose={() => go(tab)} onFolders={() => go('agents')} /> : null}
      {flowOpen || requestedFlow === 'answer' ? <AnswerFlow key={scope ?? 'all'} scope={scope === 'questions' || scope === 'assumptions' ? scope : undefined} items={flow} onAnswer={answerItem} onDismiss={dismissItem}
        onClose={() => { setFlowOpen(false); if (requestedFlow === 'answer') go(tab); }} /> : null}
      <ReturnLink />
      <header class="page-head">
        <div class="page-head-main">
          <h1 class="pj-title">
            <QuietInput value={p.title} label="Project name" onCommit={(v) => void update({ title: v })} />
          </h1>
          <div class="pj-desc">
            <QuietInput value={p.description} multiline label="Project description" placeholder="Add a description: what this project covers and who it’s for" onCommit={(v) => void update({ description: v })} />
          </div>
        </div>
        <div class="page-actions">
          {reviewCount > 0 && <Button variant={tab === 'knowledge' ? 'primary' : 'secondary'} icon={<IconCheck size={15} />} onClick={() => navigate({ view: 'project', slug, tab: 'knowledge', flow: 'review' })}>Review facts <span class="und-count">{reviewCount}</span></Button>}
          <Button variant={reviewCount ? 'secondary' : 'primary'} icon={<IconPlus size={15} />} onClick={() => setAddRecording(true)}>Add recording</Button>
          <Button variant="ghost" icon={<IconFolder size={15} />} label={labels.reveal} title={labels.reveal} onClick={() => void attempt(() => api.revealPath(detail.dir), `Open ${labels.fileManager} and go to ${detail.dir}.`)}>
          </Button>
          <Button variant="ghost" icon={<IconTrash size={15} />} label="Delete project" title="Delete project" onClick={() => setAskDelete(true)} />
        </div>
      </header>

      <div class="pj-counts">
        {countItems.map((c) => (
          <button key={c.label} type="button" class={cx('pj-count', c.tone && `tone-${c.tone}`)} title={c.title} onClick={c.onClick}>
            <span class="pj-count-value">{c.value}</span>
            <span class="pj-count-label">{c.label}</span>
          </button>
        ))}
      </div>

      <div class="pj-tabs">
        <Tabs
          label="Project sections"
          value={tab}
          onChange={go}
          tabs={[
            { value: 'knowledge', label: 'Knowledge', count: reviewCount },
            { value: 'ask', label: 'Ask' },
            { value: 'questions', label: 'Questions', count: ordinaryQuestions },
            { value: 'automation', label: 'Automation', count: assumptions },
            { value: 'agents', label: 'Agents', count: detail.agentFolders.length },
            { value: 'recordings', label: 'Recordings', count: detail.recordings.length },
          ]}
        />
      </div>

      <div role="tabpanel" class="pj-panel">
        {tab === 'knowledge' ? (
          <ProjectKnowledge detail={detail} recent={recent} saved={(d, added) => {
            setDetail(d);
            if (added.length) {
              setRecent(ids => [...new Set([...ids.filter(id => d.project.facts.some(f => f.id === id && f.status === 'draft')), ...added])]);
              setFilter('review');
              if (factId) go('knowledge');
            }
          }} factId={factId} filter={shownFilter} onFilter={value => { setRecent([]); setFilter(value); if (factId) go('knowledge'); }} onReview={review} onApproveReady={() => void approveReady()} approvingReady={busy === 'ready'} />
        ) : null}
        {(tab === 'agents' || tab === 'knowledge') && <ProjectHandoffs key={slug} detail={detail} onFolders={() => {
          go('agents');
          requestAnimationFrame(() => document.getElementById('code-folders')?.focus());
        }} />}
        {tab === 'questions' ? <QuestionsTab detail={detail} items={flow} onAnswer={answer} onDismiss={dismiss} /> : null}
        {tab === 'ask' ? (
          <AskTab
            detail={detail}
            askId={askId}
            asks={detail.asks}
            asking={asking}
            onAsk={ask}
            onResolve={resolveAsk}
            onOpen={(c) => {
              if (c.ref.factId) navigate({ view: 'project', slug, tab: 'knowledge', factId: c.ref.factId });
              else if (c.ref.workflow && c.ref.questionId) navigate({ view: 'workflow', slug: c.ref.workflow, tab: 'automation', questionId: c.ref.questionId });
              else if (c.ref.workflow && c.ref.nodeId) openWorkflowStep(navigate, c.ref.workflow, c.ref.nodeId);
              else if (c.ref.workflow) navigate({ view: 'workflow', slug: c.ref.workflow, tab: c.kind === 'answer' ? 'knowledge' : 'steps' });
              else showFacts('all');
            }}
          />
        ) : null}
        {tab === 'agents' ? (
          <AgentsTab
            project={slug}
            skill={skill}
            links={detail.agentFolders}
            workflows={detail.workflows}
            busy={folderBusy}
            onAdd={() => void addFolder()}
            onSync={() => void syncFolders()}
            onOption={(path, patch) => void folderOption(path, patch)}
            onUnlink={setAskUnlink}
            onReveal={(path) => void attempt(() => api.revealPath(path), `Open ${labels.fileManager} and go to ${path}.`)}
            revealLabel={labels.reveal}
            decisions={p.facts.filter((f) => f.kind === 'decision' && f.status === 'approved').length}
            onDecisions={(path) => void decisionRecords(path)}
            onExport={() => setPackOpen(true)}
            onOpenSettings={() => navigate({ view: 'settings', section: 'agents' })}
          />
        ) : null}
        {tab === 'automation' ? <AutomationOverview detail={detail} items={flow} onStart={() => setFlowOpen(true)} onOpen={(s) => navigate({ view: 'workflow', slug: s, tab: 'automation' })} /> : null}
        {tab === 'recordings' ? (
          <div class="stack-lg">
            <section class="section">
              <div class="section-head">
                <h2>Recordings</h2>
              </div>
              {detail.recordings.length ? (
                <div class="rec-list">
                  {detail.recordings.map((r) => (
                    <RecordingRow key={r.id} r={r} p={processing[r.id] ?? null} onOpen={() => navigate({ view: 'recording', id: r.id })} />
                  ))}
                </div>
              ) : (
                <EmptyState title="No recordings filed here yet">
                  Choose <strong>Add recording</strong> to record or import a demo here. Processing adds proposed facts for review.
                </EmptyState>
              )}
            </section>
            {detail.workflows.length ? (
              <section class="section">
                <div class="section-head">
                  <h2>Workflows</h2>
                </div>
                <div class="card-grid">
                  {detail.workflows.map((w) => (
                    <WorkflowCard key={w.slug} w={w} onOpen={() => navigate({ view: 'workflow', slug: w.slug, tab: 'steps' })} />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}
      </div>

      {packOpen && <ProjectFileExport project={slug} onClose={() => setPackOpen(false)} />}
      {askDelete ? (
        <Dialog
          title={`Delete “${p.title}”?`}
          tone="danger"
          onClose={() => setAskDelete(false)}
          actions={
            <>
              <Button onClick={() => setAskDelete(false)} autoFocus>
                Keep it
              </Button>
              <Button variant="danger" busy={busy === 'delete'} onClick={() => void remove()}>
                Delete project
              </Button>
            </>
          }
        >
          <p>
            {p.facts.length ? (
              <>
                This deletes its {plural(p.facts.length, 'fact')}, their history and local <code>KNOWLEDGE.md</code>.{' '}
              </>
            ) : (
              'It has no facts yet. '
            )}
            {detail.recordings.length || detail.workflows.length ? (
              <>
                The {plural(detail.recordings.length, 'recording')} and {plural(detail.workflows.length, 'workflow')} stay in the library, no longer filed under a project.
              </>
            ) : (
              'No recordings are filed under it.'
            )}
            {detail.agentFolders.length ? ` Lrny also removes its synced skills from reachable, unchanged folders. Review any separately copied meeting skills, decision records and hosted files where you shared them.` : ''}
          </p>
        </Dialog>
      ) : null}
    </div>
  );
}


function QuestionsTab({
  detail,
  items,
  onAnswer,
  onDismiss,
}: {
  detail: ProjectDetail;
  items: FlowItem[];
  onAnswer: (q: ProjectQuestion, answer: string) => Promise<boolean>;
  onDismiss: (q: ProjectQuestion) => Promise<boolean>;
}) {
  const { navigate } = useApp();
  const open = new Set(items.filter(item => !item.assumption).map(item => item.key));
  const listed = detail.questions.filter(q => q.question.status !== 'open' || open.has(q.slug + ':' + q.question.id));
  const byQuestion = new Map(listed.map(q => [q.question, q] as const));
  const owner = listed.map(q => q.question);
  return (
    <div class="knowledge">
      <section>
        <h3 class="subhead">
          <IconChat size={14} /> For you to answer
        </h3>
        <p class="muted small">From dry runs, agents and reviewers of this project’s workflows. Your answer becomes Q&amp;A knowledge on the workflow, so agents can follow it.</p>
        <OwnerQuestionList
          questions={owner}
          keyOf={q => byQuestion.get(q)!.slug + ':' + q.id}
          contextOf={(q) => {
            const pq = byQuestion.get(q);
            if (!pq) return null;
            const step = pq.step;
            return (
              <>
                <LinkButton onClick={() => navigate({ view: 'workflow', slug: pq.slug, tab: 'automation' })} title="Open the workflow’s automation brief">
                  {pq.workflowTitle}
                </LinkButton>
                {step ? (
                  <button type="button" class="k-link" onClick={() => openWorkflowStep(navigate, pq.slug, step.nodeId)} title={`Show step ${step.number}: ${step.title}`}>
                    <span class="k-link-num">{step.number}</span>
                    <span class="k-link-title">{step.title}</span>
                  </button>
                ) : null}
              </>
            );
          }}
          onAnswer={(q, a) => {
            const pq = byQuestion.get(q);
            return pq ? onAnswer(pq, a) : Promise.resolve(false);
          }}
          onDismiss={(q) => {
            const pq = byQuestion.get(q);
            return pq ? onDismiss(pq) : Promise.resolve(false);
          }}
          empty="No open questions need a written answer."
        />
      </section>
      <section>
        <h3 class="subhead">
          <IconChat size={14} /> Asked in meetings, not answered
        </h3>
        {detail.unanswered.length ? (
          detail.unanswered.map((u, i) => (
            <article key={i} class="k-card">
              <div class="k-meta">
                <span class="k-who">{u.asker ?? 'Someone'}</span>
                <span class="muted">asked in</span>
                <LinkButton onClick={() => navigate({ view: 'recording', id: u.recordingId })}>“{u.recordingTitle}”</LinkButton>
                <span class="k-time">{duration(u.t)}</span>
              </div>
              <p class="k-question">{u.question}</p>
              <p class="k-answer muted">No verified answer. Check the transcript or ask the owner.</p>
            </article>
          ))
        ) : (
          <p class="muted">Every question asked in this project’s recordings got an answer.</p>
        )}
      </section>
      {detail.questions.some((q) => q.question.status === 'dismissed') ? (
        <p class="muted small">{plural(detail.questions.filter((q) => q.question.status === 'dismissed').length, 'dismissed question')} not shown.</p>
      ) : null}
    </div>
  );
}

const VERDICT_LABEL: Record<ProjectDetail['readiness'][number]['verdict'], string> = { ready: 'Ready for an agent', 'needs-answers': 'Needs answers', 'not-ready': 'Not ready', unknown: 'Not rehearsed yet' };

/** Where each of the project's workflows stands for an agent, and one button to settle what is open across all of them. */
function AutomationOverview({ detail, items, onStart, onOpen }: { detail: ProjectDetail; items: FlowItem[]; onStart: () => void; onOpen: (slug: string) => void }) {
  const u = detail.understanding;
  if (!detail.readiness.length) {
    return (
      <EmptyState art={<IconChat size={26} />} title="No workflows in this project yet">
        File a recording under this project and process it. Each workflow it yields gets an automation brief and a dry run, and shows up here with what an agent knows, what it assumes and what it needs from you.
      </EmptyState>
    );
  }
  const title = u.readyWorkflows === u.workflows ? 'Every workflow is ready for an agent' : `${u.readyWorkflows} of ${plural(u.workflows, 'workflow')} ${u.readyWorkflows === 1 ? 'is' : 'are'} ready for an agent`;
  return (
    <div class="pa">
      <section class={cx('und', u.readyWorkflows === u.workflows && 'is-ready')} aria-label="Where this project stands">
        <div class="und-head">
          <div class="und-headline">
            <h3 class="und-title">{title}</h3>
            <p class="muted small">
              {items.length
                ? `${plural(items.length, 'answer')} from you would settle what is open. Until then agents go on the assumptions, and stop where there is none.`
                : 'Nothing is open: agents have what they need.'}
            </p>
          </div>
          {items.length ? (
            <Button variant="primary" icon={<IconChat size={15} />} onClick={onStart}>
              Answer now <span class="und-count">{items.length}</span>
            </Button>
          ) : null}
        </div>
        {u.steps.total ? <ReadinessBar steps={u.steps} /> : null}
        <div class="und-cols">
          <div class="und-col is-known">
            <h4 class="und-col-title">
              <span class="und-glyph" aria-hidden="true">
                ✓
              </span>
              What we know
            </h4>
            <ul class="und-list">
              <li>
                <strong>{u.facts.approved}</strong> approved {u.facts.approved === 1 ? 'fact' : 'facts'}, each with who said it and when
              </li>
              <li>
                <strong>{u.steps.ready}</strong> of {plural(u.steps.total, 'step')} clear to an agent
              </li>
              {u.answers ? (
                <li>
                  <strong>{u.answers}</strong> {u.answers === 1 ? 'answer' : 'answers'} from you, kept on their steps
                </li>
              ) : null}
            </ul>
          </div>
          <div class="und-col is-assumed">
            <h4 class="und-col-title">
              <span class="und-glyph" aria-hidden="true">
                ≈
              </span>
              What is assumed
            </h4>
            <ul class="und-list">
              <li>{u.assumed ? <><strong>{u.assumed}</strong> {u.assumed === 1 ? 'assumption' : 'assumptions'} agents go on until you confirm or correct {u.assumed === 1 ? 'it' : 'them'}</> : <span class="muted">Nothing is being guessed.</span>}</li>
              {u.facts.drafts ? (
                <li>
                  <strong>{u.facts.drafts}</strong> {u.facts.drafts === 1 ? 'fact' : 'facts'} heard in recordings, not reviewed yet (agents don’t get {u.facts.drafts === 1 ? 'it' : 'them'})
                </li>
              ) : null}
            </ul>
          </div>
          <div class="und-col is-needs">
            <h4 class="und-col-title">
              <span class="und-glyph" aria-hidden="true">
                ?
              </span>
              What is needed from you
            </h4>
            <ul class="und-list">
              <li>{u.needs ? <><strong>{u.needs}</strong> open {u.needs === 1 ? 'question' : 'questions'}</> : <span class="muted">No open questions.</span>}</li>
              {u.facts.flagged ? (
                <li>
                  <strong>{u.facts.flagged}</strong> flagged {u.facts.flagged === 1 ? 'fact' : 'facts'} to settle under Knowledge
                </li>
              ) : null}
            </ul>
          </div>
        </div>
      </section>

      <div class="pa-list">
        {detail.readiness.map((r) => (
          <div key={r.slug} class="pa-row">
            <div class="pa-name">
              <span>
                <LinkButton onClick={() => onOpen(r.slug)} title="Open its Automation tab">
                  {r.title}
                </LinkButton>{' '}
                <StatusBadge status={r.status} />
              </span>
              <span class="muted small">
                {r.rehearsed ? [r.assumed.length ? plural(r.assumed.length, 'assumption') : null, r.open ? plural(r.open, 'open question') : null, r.answers ? plural(r.answers, 'answer') : null].filter(Boolean).join(' · ') || 'Nothing open' : 'Open it and write the brief to rehearse it.'}
              </span>
            </div>
            <ReadinessBar steps={r.steps} compact />
            <span class={cx('pa-verdict', `is-${r.verdict}`)}>{VERDICT_LABEL[r.verdict]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const FOLDER_OPTIONS: { key: keyof AgentFolderOptions; label: string; hint: string }[] = [
  { key: 'claude', label: 'Claude Code', hint: '.claude/skills' },
  { key: 'agents', label: 'Codex and Cursor', hint: '.agents/skills' },
  { key: 'memory', label: 'List them in AGENTS.md and CLAUDE.md', hint: 'a small marked block; the rest of each file is left alone' },
  { key: 'screenshots', label: 'Include workflow evidence', hint: 'cited screenshots, timeline and transcript, which can cover a full recording' },
];

function FolderStarter({ project, requested, link, workflows, busy }: {
  project: string; requested?: string; link: AgentFolderLink; workflows: ProjectDetail['workflows']; busy: boolean;
}) {
  const { api, attempt, notify } = useApp();
  const roots = workspaceStarters(link, project, workflows);
  const [agent, setAgent] = useState<string>();
  const [selected, setSelected] = useState(requested ?? roots[0]?.choices[0]?.slug);
  const [copying, setCopying] = useState(false);
  const root = roots.find(r => r.option === agent) ?? roots.find(r => r.choices.some(c => c.slug === selected)) ?? roots[0];
  if (!root || !link.syncedAt) return null;
  const choice = selected ? root.choices.find(c => c.slug === selected) : root.choices[0];
  const path = choice?.workflow ?? choice?.knowledge;
  const locked = busy || copying;
  const copy = async () => {
    if (!path || !link.syncedAt || locked) return;
    setCopying(true);
    const copied = await attempt(async () => {
      const prompt = await api.workspaceStarter(project, link.path, path, link.syncedAt!);
      await api.copyText(prompt);
      return true;
    }, 'Choose Sync now, then check for skipped items and try again.');
    setCopying(false);
    if (copied) notify({ kind: 'success', message: 'Starter prompt copied. Paste it into a new chat in this folder and add your case.' });
  };
  return <div class="af-start">
    <p class="small">Paste into a new chat in this folder and add your case. The prompt asks for a plan before any action.</p>
    <div class="af-start-row">
      {roots.length > 1 ? <Select label="Agent for starter prompt" value={root.option} disabled={locked}
        options={roots.map(r => ({ value: r.option, label: r.label }))}
        onChange={next => { setSelected(choice?.slug ?? selected); setAgent(next); }}/> : <strong>{root.label}</strong>}
      {root.choices.length > 1 || !choice ? <Select label="Skill for starter prompt" value={choice?.slug ?? ''} disabled={locked}
        options={[...(!choice ? [{ value: '', label: 'Choose a synced skill…', disabled: true }] : []),
          ...root.choices.map(c => ({ value: c.slug, label: c.title }))]} onChange={setSelected}/> : <span>{choice.title}</span>}
      <Button size="sm" disabled={locked || !path} busy={copying} onClick={() => void copy()}>Copy starter prompt</Button>
    </div>
    <p class="small muted" aria-live="polite">{path
      ? <><code>{path}/SKILL.md</code>{choice?.workflow && choice.knowledge && ' + project knowledge'}</>
      : 'This skill didn’t sync here. Check skipped items or choose another skill.'}</p>
  </div>;
}

/** Where the agents that work in a code folder find this project: its approved workflows and knowledge, as skills. */
function AgentsTab({
  project,
  skill,
  links,
  workflows,
  busy,
  onAdd,
  onSync,
  onOption,
  onUnlink,
  onReveal,
  revealLabel,
  decisions,
  onDecisions,
  onExport,
  onOpenSettings,
}: {
  project: string;
  skill?: string;
  /** Approved decisions in the project: what "Write decision records" would write. */
  decisions: number;
  onDecisions: (path: string) => void;
  onExport: () => void;
  onOpenSettings: () => void;
  links: AgentFolderLink[];
  workflows: ProjectDetail['workflows'];
  busy: string | null;
  onAdd: () => void;
  onSync: () => void;
  onOption: (path: string, patch: Partial<AgentFolderOptions>) => void;
  onUnlink: (path: string) => void;
  onReveal: (path: string) => void;
  revealLabel: string;
}) {
  const { navigate } = useApp();
  const wrote = (l: AgentFolderLink) => {
    const parts = [l.counts.workflows ? plural(l.counts.workflows, 'workflow') : null, l.counts.knowledge ? 'the project knowledge' : null].filter(Boolean).join(' and ');
    const indexes = ['AGENTS.md', 'CLAUDE.md'].filter(name => l.options.memory && l.written.includes(name) && !l.skipped.some(s => s.what === name));
    return parts ? parts + (indexes.length ? ', listed in ' + indexes.join(' and ') : '') : 'No workflows or project knowledge synced';
  };
  return (
    <div class="stack-lg">
      <section class="section">
        <div class="section-head">
          <h2 id="code-folders" tabIndex={-1}>Code folders</h2>
          <div class="section-actions">
            {links.length ? (
              <Button size="sm" variant="ghost" icon={<IconRefresh size={13} />} disabled={!!busy} busy={busy === 'sync'} onClick={onSync}>
                Sync now
              </Button>
            ) : null}
            <Button size="sm" variant={links.length ? 'secondary' : 'primary'} icon={<IconPlus size={13} />} disabled={!!busy} busy={busy === 'add'} onClick={onAdd}>
              Add a folder…
            </Button>
          </div>
        </div>
        <p class="muted af-intro">
          Link the workspace you open in your agent. Only approved workflows and project knowledge sync here. Anyone with access can read cited names and passages, and their agent may send them to its model.
        </p>
        {links.length ? (
          <div class="af-list">
            {links.map((l) => {
              const attention = folderNeedsAttention(l);
              const written = l.counts.workflows + l.counts.knowledge > 0;
              const drafts = l.skipped.filter(s => s.reason === 'not approved yet');
              const status = attention ? 'Review skipped items' : !l.syncedAt ? 'Pending' : written ? 'Files synced' : !l.options.agents && !l.options.claude ? 'Sync off' : drafts.length ? 'Awaiting approval' : 'Linked';
              const first = drafts[0];
              const review = first && !attention && drafts.length === 1 && l.skipped.length === 1
                ? workflows.find(w => w.slug === first.what && w.status === 'draft') : null;
              return (
                <article key={l.path} class={cx('af-card', busy === l.path && 'is-busy')}>
                  <div class="af-head">
                    <code class="af-path" title={l.path}>
                      {l.path}
                    </code>
                    <div class="af-actions">
                      <Button size="sm" variant="ghost" icon={<IconFolder size={13} />} onClick={() => onReveal(l.path)}>
                        {revealLabel}
                      </Button>
                      {decisions ? (
                        <Button size="sm" variant="ghost" disabled={!!busy} busy={busy === `adr:${l.path}`} onClick={() => onDecisions(l.path)} title={`Writes the ${plural(decisions, 'approved decision')} as ADR files in docs/adr: context, who decided, the quote, and what it replaced`}>
                          Write decision records
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onUnlink(l.path)}>
                        Unlink
                      </Button>
                    </div>
                  </div>
                  {l.error ? (
                    <Notice tone="warning" title="The last sync didn’t work">
                      {l.error}
                    </Notice>
                  ) : (
                    <p class="af-status">
                      <StateBadge tone={attention ? 'warning' : written && l.syncedAt ? 'success' : 'neutral'}>{status}</StateBadge>
                      {l.syncedAt ? when(l.syncedAt) + ' · ' : ''}{wrote(l)}
                    </p>
                  )}
                  {review ? (
                    <div class="af-hold">
                      <span>Draft kept in Lrny · {review.title}</span>
                      <LinkButton onClick={() => navigate({ view: 'workflow', slug: review.slug, tab: 'steps', flow: 'review' })}>Review workflow</LinkButton>
                    </div>
                  ) : l.skipped.length ? (
                    <details class="about af-skipped">
                      <summary>
                        <span>{drafts.length === l.skipped.length ? plural(drafts.length, 'draft') + ' kept in Lrny' : plural(l.skipped.length, 'item') + ' skipped'}</span>
                      </summary>
                      <ul>
                        {l.skipped.map((s, i) => {
                          const wf = workflows.find(w => w.slug === s.what);
                          return <li key={i}>
                            {wf ? <LinkButton onClick={() => navigate({ view: 'workflow', slug: wf.slug, tab: 'steps' })}>{wf.title}</LinkButton> : <code>{s.what}</code>} — {s.reason}
                          </li>;
                        })}
                      </ul>
                    </details>
                  ) : null}
                  <div class="af-options">
                    {FOLDER_OPTIONS.map((o) => (
                      <Checkbox key={o.key} checked={l.options[o.key]} disabled={!!busy} onChange={(v) => onOption(l.path, { [o.key]: v })}>
                        {o.label} <span class="muted small">— {o.hint}</span>
                      </Checkbox>
                    ))}
                  </div>
                  <FolderStarter key={skill} project={project} requested={skill} link={l} workflows={workflows} busy={!!busy}/>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState art={<IconFolder size={26} />} title="Not saved into any code folder yet">
            Add a folder to sync skills. Then copy a starter prompt and paste it into a chat in that workspace to check the plan and missing access.
          </EmptyState>
        )}
      </section>

      <section class="section">
        <div class="section-head">
          <h2>Project files and connectors</h2>
        </div>
        <div class="af-list">
          <article class="af-card is-row">
            <div>
              <div class="fact-title">ChatGPT and Claude Projects</div>
              <p class="muted small">
                Save one Markdown file with approved workflows, decision graphs, project facts and meeting handoffs. Choose which source details to include.
              </p>
            </div>
            <Button size="sm" onClick={onExport}>
              Preview file…
            </Button>
          </article>
          <article class="af-card is-row">
            <div>
              <div class="fact-title">Live, over MCP</div>
              <p class="muted small">A connected client can request approved workflows and project facts across this library. For access to just this project, use its workspace skills or its exported file.</p>
            </div>
            <Button size="sm" variant="ghost" onClick={onOpenSettings}>
              Open Settings
            </Button>
          </article>
        </div>
      </section>
    </div>
  );
}
