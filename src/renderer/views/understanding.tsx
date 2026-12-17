// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// "What I know · what I assumed · what I need from you": where a workflow (or a whole project) stands for an agent,
// and the one-question-at-a-time flow that settles assumptions and open questions. Every answer is saved the moment
// it is given, with who gave it, and becomes knowledge on its step.
import type { ComponentChildren } from 'preact';
import type { AnswerScope } from '../../shared/routes.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FlowItem } from '../../core/answer-items.ts';
export { flowItems, type FlowItem } from '../../core/answer-items.ts';
import { BAND_LABEL, confidenceBand, type Assumed, type Band, type Understanding } from '../../core/understanding.ts';
import { CardFlow } from '../components/card-flow.tsx';
import { IconArrowRight, IconChat, IconCheck, IconCheckCircle, IconChevronLeft } from '../components/icons.tsx';
import { Badge, Button, cx, Kbd, LinkButton, TextArea } from '../components/ui.tsx';
import { plural, when } from '../format.ts';
import { QUESTION_SOURCE } from './owner-questions.tsx';

const BAND_HINT: Record<Band, string> = {
  likely: 'Likely right: the recording all but says so.',
  unsure: 'Unsure: the most plausible of a few readings.',
  guess: 'A guess: there was little to go on.',
};

/** Confidence as a word and a three-step meter, never a bare percentage. */
export function BandPill({ confidence }: { confidence: number | null }) {
  const band = confidenceBand(confidence);
  const filled = band === 'likely' ? 3 : band === 'unsure' ? 2 : 1;
  return (
    <span class={cx('band', `is-${band}`)} title={BAND_HINT[band]}>
      <span class="band-meter" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <i key={i} class={i < filled ? 'on' : undefined} />
        ))}
      </span>
      {BAND_LABEL[band]}
    </span>
  );
}

type Steps = Understanding['steps'];

/** Steps by where they stand: clear, walked on an assumption, waiting for the owner, not rehearsed. */
export function ReadinessBar({ steps, compact }: { steps: Steps; compact?: boolean }) {
  const parts: { key: string; n: number; label: string }[] = [
    { key: 'ready', n: steps.ready, label: 'clear' },
    { key: 'assumed', n: steps.assumed, label: 'assumed' },
    { key: 'needs', n: steps.needsYou, label: steps.needsYou === 1 ? 'needs you' : 'need you' },
    { key: 'unknown', n: steps.unknown, label: 'not rehearsed' },
  ].filter((p) => p.n > 0);
  const text = parts.map((p) => `${p.n} ${p.label}`).join(' · ') || 'No steps';
  return (
    <div class={cx('rbar', compact && 'is-compact')}>
      <div class="rbar-track" role="img" aria-label={`${steps.total} steps: ${text}`}>
        {parts.map((p) => (
          <i key={p.key} class={`is-${p.key}`} style={{ flexGrow: p.n }} />
        ))}
      </div>
      {compact ? null : (
        <div class="rbar-legend">
          {parts.map((p) => (
            <span key={p.key} class={`is-${p.key}`}>
              <i aria-hidden="true" />
              <strong>{p.n}</strong> {p.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

const HEADLINE: Record<Understanding['verdict'], (n: number) => { title: string; sub: string }> = {
  ready: () => ({ title: 'Ready for an agent', sub: 'The rehearsal covered every step. Check permissions before use.' }),
  'needs-answers': (n) => ({
    title: n ? plural(n, 'item to review', 'items to review') : 'Review the rehearsal',
    sub: 'Check assumptions and resolve any blocked or skipped steps before using this workflow.',
  }),
  'not-ready': () => ({ title: 'Not ready to automate', sub: 'Check the dry run for missing steps. Fill in the gaps and rehearse again.' }),
  unknown: () => ({ title: 'Not rehearsed yet', sub: 'Write the brief: a dry run then shows where an agent would have to guess or stop.' }),
};

const MAX_ROWS = 4;

export function UnderstandingPanel({
  u,
  items,
  stepRef,
  onStart,
  onConfirm,
  onShowKnowledge,
}: {
  u: Understanding;
  items: FlowItem[];
  /** A step as a link that shows it in the graph. */
  stepRef: (nodeId: string | null) => ComponentChildren;
  /** Opens the answer flow, at one item when given. */
  onStart: (key?: string) => void;
  /** "That's right" straight from the panel. */
  onConfirm: (item: FlowItem) => Promise<boolean>;
  onShowKnowledge: () => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const head = HEADLINE[u.verdict](items.length);
  const assumed = items.filter((it) => it.assumption);
  const needs = items.filter((it) => it.question && !it.assumption);
  const confirm = async (it: FlowItem) => {
    setConfirming(it.key);
    await onConfirm(it);
    setConfirming(null);
  };
  const more = (n: number) => (n > MAX_ROWS ? <li class="und-more muted small">and {n - MAX_ROWS} more in “Answer now”</li> : null);

  return (
    <section class={cx('und', `is-${u.verdict}`)} aria-label="Where this stands">
      <div class="und-head">
        <div class="und-headline">
          <h3 class="und-title">{head.title}</h3>
          <p class="muted small">{head.sub}</p>
        </div>
        {items.length ? (
          <Button variant="primary" icon={<IconChat size={15} />} onClick={() => onStart()}>
            Answer now <span class="und-count">{items.length}</span>
          </Button>
        ) : null}
      </div>
      {u.steps.total ? <ReadinessBar steps={u.steps} /> : null}
      <div class="und-cols">
        <div class="und-col is-known">
          <h4 class="und-col-title">
            <span class="und-glyph" aria-hidden="true">
              <IconCheck size={12} />
            </span>
            What I know
          </h4>
          <ul class="und-list">
            {u.steps.ready ? (
              <li>
                <strong>{u.steps.ready}</strong> of {plural(u.steps.total, 'step')} {u.steps.ready === 1 ? 'is' : 'are'} clear to an agent
                {u.steps.confirmed ? <span class="muted"> · {u.steps.confirmed} checked by you</span> : null}
              </li>
            ) : null}
            {u.answers.slice(0, 2).map((a) => (
              <li key={a.questionId}>
                <span class="und-quote">{a.answer}</span>
                <span class="und-src muted small">
                  {a.confirmedAssumption ? 'Confirmed by' : 'Answered by'} {a.by ?? 'you'}
                  {a.at ? `, ${when(a.at)}` : ''}
                </span>
              </li>
            ))}
            {u.answers.length > 2 ? <li class="muted small">and {plural(u.answers.length - 2, 'more answer')} from you</li> : null}
            {u.knowledge ? (
              <li>
                <LinkButton onClick={onShowKnowledge}>{plural(u.knowledge, 'note')} from the recordings</LinkButton>
                <span class="muted small"> — who asked, who answered</span>
              </li>
            ) : null}
            {!u.steps.ready && !u.answers.length && !u.knowledge ? <li class="muted">Nothing confirmed yet.</li> : null}
          </ul>
        </div>

        <div class="und-col is-assumed">
          <h4 class="und-col-title">
            <span class="und-glyph" aria-hidden="true">
              ≈
            </span>
            What I assumed
          </h4>
          <ul class="und-list">
            {assumed.slice(0, MAX_ROWS).map((it) => (
              <li key={it.key} class="und-item">
                <div class="und-item-meta">
                  {it.step ? stepRef(it.step.nodeId) : <span class="muted small">The workflow as a whole</span>}
                  <BandPill confidence={it.assumption?.confidence ?? null} />
                </div>
                <p class="und-quote">{it.assumption?.text}</p>
                <div class="und-item-actions">
                  <Button size="sm" icon={<IconCheck size={13} />} busy={confirming === it.key} onClick={() => void confirm(it)} title="Save it as the answer, with your name">
                    That’s right
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onStart(it.key)}>
                    Not quite…
                  </Button>
                </div>
              </li>
            ))}
            {more(assumed.length)}
            {!assumed.length ? <li class="muted">Nothing is being guessed.</li> : null}
          </ul>
        </div>

        <div class="und-col is-needs">
          <h4 class="und-col-title">
            <span class="und-glyph" aria-hidden="true">
              ?
            </span>
            What I need from you
          </h4>
          <ul class="und-list">
            {needs.slice(0, MAX_ROWS).map((it) => (
              <li key={it.key} class="und-item">
                <div class="und-item-meta">{it.step ? stepRef(it.step.nodeId) : <span class="muted small">The workflow as a whole</span>}</div>
                <button type="button" class="und-ask" onClick={() => onStart(it.key)}>
                  {it.question?.question}
                  <IconArrowRight size={13} />
                </button>
              </li>
            ))}
            {more(needs.length)}
            {!needs.length ? <li class="muted">{assumed.length ? 'Only a yes or no on the assumptions.' : 'Nothing waits for you.'}</li> : null}
          </ul>
        </div>
      </div>
    </section>
  );
}

type Outcome = 'confirmed' | 'answered' | 'skipped' | 'dismissed';

/**
 * One card at a time. An assumption takes one key: Y (that's right) or N (not quite, then type what is right).
 * A plain question takes a typed answer. Each answer is saved before the next card shows, so closing early loses nothing.
 */
export function AnswerFlow({
  items,
  scope,
  startKey,
  onAnswer,
  onDismiss,
  onClose,
  onCheckProject,
  onShowKnowledge,
}: {
  items: FlowItem[];
  scope?: AnswerScope;
  startKey?: string;
  /** Saves the answer (the assumption's own words when it is confirmed). */
  onAnswer: (item: FlowItem, answer: string) => Promise<boolean>;
  /** Not a real gap: only for questions on file. */
  onDismiss: (item: FlowItem) => Promise<boolean>;
  onClose: () => void;
  onShowKnowledge?: () => void;
  onCheckProject?: (key: string) => void;
}) {
  // The list as it was when the flow opened: answered cards must not vanish under the person.
  const [list] = useState(() => {
    const shown = scope ? items.filter(item => Boolean(item.assumption) === (scope === 'assumptions')) : items;
    const at = startKey ? shown.findIndex((x) => x.key === startKey) : -1;
    return at > 0 ? [...shown.slice(at), ...shown.slice(0, at)] : shown;
  });
  const [i, setI] = useState(0);
  const [done, setDone] = useState<Record<string, Outcome>>({});
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<Outcome | null>(null);
  const [saved, setSaved] = useState<Outcome | null>(null);

  const area = useRef<HTMLDivElement>(null);
  const item = list[i];
  const finished = i >= list.length;
  const count = (o: Outcome) => Object.values(done).filter((x) => x === o).length;

  const next = (key: string, outcome: Outcome) => {
    setDone((d) => ({ ...d, [key]: outcome }));
    setSaved(outcome);
    // A beat to see that it was saved, then on to the next card.
    setTimeout(
      () => {
        setSaved(null);
        setWriting(false);
        setText('');
        setI((n) => n + 1);
      },
      outcome === 'skipped' ? 0 : 520,
    );
  };
  const answer = async (value: string, outcome: Outcome) => {
    if (!item || busy || saved || !value.trim()) return;
    setBusy(outcome);
    const ok = await onAnswer(item, value.trim());
    setBusy(null);
    if (ok) next(item.key, outcome);
  };
  const dismiss = async () => {
    if (!item?.question || busy || saved) return;
    setBusy('dismissed');
    const ok = await onDismiss(item);
    setBusy(null);
    if (ok) next(item.key, 'dismissed');
  };
  const skip = () => item && !busy && !saved && next(item.key, 'skipped');
  const back = () => {
    if (busy || saved || i === 0) return;
    setWriting(false);
    setText('');
    setI((n) => n - 1);
  };
  const write = () => {
    setWriting(true);
    requestAnimationFrame(() => area.current?.querySelector('textarea')?.focus());
  };
  const mustWrite = Boolean(item) && (!item?.assumption || writing);

  useEffect(() => {
    if (item && !item.assumption) requestAnimationFrame(() => area.current?.querySelector('textarea')?.focus());
  }, [i]);

  const settled = count('confirmed') + count('answered');
  const src = item?.question ? QUESTION_SOURCE[item.question.source] : QUESTION_SOURCE['dry-run'];

  return (
    <CardFlow label={scope === 'assumptions' ? 'Confirm assumptions' : 'Answer questions'} keys={list.map(x => x.key)} index={i} outcomes={done} onClose={onClose}
      shortcuts={finished || busy || saved ? {} : {
        y: item?.assumption && !writing ? () => void answer(item.assumption!.text, 'confirmed') : undefined,
        n: item?.assumption && !writing ? write : undefined,
        s: skip, arrowright: skip, arrowleft: back,
        'mod+s': mustWrite ? () => void answer(text, 'answered') : undefined,
      }}
      hint={<>{mustWrite ? <><Kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}</Kbd> <Kbd>S</Kbd> save</>
        : <><Kbd>Y</Kbd> confirm · <Kbd>N</Kbd> edit</>} · <Kbd>S</Kbd> skip · <Kbd>Esc</Kbd> close</>}>
        {finished || !item ? (
          <div class="flow-done">
            <span class="flow-done-mark" aria-hidden="true">
              <IconCheckCircle size={34} />
            </span>
            <h2 class="flow-question">{settled ? `${plural(settled, 'answer')} saved` : !list.length ? (scope === 'assumptions' ? 'No assumptions to confirm' : 'No open questions') : 'Nothing was changed'}</h2>
            <p class="flow-why">
              {settled
                ? `Each one is now knowledge on its step, with your name and today’s date, and agents get it the next time they read the workflow.${count('confirmed') ? ` ${plural(count('confirmed'), 'assumption')} confirmed as it stood.` : ''}`
                : list.length ? 'You can come back to these at any time.' : 'Everything in this review has been settled.'}
              {count('skipped') ? ` ${plural(count('skipped'), 'question')} skipped: ${count('skipped') === 1 ? 'it stays' : 'they stay'} open.` : ''}
              {count('dismissed') ? ` ${count('dismissed')} set aside.` : ''}
            </p>
            <div class="flow-actions is-end">
              {settled && onShowKnowledge ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    onClose();
                    onShowKnowledge();
                  }}
                >
                  See the knowledge
                </Button>
              ) : null}
              <Button variant="primary" autoFocus onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div key={item.key} class={cx('flow-card', saved && 'is-saved')} ref={area}>
            <div class="flow-meta">
              <Badge tone={src.tone} title={src.hint}>
                {src.label}
              </Badge>
              {onCheckProject && item.question && <Button size="sm" disabled={!!busy || !!saved || !!text} onClick={() => onCheckProject('owner:' + item.question!.id)}>Check project knowledge</Button>}
              {item.question?.by && item.question.by !== src.label ? <span class="k-who">{item.question.by}</span> : null}
              {item.workflowTitle ? <span class="flow-wf">{item.workflowTitle}</span> : null}
              {item.step ? (
                <span class="flow-step">
                  {item.step.number ? <span class="k-link-num">{item.step.number}</span> : null} {item.step.title}
                </span>
              ) : null}
            </div>

            {item.assumption ? (
              <>
                <p class="flow-kicker">Until you say otherwise, I’ll assume</p>
                <h2 class="flow-question is-assumption">{item.assumption.text}</h2>
                <div class="flow-band">
                  <BandPill confidence={item.assumption.confidence} />
                  {item.question && !item.question.question.startsWith('Is this right?') ? <span class="flow-why">It answers: {item.question.question}</span> : null}
                </div>
                {item.assumption.because ? <p class="flow-why">{item.assumption.because}</p> : null}
              </>
            ) : (
              <>
                <h2 class="flow-question">{item.question?.question}</h2>
                {item.question?.why ? <p class="flow-why">{item.question.why}</p> : null}
                <p class="flow-why is-strong">There’s no safe guess here: an agent stops at this step until you answer.</p>
              </>
            )}

            {mustWrite ? (
              <div class="flow-write">
                <TextArea value={text} onInput={setText} placeholder={item.assumption ? 'What’s right instead? One or two sentences.' : 'Your answer, in a sentence or two. Agents will follow it.'} rows={3} />
              </div>
            ) : null}

            <div class="flow-actions">
              <div class="flow-secondary">
                {i > 0 ? <Button variant="ghost" size="sm" icon={<IconChevronLeft size={14} />} label="Back" onClick={back} /> : null}
                <Button variant="ghost" size="sm" onClick={skip} disabled={Boolean(busy)}>
                  Skip
                </Button>
                {item.question ? (
                  <Button variant="ghost" size="sm" busy={busy === 'dismissed'} onClick={() => void dismiss()} title="Not a real gap: set it aside for good">
                    Not a real gap
                  </Button>
                ) : null}
              </div>
              {mustWrite ? (
                <Button class="flow-commit" variant="primary" busy={busy === 'answered'} disabled={!text.trim()} onClick={() => void answer(text, 'answered')}>
                  Save answer
                </Button>
              ) : (
                <div class="flow-primary">
                  <Button onClick={write} disabled={Boolean(busy)}>
                    Not quite…
                  </Button>
                  <Button class="flow-commit" variant="primary" icon={<IconCheck size={15} />} busy={busy === 'confirmed'} onClick={() => item.assumption && void answer(item.assumption.text, 'confirmed')}>
                    That’s right
                  </Button>
                </div>
              )}
            </div>

            {saved && saved !== 'skipped' ? (
              <div class="flow-stamp" role="status">
                <IconCheckCircle size={22} /> {saved === 'dismissed' ? 'Set aside' : saved === 'confirmed' ? 'Confirmed' : 'Saved'}
              </div>
            ) : null}
          </div>
        )}

    </CardFlow>
  );
}
