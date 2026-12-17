// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Library: workflow cards, projects and recordings, with empty states that teach what to do first.
import { inboxAction, inboxTotal, inboxMessage, type InboxItem } from '../../core/inbox.ts';
import { useEffect, useState } from 'preact/hooks';
import type { LibraryCollection } from '../../shared/routes.ts';
import type { InstallTarget } from '../../core/schemas.ts';
import type { ProcessingState, ProjectSummary, RecordingSummary, WorkflowSummary } from '../../shared/api.ts';
import { WorkflowThumbnail } from '../components/graph.tsx';
import { IconClock, IconTiles, IconRows, IconChat, IconBulb, IconCheckCircle, IconChevronRight, IconFilm, IconFlag, IconFolder, IconImport, IconPlus, IconRecord, IconSearch } from '../components/icons.tsx';
import { Badge, Button, Confidence, EmptyState, Loading, Notice, StateBadge, StatusBadge, Tabs, cx } from '../components/ui.tsx';
import { duration, plural, sourceLabel, when } from '../format.ts';
import { useApp } from '../state.tsx';
import { NewProjectDialog, ProjectChip } from './project-pick.tsx';
import { jobProgress } from './stages.ts';
import { CreateSkill } from './skill-dialogs.tsx';
import { Welcome } from './welcome.tsx';

export const TARGET_LABEL: Record<InstallTarget, string> = { claude: 'Claude Code', codex: 'Legacy Codex folder', agents: 'Codex & compatible agents' };

export function LibraryView({ query, setQuery }: { query: string; setQuery: (value: string) => void }) {
  const { library, libraryProblem, reloadLibrary, route, navigate, processing, api, labels, attempt } = useApp();
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem('vl.workflowView') === 'list'; } catch { return false; }
  });
  function chooseView(list: boolean) {
    setCompact(list);
    try { localStorage.setItem('vl.workflowView', list ? 'list' : 'grid'); } catch { /* Session only. */ }
  }
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [creating, setCreating] = useState(false);

  if (!library) {
    return (
      <div class="page">
        {libraryProblem ? (
          <Notice tone="danger" title={libraryProblem.message} fix={libraryProblem.fix} actions={<Button onClick={() => void reloadLibrary()}>Try again</Button>} />
        ) : (
          <Loading label="Opening your library…" />
        )}
      </div>
    );
  }

  const { recordings, workflows, projects } = library;
  const q = query.trim().toLowerCase();
  const shown = q ? workflows.filter((w) => `${w.title} ${w.summary} ${w.apps.join(' ')}`.toLowerCase().includes(q)) : workflows;
  const empty = recordings.length === 0 && workflows.length === 0 && projects.length === 0;
  const collection: LibraryCollection = (route.view === 'library' && route.collection) || (workflows.length ? 'workflows' : recordings.length ? 'recordings' : 'projects');
  const chooseCollection = (value: LibraryCollection) => navigate({ view: 'library', collection: value });
  const projectTitle = (slug: string | null) => (slug ? (projects.find((p) => p.slug === slug)?.title ?? null) : null);

  return (
    <div class="page library-page">
      <header class="page-head">
        <div>
          <h1>Library</h1>
          <p class="page-sub">
            <button type="button" class="link is-quiet" title={labels.reveal} onClick={() => void attempt(() => api.revealPath(library.library), `Open ${labels.fileManager} and go to ${library.library}.`)}>
              <IconFolder size={13} /> {library.library.replace(/^\/Users\/[^/]+/, '~')}
            </button>
          </p>
        </div>
        <div class="page-actions">
          {!empty && <>
            <Button icon={<IconImport size={15} />} onClick={() => navigate({ view: 'import' })}>
              Import video
            </Button>
            <Button icon={<IconRecord size={15} />} onClick={() => navigate({ view: 'record', mode: 'screen' })}>
              Record a task
            </Button>
          </>}
          <Button variant="primary" icon={<IconPlus size={15}/>} class="create-skill" onClick={() => setCreatingSkill(true)}>Create skill</Button>
        </div>
      </header>
      {creatingSkill && <CreateSkill onClose={() => setCreatingSkill(false)}/>}

      {libraryProblem ? <Notice tone="warning" title={libraryProblem.message} fix={libraryProblem.fix} actions={<Button size="sm" onClick={() => void reloadLibrary()}>Try again</Button>} /> : null}

      {empty ? null : <WaitingForYou items={library.inbox} />}

      {empty ? (
        <Welcome key={library.library} onProject={() => setCreating(true)} />
      ) : (
        <section class="library-collections">
          <div class="collection-toolbar">
            <Tabs value={collection} label="Library collections" panelId="library-collection" onChange={chooseCollection} tabs={[
              { value: 'workflows', label: 'Workflows', count: workflows.length },
              { value: 'recordings', label: 'Recordings', count: recordings.length },
              { value: 'projects', label: 'Projects', count: projects.length },
            ]} />
            {collection === 'workflows' && workflows.length > 0 && <div class="workflow-tools">
              <label class="search">
                <IconSearch size={14} />
                <input type="search" placeholder="Filter workflows" value={query} onInput={(e) => setQuery(e.currentTarget.value)} aria-label="Filter workflows" />
              </label>
              <div class="layout-switch" role="group" aria-label="Workflow layout">
                <button type="button" title="Show maps" aria-label="Show maps" aria-pressed={!compact} onClick={() => chooseView(false)}><IconTiles size={15}/></button>
                <button type="button" title="Compact list" aria-label="Compact list" aria-pressed={compact} onClick={() => chooseView(true)}><IconRows size={15}/></button>
              </div>
            </div>}
            {collection === 'projects' && projects.length > 0 && <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => setCreating(true)}>New project</Button>}
          </div>
          {collection === 'workflows' && <div role="tabpanel" id="library-collection" aria-labelledby="library-collection-tab-workflows">
            {workflows.length === 0 ? (
              <EmptyState title="No workflows yet">
                {recordings.some((r) => r.status === 'processing')
                  ? 'A recording is being processed — its workflows appear here when it finishes.'
                  : 'Choose Create skill to start with a new or saved recording. Process it to see your draft workflows here.'}
              </EmptyState>
            ) : shown.length === 0 ? (
              <p class="muted">No workflow matches “{query}”. <button type="button" class="link" onClick={() => setQuery('')}>Clear filter</button></p>
            ) : (
              <div class={compact ? 'workflow-list' : 'card-grid'}>
                {shown.map((w) => (
                  <WorkflowCard key={w.slug} w={w} compact={compact} onOpen={() => navigate({ view: 'workflow', slug: w.slug, tab: 'steps' })} />
                ))}
              </div>
            )}
          </div>}
          {collection === 'projects' && <div role="tabpanel" id="library-collection" aria-labelledby="library-collection-tab-projects">
            {projects.length === 0 ? (
              <EmptyState
                title="Create your first project"
                actions={
                  <Button icon={<IconPlus size={15} />} onClick={() => setCreating(true)}>
                    New project
                  </Button>
                }
              >
                Group related recordings and review their decisions and facts together.
              </EmptyState>
            ) : (
              <div class="card-grid">
                {projects.map((p) => (
                  <ProjectCard key={p.slug} p={p} onOpen={() => navigate({ view: 'project', slug: p.slug, tab: 'knowledge' })} />
                ))}
              </div>
            )}
          </div>}
          {collection === 'recordings' && <div role="tabpanel" id="library-collection" aria-labelledby="library-collection-tab-recordings">
            {recordings.length === 0 ? (
              <EmptyState title="No recordings">Workflows stay after their recordings are deleted. Record or import a new one any time.</EmptyState>
            ) : (
              <div class="rec-list">
                {recordings.map((r) => (
                  <RecordingRow key={r.id} r={r} p={processing[r.id] ?? null} projectTitle={projectTitle(r.project)} onOpen={() => navigate({ view: 'recording', id: r.id })} />
                ))}
              </div>
            )}
          </div>}
        </section>
      )}

      {creating ? (
        <NewProjectDialog
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            navigate({ view: 'project', slug: p.slug, tab: 'knowledge' });
          }}
        />
      ) : null}
    </div>
  );
}

function WaitingForYou({ items }: { items: InboxItem[] }) {
  const { navigate } = useApp();
  const [expanded, setExpanded] = useState(false);
  if (!items.length) return <p class="inbox-clear"><IconCheckCircle size={16} /> {inboxMessage(items)}</p>;
  const icons = { workflow: IconCheckCircle, questions: IconChat, assumptions: IconBulb, flagged: IconFlag, facts: IconCheckCircle };
  const visible = expanded ? items : items.slice(0, 3);
  return (
    <section class="inbox" aria-labelledby="inbox-title">
      <div class="section-head">
        <h2 id="inbox-title">Waiting for you <span class="section-count">{inboxTotal(items)}</span></h2>
        {items.length > 3 && <button type="button" class="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show all groups (' + items.length + ')'}
        </button>}
      </div>
      <ul class="inbox-list">
        {visible.map((item) => {
          const Icon = icons[item.kind];
          return <li key={item.kind + '/' + item.route.slug}>
            <button class="inbox-row" type="button" onClick={() => navigate(item.route)}>
              <Icon size={15} class={item.kind === 'flagged' ? 'inbox-flag' : ''} />
              <strong>{inboxAction(item)}</strong><span class="inbox-subject">{item.title}</span>
              <span class="inbox-count">{item.count}</span><IconChevronRight size={13} />
            </button>
          </li>;
        })}
      </ul>
    </section>
  );
}

export function ProjectCard({ p, onOpen }: { p: ProjectSummary; onOpen: () => void }) {
  const { library } = useApp();
  const f = p.facts;
  const waiting = inboxTotal((library?.inbox ?? []).filter(item => item.route.view === 'project' && item.route.slug === p.slug));
  return (
    <button type="button" class="wf-card pj-card" onClick={onOpen}>
      <div class="wf-card-top">
        {waiting ? <StateBadge tone="warning">{plural(waiting, 'fact')} to review</StateBadge>
          : f.total ? <StateBadge tone="success">Facts reviewed</StateBadge> : <Badge>No facts yet</Badge>}
      </div>
      <h3 class="wf-card-title">{p.title}</h3>
      <p class="wf-card-summary">{p.description || <span class="muted">No description</span>}</p>
      <div class="wf-card-meta">
        <span>{f.approved} approved</span>
        {f.stale ? (
          <span class="is-warn" title="Approved, but nothing has confirmed them for 120 days">
            {f.stale} possibly stale
          </span>
        ) : null}
      </div>
      <div class="wf-card-foot">
        <span class="muted small">
          {plural(p.recordings, 'recording')} · {plural(p.workflows, 'workflow')}
        </span>
        <span class="muted small">{when(p.updatedAt)}</span>
      </div>
    </button>
  );
}

export function WorkflowCard({ w, onOpen, compact }: { w: WorkflowSummary; onOpen: () => void; compact?: boolean }) {
  return (
    <button type="button" class="wf-card" onClick={onOpen}>
      {!compact && w.preview && <WorkflowThumbnail preview={w.preview} />}
      <div class="wf-card-top">
        <StatusBadge status={w.status} />
        {w.installedTo.length ? <span class="wf-card-installed">In {w.installedTo.map((t) => TARGET_LABEL[t]).join(', ')}</span> : null}
      </div>
      <h3 class="wf-card-title">{w.title}</h3>
      {!compact && <p class="wf-card-summary">{w.summary}</p>}
      <div class="wf-card-meta">
        <span>{plural(w.steps, 'step')}</span>
        {w.decisions ? <span>{plural(w.decisions, 'decision')}</span> : null}
        {w.lowConfidence ? <span class="is-warn">{w.lowConfidence} to check</span> : null}
      </div>
      <div class="wf-card-foot">
        <span class="wf-confidence"><Confidence value={w.confidence} /> confidence</span>
        <span class="chips">
          {w.apps.slice(0, 3).map((a) => (
            <span key={a} class="chip">
              {a}
            </span>
          ))}
        </span>
      </div>
    </button>
  );
}

function StageClock({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span class="stage-clock" title="Time in this stage" aria-live="off"><IconClock size={12} />{duration(Math.max(0, (now - start) / 1000))}</span>;
}

export function RecordingStatus({ status, p }: { status: RecordingSummary['status']; p: ProcessingState | null }) {
  if (p?.running || status === 'processing') {
    if (!p?.running) return <StateBadge tone="accent" busy>Processing</StateBadge>;
    const job = jobProgress(p);
    if (p.queued) return <StateBadge title={job.summary}>Queued</StateBadge>;
    return (
      <span class="rec-status">
        <span class="rec-status-top">
          <StateBadge tone="accent" busy>{job.label}</StateBadge>
          {job.work && <span>{job.work}</span>}
          {job.active?.startedAt && <StageClock start={job.active.startedAt} />}
        </span>
        <span class="rec-status-pct" title="Estimate based on stages and measured work. Some stages take longer than others.">{job.summary}</span>
      </span>
    );
  }
  switch (status) {
    case 'processed':
      return <StateBadge tone="success">Processed</StateBadge>;
    case 'failed':
      return <StateBadge tone="danger">Needs attention</StateBadge>;
    case 'cancelled':
      return <StateBadge>Cancelled</StateBadge>;
    case 'interrupted':
      return <StateBadge tone="warning">Interrupted</StateBadge>;
    case 'recording':
      return <Badge class="state-badge" tone="danger" icon={<IconRecord size={12} />}>Recording</Badge>;
    default:
      return <StateBadge>Not processed</StateBadge>;
  }
}

/** `projectTitle` shows the recording's project as a chip (leave it out where the project is obvious). */
export function RecordingRow({ r, p, onOpen, projectTitle }: { r: RecordingSummary; p: ProcessingState | null; onOpen: () => void; projectTitle?: string | null }) {
  return (
    <button type="button" class="rec-row" onClick={onOpen}>
      <span class="rec-thumb">{r.thumbnail ? <img src={r.thumbnail} alt="" /> : <IconFilm size={18} />}</span>
      <span class="rec-row-main">
        <span class="rec-row-title-line">
          <span class="rec-row-title">{r.title}</span>
          {r.project && projectTitle ? <ProjectChip slug={r.project} title={projectTitle} /> : null}
        </span>
        <span class="rec-row-meta">
          {when(r.createdAt)} · {sourceLabel(r)} · {duration(r.durationSec)}
          {r.warnings.length ? <span class="is-warn"> · {plural(r.warnings.length, 'warning')}</span> : null}
        </span>
      </span>
      <RecordingStatus status={r.status} p={p} />
      {!p?.running && <span class={cx('rec-row-count', !r.workflows.length && 'muted')}>{plural(r.workflows.length, 'workflow')}</span>}
      <IconChevronRight size={16} class="muted" />
    </button>
  );
}

