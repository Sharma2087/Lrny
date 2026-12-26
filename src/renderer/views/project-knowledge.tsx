// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A project's Knowledge tab: every fact merged from its recordings, grouped by kind, with where it was said, its
// versions, and the flags a person settles (another fact says otherwise; a later recording changed it). Facts are drafts
// until approved — agents only ever see approved ones. Reviews go through the pure functions in core/knowledge.ts.
import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { FACT_KIND_LABEL, FACT_KIND_ORDER, factState, readyFacts, searchFacts } from '../../core/knowledge.ts';
import { STALE_DAYS } from '../../core/constants.ts';
import type { Fact, FactFlag, FactKind, FactSource, Project } from '../../core/schemas.ts';
import type { FactReview, ProjectDetail } from '../../shared/api.ts';
import type { FactScope } from '../../shared/routes.ts';
import { IconAlert, IconBranch, IconChat, IconCheck, IconFlag, IconInfo, IconLink, IconSearch, IconShield, IconUndo } from '../components/icons.tsx';
import { Dialog } from '../components/dialog.tsx';
import { LearningTools } from './project-learning.tsx';
import { FactEvidence, RecordingLink, StepCitation } from './fact-evidence.tsx';
import { StateBadge, Badge, Button, EmptyState, Field, LinkButton, TextArea, TextInput, cx } from '../components/ui.tsx';
import { duration, plural, when } from '../format.ts';
import { useSearchTarget } from '../components/search-target.ts';
import { useApp } from '../state.tsx';

export type FactFilter = 'review' | 'flagged' | 'approved' | 'stale' | 'all';

const KIND_PLURAL: Record<FactKind, string> = {
  decision: 'Decisions',
  action: 'Action items',
  rule: 'Rules',
  fact: 'Facts',
  risk: 'Risks',
  qa: 'Answered questions',
};

const KIND_ICON: Record<FactKind, typeof IconInfo> = {
  decision: IconBranch,
  action: IconFlag,
  rule: IconShield,
  fact: IconInfo,
  risk: IconAlert,
  qa: IconChat,
};

const FILTER_SEARCH: Record<FactFilter, string> = { review: 'Search drafts', flagged: 'Search flagged facts', approved: 'Search approved facts', stale: 'Search stale facts', all: 'Search all facts' };

export const FILTERS: { value: FactFilter; label: string; test: (f: Fact) => boolean; empty: string }[] = [
  { value: 'flagged', label: 'Flagged', test: (f) => f.status !== 'rejected' && f.flags.length > 0, empty: 'No contradictions or changes to settle.' },
  { value: 'review', label: 'Draft facts', test: (f) => f.status === 'draft' && !f.flags.length, empty: 'No unflagged drafts are waiting for review.' },
  { value: 'approved', label: 'Approved', test: (f) => f.status === 'approved', empty: 'Nothing is approved yet. Agents see a fact only after you approve it.' },
  { value: 'stale', label: 'Possibly stale', test: (f) => factState(f).stale, empty: 'All approved facts have recent sources.' },
  { value: 'all', label: 'All', test: () => true, empty: '' },
];

const STATUS_ORDER: Record<Fact['status'], number> = { draft: 1, approved: 2, rejected: 3 };

/** Flagged first, then drafts, approved and rejected; newest first within each. */
function byAttention(a: Fact, b: Fact): number {
  const flag = Number(b.flags.length > 0 && b.status !== 'rejected') - Number(a.flags.length > 0 && a.status !== 'rejected');
  return flag || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt.localeCompare(a.updatedAt);
}

export function ProjectKnowledge({
  detail,
  recent,
  reviewCount,
  onStart,
  factId,
  filter,
  onFilter,
  onReview,
  onApproveReady,
  approvingReady,
  saved,
}: {
  recent: string[];
  reviewCount: number;
  onStart: (scope?: FactScope) => void;
  saved: (d: ProjectDetail, added: string[]) => void;
  detail: ProjectDetail;
  factId?: string;
  filter: FactFilter;
  onFilter: (f: FactFilter) => void;
  onReview: (factId: string, review: FactReview) => Promise<boolean>;
  onApproveReady: () => void;
  approvingReady: boolean;
}) {
  const [query, setQuery] = useState('');
  const [receipt, setReceipt] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(null), 4000);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  const p = detail.project;
  const { route } = useApp();
  useLayoutEffect(() => { if (factId) setQuery(''); }, [factId, route]);
  useSearchTarget(factId ? 'project-fact-' + factId : undefined);
  const now = new Date();
  const ready = readyFacts(p).length;
  const filters = useMemo(() => FILTERS.map(f => ({ ...f, facts: p.facts.filter(f.test) })), [p.facts]);
  const def = filters.find(f => f.value === filter)!;
  const pending = factId ? [] : p.facts.filter(f => f.status === 'draft' && recent.includes(f.id));
  const matching = pending.length ? pending : searchFacts(def.facts, query);

  // Keep the main review action in the same scope as the visible filter.
  // A new batch or search isn't a review queue. Never imply it is.
  const scopedReview = !pending.length && def.facts.length > 0 && def.facts.length < reviewCount && (filter === 'review' || filter === 'flagged');
  const scope = scopedReview ? filter === 'review' ? 'drafts' : 'flagged' : undefined;
  const searching = !!query.trim();
  const tools = <LearningTools key={p.slug + p.createdAt} detail={detail} primary={!reviewCount} saved={(d, added, message) => {
    if (added.length) setQuery('');
    setReceipt(added.length ? null : { message });
    saved(d, added);
  }}/>;
  return (
    <div class="kb">
      <div class="learn-top">
        <p class="kb-agents">
          <IconShield size={14} />
          <span role="status">{receipt?.message ?? 'Only approved facts reach agents.'}</span>
        </p>
        <div class="learn-tools">
          {tools}
          {reviewCount > 0 && <Button variant="primary" disabled={approvingReady || searching}
            title={searching ? 'Clear the search to start a review' : scope ? `Review only these ${plural(def.facts.length, 'fact')}` : `Review all ${plural(reviewCount, 'pending fact')}`}
            onClick={() => onStart(scope)}>
            {scope === 'drafts' ? 'Review drafts' : scope === 'flagged' ? 'Review flagged' : pending.length ? 'Review all facts' : 'Review facts'}
          </Button>}
        </div>
      </div>
      {!p.facts.length ? (
        <EmptyState art={<IconShield size={28} />} title="No facts yet">
          Add a document or file a recording under this project. Review new facts here before sharing them with agents.
        </EmptyState>
      ) : <>
      {pending.length ? (
        <div class="kb-bar">
          <strong role="status">Just added {plural(pending.length,'draft')} for review</strong>
          <span class="spacer" />
          <Button size="sm" variant="ghost" onClick={() => onFilter('all')}>Show all facts</Button>
        </div>
      ) : <div class="kb-bar">
        <div class="kb-filters" role="group" aria-label="Show facts">
          {filters.filter(f => f.value !== 'stale' || f.facts.length > 0 || filter === 'stale').map((f) => (
            <button key={f.value} type="button" class={cx('kb-filter', filter === f.value && 'is-active')} aria-pressed={filter === f.value} title={f.value === 'stale' ? `Approved facts with no new sources in ${STALE_DAYS} days` : undefined} onClick={() => onFilter(f.value)}>
              {f.label}
              {f.facts.length > 0 && <span class="tab-count">{f.facts.length}</span>}
            </button>
          ))}
        </div>
        <span class="spacer" />
        {p.facts.length > 6 ? (
          <label class="search">
            <IconSearch size={14} />
            <input type="search" placeholder={FILTER_SEARCH[filter]} value={query} onInput={(e) => setQuery(e.currentTarget.value)} aria-label={FILTER_SEARCH[filter]} />
          </label>
        ) : null}
      </div>}
      {!pending.length && filter === 'review' && ready > 0 && (
        <div class="kb-bar">
          <span class="muted small">
            {searching ? 'Clear the search to approve recording drafts together.' : def.facts.length > ready ? 'Review imported lessons individually.' : 'These drafts have no flags.'}
          </span>
          <span class="spacer" />
          <Button size="sm" variant="secondary" icon={<IconCheck size={14} />} disabled={searching} busy={approvingReady}
            title="Approve all unflagged recording drafts"
            onClick={onApproveReady}>
            Approve {plural(ready, 'recording draft')}
          </Button>
        </div>
      )}

      {matching.length === 0 ? (
        <p class="muted">{query.trim() ? `No fact matches “${query.trim()}”.` : def.empty || 'No facts.'}</p>
      ) : (
        FACT_KIND_ORDER.map((kind) => {
          const list = matching.filter((f) => f.kind === kind).sort(byAttention);
          if (!list.length) return null;
          const Icon = KIND_ICON[kind];
          return (
            <section key={kind} class="kb-group">
              <h2 class="subhead">
                <Icon size={15} /> {KIND_PLURAL[kind]}
              </h2>
              {list.map((f) => (
                <FactCard guide={detail.guide} key={f.id} f={f} project={p} now={now} onReview={onReview} />
              ))}
            </section>
          );
        })
      )}
      </>}
    </div>
  );
}

export function StatusBadgeFor({ status }: { status: Fact['status'] }) {
  if (status === 'approved') return <StateBadge tone="success" title="Agents can see it">Approved</StateBadge>;
  if (status === 'rejected') return <StateBadge title="Agents don’t see it">Rejected</StateBadge>;
  return <StateBadge tone="warning" title="Review this draft before sharing it with agents">Draft</StateBadge>;
}

function FactCard({ f, project, guide, now, onReview }: { guide: ProjectDetail['guide']; f: Fact; project: Project; now: Date; onReview: (factId: string, review: FactReview) => Promise<boolean> }) {
  const st = factState(f, now);
  const [editing, setEditing] = useState(false);
  const [editStarted, setEditStarted] = useState(f.updatedAt);
  const [text, setText] = useState(f.text);
  const [owner, setOwner] = useState(f.owner ?? '');
  const [due, setDue] = useState(f.due ?? '');
  const [showHistory, setShowHistory] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const citation = f.sources.at(-1);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, review: FactReview) => {
    if (busy) return false;
    setBusy(key);
    const ok = await onReview(f.id, { ...review, expectedUpdatedAt: review.type === 'edit' ? editStarted : f.updatedAt });
    setBusy(null);
    return ok;
  };
  const startEdit = () => {
    setEditStarted(f.updatedAt);
    setText(f.text);
    setOwner(f.owner ?? '');
    setDue(f.due ?? '');
    setEditing(true);
    requestAnimationFrame(() => document.getElementById('kb-edit-' + f.id)?.focus());
  };
  const saveEdit = async () => {
    if (await run('edit', { type: 'edit', text, owner: f.kind === 'action' ? owner : f.owner, due: f.kind === 'action' ? due : f.due })) setEditing(false);
  };

  const rejected = f.status === 'rejected';
  return (
    <article id={'project-fact-' + f.id} tabIndex={-1} class={cx('kb-fact', `is-${f.status}`, st.disputed && !rejected && 'is-disputed', st.changed && !rejected && 'is-changed')}>
      <div class="kb-fact-head">
        <div class="kb-fact-main">
          {editing ? (
            <div class="form kb-edit">
              <Field label={f.kind === 'qa' ? 'Answer' : FACT_KIND_LABEL[f.kind]} htmlFor={`kb-edit-${f.id}`} hint={f.kind === 'qa' && f.question ? `Q: ${f.question}` : undefined}>
                <TextArea id={`kb-edit-${f.id}`} value={text} onInput={setText} rows={2} />
              </Field>
              {f.kind === 'action' ? (
                <div class="kb-edit-row">
                  <Field label="Owner" htmlFor={`kb-owner-${f.id}`}>
                    <TextInput id={`kb-owner-${f.id}`} value={owner} onInput={setOwner} placeholder="Nobody yet" />
                  </Field>
                  <Field label="Due" htmlFor={`kb-due-${f.id}`}>
                    <TextInput id={`kb-due-${f.id}`} value={due} onInput={setDue} placeholder="e.g. by Friday" />
                  </Field>
                </div>
              ) : null}
            </div>
          ) : f.kind === 'qa' && f.question ? (
            <>
              <p class="kb-q">{f.question}</p>
              <p class="kb-a">{f.text}</p>
            </>
          ) : (
            <p class="kb-text">{f.text}</p>
          )}
          {!editing && f.kind === 'action' ? (
            <p class="kb-owner">
              {f.owner ? (
                <>
                  <span class="muted">Owner</span> <strong>{f.owner}</strong>
                </>
              ) : (
                <span class="muted">No owner named</span>
              )}
              {f.due ? (
                <>
                  {' · '}
                  <span class="muted">Due</span> {f.due}
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <div class="kb-fact-side">
          {st.stale ? (
            <Badge tone="warning" title={`The latest source is over ${STALE_DAYS} days old. Check that this is still true.`}>
              Possibly out of date
            </Badge>
          ) : null}
          <StatusBadgeFor status={f.status} />
          {f.history.length > 1 ? (
            <button type="button" class={cx('kb-version', showHistory && 'is-open')} aria-expanded={showHistory} title="Show earlier versions" aria-label={`Version ${f.version}, ${showHistory ? 'hide' : 'show'} history`} onClick={() => setShowHistory((v) => !v)}>
              History · v{f.version}
            </button>
          ) : null}
        </div>
      </div>

      {showHistory ? <History f={f} /> : null}

      {!rejected
        ? f.flags.map((flag, i) =>
            flag.kind === 'contradicts' ? (
              <ContradictionNotice key={i} flag={flag} f={f} project={project} busy={busy} onResolve={(keep) => void run(`resolve-${keep}`, { type: 'resolve', other: flag.factId ?? '', keep, expectedOtherUpdatedAt: project.facts.find(other => other.id === flag.factId)?.updatedAt })} />
            ) : (
              <ChangedNotice project={project.slug} key={i} flag={flag} busy={busy === 'accept'} onAccept={() => void run('accept', { type: 'accept-change' })} />
            ),
          )
        : null}

      {citation ? <div class="kb-reference">
        <div class="kb-reference-line">
          <button type="button" class="kb-source-button" aria-haspopup="dialog" onClick={() => setInspecting(true)}>
            <IconLink size={13} />{f.sources.length === 1 ? 'View source' : 'View ' + plural(f.sources.length, 'source')}
          </button>
          <span class="kb-reference-meta">
            {(citation.speaker || citation.recordingId) && <span>{citation.speaker || 'Speaker unknown'}</span>}
            {citation.recordingTitle && <span>{citation.recordingTitle}</span>}
            {citation.t !== null && <span>{duration(citation.t)}</span>}
          </span>
        </div>
        <StepCitation source={citation} guide={guide}/>
        {citation.learning?.observation && <p class="small muted">Reported check was “{citation.learning.observation}”</p>}
        {citation.quote && <q class="kb-reference-quote">{citation.quote}</q>}
      </div> : <p class="small muted">No source attached.</p>}
      {inspecting && <Dialog wide title="Fact source" onClose={() => setInspecting(false)} actions={<Button onClick={() => setInspecting(false)}>Done</Button>}>
        <p class="kb-inspected-text">{f.text}</p>
        <FactEvidence guide={guide} sources={f.sources} project={project.slug} inspect />
      </Dialog>}

      <div class="kb-actions">
        {editing ? (
          <>
            <Button size="sm" variant="primary" busy={busy === 'edit'} disabled={!text.trim()} onClick={() => void saveEdit()}>
              Save
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <span class="muted small">{f.status === 'approved' ? 'Saving updates the wording agents can use.' : 'You can view the previous wording in History.'}</span>
          </>
        ) : f.status === 'draft' ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={<IconCheck size={13} />}
              busy={busy === 'approve'}
              disabled={st.disputed || !!busy}
              title={st.disputed ? 'Settle the contradiction first' : 'Agents can use it once approved'}
              onClick={() => void run('approve', { type: 'approve' })}
            >
              Approve
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={startEdit}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} busy={busy === 'reject'} onClick={() => void run('reject', { type: 'reject' })}>
              Reject
            </Button>
            {st.disputed ? <span class="muted small">Settle the contradiction above to approve it.</span> : null}
          </>
        ) : f.status === 'approved' ? (
          <>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={startEdit}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} icon={<IconUndo size={13} />} busy={busy === 'reopen'} title="Back to draft: agents stop seeing it until you approve it again" onClick={() => void run('reopen', { type: 'reopen' })}>
              Reopen
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} busy={busy === 'reject'} onClick={() => void run('reject', { type: 'reject' })}>
              Reject
            </Button>
            {f.approvedAt ? <span class="muted small kb-approved-at">Approved {when(f.approvedAt)}</span> : null}
          </>
        ) : (
          <Button size="sm" variant="ghost" icon={<IconUndo size={13} />} busy={busy === 'reopen'} title="Back to draft, for review" onClick={() => void run('reopen', { type: 'reopen' })}>
            Reopen
          </Button>
        )}
      </div>
    </article>
  );
}

export function Sources({ sources, project }: { sources: FactSource[]; project: string }) {
  const [all, setAll] = useState(false);
  const recordings = new Set(sources.map((s) => s.recordingId)).size;
  const shown = all ? sources : sources.slice(0, 2);
  if (!sources.length) return null;
  return (
    <div class="kb-sources">
      {recordings > 1 ? <span class="kb-said">Said in {recordings} recordings</span> : null}
      <ul>
        {shown.map((s, i) => (
          <li key={i}>
            <span class="kb-src-line">
              <span class="k-who">{s.speaker || (s.recordingId ? 'Speaker unknown' : 'Project entry')}</span>
              <span class="muted">in</span>
              <RecordingLink project={project} id={s.recordingId} title={s.recordingTitle} />
              {s.t !== null ? <span class="kb-src-time">at {duration(s.t)}</span> : null}
              <span class="muted">· {when(s.recordedAt)}</span>
            </span>
            {s.quote ? <q class="kb-quote">{s.quote}</q> : null}
          </li>
        ))}
      </ul>
      {sources.length > 2 ? (
        <LinkButton onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${sources.length} moments`}</LinkButton>
      ) : null}
    </div>
  );
}

const CHANGE_LABEL: Record<Fact['history'][number]['change'], string> = { created: 'First said', updated: 'Changed by a later recording', edited: 'Edited by you' };

function History({ f }: { f: Fact }) {
  const title = (id: string | null) => (id ? (f.sources.find((s) => s.recordingId === id)?.recordingTitle ?? null) : null);
  return (
    <ol class="kb-history" aria-label="Versions">
      {[...f.history].reverse().map((v) => (
        <li key={v.version} class={cx(v.version === f.version && 'is-current')}>
          <span class="kb-history-v">v{v.version}</span>
          <span class="kb-history-main">
            <span class="kb-history-text">{v.text}</span>
            <span class="muted small">
              {CHANGE_LABEL[v.change]}
              {title(v.recordingId) ? ` in “${title(v.recordingId)}”` : ''} · {when(v.at)}
              {v.owner ? ` · owner ${v.owner}` : ''}
              {v.due ? ` · due ${v.due}` : ''}
              {v.note ? ` · ${v.note}` : ''}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Notes like "Says otherwise than k7." only name ids; a model's explanation is worth showing. */
const usefulNote = (note: string) => !!note.trim() && !/\bk\d+\b/.test(note);

export function ContradictionNotice({ flag, f, project, busy, onResolve, guided }: { guided?: boolean; flag: FactFlag; f: Fact; project: Project; busy: string | null; onResolve: (keep: 'this' | 'other' | 'both') => void }) {
  const other = project.facts.find((x) => x.id === flag.factId);
  if (!other)
    return (
      <div class="kb-flag">
        <div class="kb-flag-title">
          <IconAlert size={14} /> Another fact said otherwise
        </div>
        <p class="muted small">That fact is no longer in the project. Reload the project to clear this.</p>
      </div>
    );
  const src = other.sources[other.sources.length - 1];
  return (
    <div class="kb-flag is-contradicts" role="group" aria-label="Contradiction">
      <div class="kb-flag-title">
        <IconAlert size={14} /> {src?.learning?.kind === 'document' ? 'Document wording changed' : 'Another fact says otherwise'}
      </div>
      <blockquote class="kb-other">
        {other.kind === 'qa' && other.question ? `${other.question} — ${other.text}` : other.text}
        <span class="kb-other-meta">
          <StatusBadgeFor status={other.status} />
          {src ? (
            <span class="muted small">
              {src.speaker || src.recordingTitle || 'Source unknown'} · {when(src.recordedAt)}
            </span>
          ) : null}
        </span>
      </blockquote>
      {guided && src ? <Sources sources={[src]} project={project.slug} /> : null}
      {usefulNote(flag.note) ? <p class="muted small">{flag.note}</p> : null}
      <div class="kb-flag-actions">
        <span class="muted small">Which is right?</span>
        <Button class={guided ? 'flow-commit' : undefined} size="sm" busy={busy === 'resolve-this'} disabled={!!busy && busy !== 'resolve-this'} title="Reject the other fact" onClick={() => onResolve('this')}>
          Keep this
        </Button>
        <Button class={guided ? 'flow-commit' : undefined} size="sm" busy={busy === 'resolve-other'} disabled={!!busy && busy !== 'resolve-other'} title="Reject this fact" onClick={() => onResolve('other')}>
          Keep the other
        </Button>
        <Button class={guided ? 'flow-commit' : undefined} size="sm" variant="ghost" busy={busy === 'resolve-both'} disabled={!!busy && busy !== 'resolve-both'} title="Both are true (for example in different situations)" onClick={() => onResolve('both')}>
          Keep both
        </Button>
      </div>
      {f.status === 'approved' ? <p class="muted small">Agents still see this approved fact until you decide.</p> : null}
    </div>
  );
}

function ChangedNotice({ flag, project, busy, onAccept }: { project: string; flag: FactFlag; busy: boolean; onAccept: () => void }) {
  return (
    <div class="kb-flag is-changed" role="group" aria-label="Changed">
      <div class="kb-flag-title">
        <IconInfo size={14} /> A later recording changed this
        {flag.recordingId ? <ChangedBy id={flag.recordingId} project={project} /> : null}
      </div>
      <p class="kb-was">{flag.note}</p>
      <div class="kb-flag-actions">
        <Button size="sm" busy={busy} onClick={onAccept} title="The new wording is right; approve it when you are ready">
          Accept change
        </Button>
        <span class="muted small">The wording stays in draft until you approve it.</span>
      </div>
    </div>
  );
}

function ChangedBy({ id, project }: { id: string; project: string }) {
  const { library } = useApp();
  const r = library?.recordings.find((x) => x.id === id && x.project === project);
  if (!r) return null;
  return (
    <span class="kb-flag-src">
      {' '}
      — <RecordingLink project={project} id={id} title={r.title} />
    </span>
  );
}
