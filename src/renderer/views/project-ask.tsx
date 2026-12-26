// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Project → Ask: a question answered from the project's own knowledge and workflows, with the sources it stands on,
// how sure the engine is and what it assumed. Where the project doesn't cover the question, the person can add what
// they know: it becomes approved knowledge under their name.
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import { engineDestination } from '../../core/llm/destination.ts';
import type { Settings } from '../../core/schemas.ts';
import { StepGuide } from './project-learning.tsx';
import type { ProjectDetail, AskEntry } from '../../shared/api.ts';
import { IconArrowRight, IconCheck, IconChevronDown, IconChevronRight, IconLock, IconSearch, IconZap } from '../components/icons.tsx';
import { useSearchTarget } from '../components/search-target.ts';
import { Badge, Button, Spinner, TextArea, cx } from '../components/ui.tsx';
import { plural, when } from '../format.ts';
import { useSetupField } from '../setup-draft.ts';
import { useApp } from '../state.tsx';
import { useEngineRouting } from './destination-line.tsx';
import { BandPill } from './understanding.tsx';

type Citation = AskEntry['citations'][number];

const KIND: Record<Citation['kind'], string> = { fact: 'Fact', step: 'Step', workflow: 'Workflow', answer: 'Answer' };
const STARTERS = ['What did we decide, and who decided it?', 'What must an agent never do without asking?', 'What is still unclear or disputed?'];

/** Match the project context and labelled draft sources selected by gatherAskSources. */
function useAskDestination() {
  const { api } = useApp();
  const routing = useEngineRouting();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.getSettings().then(setSettings, () => setFailed(true));
  }, [api]);
  if (!settings) return { ready: false, local: false, message: failed ? 'Cannot check the reasoning engine.' : 'Checking the reasoning engine…' };
  const d = engineDestination(settings.engines.reasoning, routing);
  if (settings.localOnly && !d.local) {
    return { ready: false, local: true, message: 'Local-only mode is on. Choose a local reasoning engine to ask this project.' };
  }
  const message = d.local
    ? 'Your question stays on this computer with ' + d.where + '. Answers may cite drafts.'
    : 'Your question, project title, description and relevant sources, including drafts, go to ' + d.where + '.';
  return { ready: true, local: d.local, message };
}

export function AskTab({
  asks,
  detail,
  askId,
  asking,
  onAsk,
  onResolve,
  onOpen,
}: {
  detail: ProjectDetail;
  asks: AskEntry[];
  askId?: string;
  /** The question being answered right now, if any. */
  asking: string | null;
  onAsk: (question: string) => Promise<boolean>;
  onResolve: (askId: string, answer: string) => Promise<boolean>;
  /** Opens a cited fact or step where it lives. */
  onOpen: (c: Citation) => void;
}) {
  const { navigate } = useApp();
  const destination = useAskDestination();
  const [text, setText] = useSetupField('ask', 'question', '');
  const send = async () => {
    const q = text.trim();
    if (!q || asking || !destination.ready) return;
    if (await onAsk(q)) setText(current => current.trim() === q ? '' : current);
  };
  return (
    <div class="ask">
      <div
        class="ask-box"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLTextAreaElement && !e.isComposing && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      >
        <TextArea id="project-question" label="Ask this project" value={text} onInput={setText} rows={2} placeholder="Ask about a decision, a procedure or who said what…" />
        <div class="ask-box-foot">
          <p class={cx('dest-line', destination.local && 'is-local')}>
            {destination.local ? <IconLock size={13} /> : <IconZap size={13} />}
            <span>
              {destination.message}{' '}
              <button type="button" class="link" onClick={() => navigate({ view: 'settings', section: 'engines' })}>
                {destination.ready ? 'Change engine' : 'Open Engines'}
              </button>
            </span>
          </p>
          <StepGuide detail={detail}/>
          <Button variant="primary" icon={<IconSearch size={14} />} title="Enter to ask, Shift+Enter for a new line" busy={Boolean(asking)} disabled={!destination.ready || !text.trim()} onClick={() => void send()}>
            Ask
          </Button>
        </div>
      </div>

      {asking ? (
        <article class="ask-entry is-pending" aria-live="polite">
          <h3 class="ask-q">{asking}</h3>
          <p class="muted ask-wait">
            <Spinner size={13} /> Reading what this project has on file…
          </p>
        </article>
      ) : null}

      {asks.length ? (
        asks.map((a, i) => <AskCard key={a.id} a={a} selected={a.id === askId} open={askId ? a.id === askId : i === 0 && !asking} onResolve={onResolve} onOpen={onOpen} />)
      ) : asking ? null : (
        <div class="ask-empty">
          <p class="muted">
            Lrny looks through this project’s facts, workflow steps and answers. Check the sources and assumptions, then add any missing details.
          </p>
          <div class="ask-starters">
            {STARTERS.map((s) => (
              <button key={s} type="button" class="ask-starter" onClick={() => { setText(s); document.getElementById('project-question')?.focus(); }}>
                {s} <IconArrowRight size={14} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AskCard({ a, open, selected, onResolve, onOpen }: { a: AskEntry; open: boolean; selected: boolean; onResolve: (askId: string, answer: string) => Promise<boolean>; onOpen: (c: Citation) => void }) {
  const { route } = useApp();
  const [shown, setShown] = useState(open);
  useLayoutEffect(() => { if (selected) setShown(true); }, [selected, route]);
  useSearchTarget(selected ? 'project-ask-' + a.id : undefined);
  const [know, setKnow] = useState('');
  const [moreSources, setMoreSources] = useState(false);
  const visibleCitations = moreSources ? a.citations : a.citations.slice(0, 2);
  const hiddenDrafts = a.citations.slice(visibleCitations.length).filter(c => c.status === 'draft').length;
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setShown(true);
  }, [open]);
  const add = async () => {
    if (!know.trim() || saving) return;
    setSaving(true);
    const ok = await onResolve(a.id, know.trim());
    setSaving(false);
    if (ok) setKnow('');
  };
  return (
    <article class={cx('ask-entry', shown && 'is-open')}>
      <button type="button" id={'project-ask-' + a.id} class="ask-head" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
        <span class="ask-q">{a.question}</span>
        <span class="ask-when muted small">
          {a.by ? `${a.by} · ` : ''}
          {when(a.at)}
        </span>
      </button>
      {shown ? (
        <div class="ask-body">
          <p class="ask-a">{a.answer}</p>
          <div class="ask-meta">
            {a.citations.length ? <BandPill confidence={a.confidence} /> : <Badge tone="warning">Unverified</Badge>}
            <span class="muted small">
              {a.citations.length ? plural(a.citations.length, 'source') : 'No matching citation'}
              {a.engine && a.engine !== 'none' ? ` · ${a.engine}` : ''}
            </span>
          </div>

          {a.citations.length ? (
            <ul class="ask-sources">
              {visibleCitations.map((c) => (
                <li key={c.id}>
                  <button type="button" class="ask-source" onClick={() => onOpen(c)} title="Open source">
                    <span class="ask-source-id">{c.id}</span>
                    <span class="ask-source-main">
                      <span class="ask-source-title">
                        {KIND[c.kind]} · {c.title}
                        {c.status === 'draft' ? <Badge tone="warning">Draft, not reviewed</Badge> : null}
                      </span>
                      {c.evidence ? <span class="muted small">{c.evidence}</span> : null}
                    </span>
                    <IconArrowRight size={13} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {a.citations.length > 2 && (
            <div class="ask-meta">
              <button type="button" class="link" aria-expanded={moreSources} onClick={() => setMoreSources(!moreSources)}>
                {moreSources ? 'Show fewer sources' : `Show all ${plural(a.citations.length, 'source')}`}
              </button>
              {hiddenDrafts > 0 && <Badge tone="warning">{plural(hiddenDrafts, 'additional draft source')}</Badge>}
            </div>
          )}
          {a.assumptions.length ? (
            <div class="ask-assumed">
              <h4 class="und-col-title">Assumptions</h4>
              <ul>
                {a.assumptions.map((x, i) => (
                  <li key={i}>
                    <span>{x.text}</span> <BandPill confidence={x.confidence} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {a.missing ? (
            <div class={cx('ask-missing', a.resolvedFact && 'is-resolved')}>
              <h4 class="und-col-title">
                {a.resolvedFact && <IconCheck size={15} />}
                {a.resolvedFact ? 'Answer saved' : 'Open question'}
              </h4>
              <p class="ask-missing-q">{a.missing}</p>
              {a.resolvedFact ? (
                <p class="muted small">
                  <button type="button" class="link" onClick={() => onOpen({ id: a.resolvedFact ?? '', kind: 'fact', ref: { factId: a.resolvedFact ?? undefined }, title: '', text: '', evidence: null, status: 'approved' })}>
                    View your answer
                  </button>. Ask again to check the updated guidance.
                </p>
              ) : (
                <div class="ask-know">
                  <TextArea label={a.missing} value={know} onInput={setKnow} disabled={saving} rows={2} placeholder="Write the answer you want your agents to use." />
                  <p class="small muted">Approving saves your answer as project knowledge and shares it with linked workspaces.</p>
                  <Button size="sm" variant="secondary" busy={saving} disabled={!know.trim()} onClick={() => void add()}>
                    Approve my answer
                  </Button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
