// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Questions for the recording's owner (from dry runs, agents over MCP and reviewers): an open question takes an answer,
// which becomes Q&A knowledge on the workflow; answered ones fold away. Shared by the workflow and project views.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { OwnerQuestion, QuestionSource } from '../../core/schemas.ts';
import { useSearchTarget } from '../components/search-target.ts';
import { IconCheck } from '../components/icons.tsx';
import { Badge, Button, TextArea, type Tone } from '../components/ui.tsx';
import { plural, when } from '../format.ts';

export const QUESTION_SOURCE: Record<QuestionSource, { label: string; tone: Tone; hint: string }> = {
  'dry-run': { label: 'Dry run', tone: 'accent', hint: 'The dry run got stuck here.' },
  agent: { label: 'Agent', tone: 'warning', hint: 'An agent asked while running the workflow (over MCP).' },
  reviewer: { label: 'Reviewer', tone: 'neutral', hint: 'A person reviewing the workflow asked.' },
};

export function OwnerQuestionCard({
  q,
  anchorId,
  context,
  onAnswer,
  onDismiss,
}: {
  q: OwnerQuestion;
  anchorId: string;
  /** Where it belongs: a step link, a workflow link. */
  context?: ComponentChildren;
  onAnswer: (answer: string) => Promise<boolean>;
  onDismiss: () => Promise<boolean>;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState<'answer' | 'dismiss' | null>(null);
  const src = QUESTION_SOURCE[q.source];
  const send = async () => {
    if (busy || !answer.trim()) return;
    setBusy('answer');
    try {
      if (await onAnswer(answer.trim())) setAnswer('');
    } finally { setBusy(null); }
  };
  const dismiss = async () => {
    if (busy || answer.trim()) return;
    setBusy('dismiss');
    try { await onDismiss(); } finally { setBusy(null); }
  };
  return (
    <article id={anchorId} tabIndex={-1} class="oq-card">
      <div class="oq-meta">
        <Badge tone={src.tone} title={src.hint}>
          {src.label}
        </Badge>
        {q.by ? <span class="k-who">{q.by}</span> : null}
        {context}
        <span class="k-time">{when(q.askedAt)}</span>
      </div>
      <p class="k-question">{q.question}</p>
      {q.why ? <p class="k-note">{q.why}</p> : null}
      {q.status === 'open' ? (
        <div class="oq-answer">
          <TextArea label="Your answer" disabled={!!busy} value={answer} onInput={setAnswer} placeholder="Your answer — agents will follow it" rows={2} />
          <div class="oq-actions">
            <Button variant="ghost" size="sm" busy={busy === 'dismiss'} disabled={busy === 'answer' || !!answer.trim()} onClick={() => void dismiss()} title={answer.trim() ? 'Clear your answer before dismissing this question.' : 'Dismiss this question'}>
              Dismiss
            </Button>
            <Button variant="primary" size="sm" busy={busy === 'answer'} disabled={!answer.trim() || busy === 'dismiss'} onClick={() => void send()}>
              Answer
            </Button>
          </div>
        </div>
      ) : q.status === 'answered' ? (
        <p class="k-answer">
          {q.answer}
          <span class="oq-by">
            {q.answeredBy ?? 'You'}, {when(q.answeredAt)}
          </span>
        </p>
      ) : null}
    </article>
  );
}

/** Open questions, then the answered ones folded under "N answered". Dismissed ones are left out. */
export function OwnerQuestionList({
  questions,
  selectedId,
  keyOf = q => q.id,
  contextOf,
  onAnswer,
  onDismiss,
  empty,
}: {
  questions: OwnerQuestion[];
  selectedId?: string;
  keyOf?: (q: OwnerQuestion) => string;
  contextOf: (q: OwnerQuestion) => ComponentChildren;
  onAnswer: (q: OwnerQuestion, answer: string) => Promise<boolean>;
  onDismiss: (q: OwnerQuestion) => Promise<boolean>;
  empty: ComponentChildren;
}) {
  useSearchTarget(selectedId ? 'owner-question-' + selectedId : undefined);
  const open = questions.filter((q) => q.status === 'open');
  const answered = questions.filter((q) => q.status === 'answered');
  const card = (q: OwnerQuestion) => <OwnerQuestionCard key={keyOf(q)} anchorId={'owner-question-' + keyOf(q)} q={q} context={contextOf(q)} onAnswer={(a) => onAnswer(q, a)} onDismiss={() => onDismiss(q)} />;
  return (
    <div class="oq-list">
      {open.length ? open.map(card) : <p class="muted">{empty}</p>}
      {answered.length ? (
        <details class="about oq-answered">
          <summary>
            <span>
              <IconCheck size={13} /> {plural(answered.length, 'answered question')}
            </span>
            <span class="muted small">Kept as Q&amp;A knowledge on the workflow</span>
          </summary>
          <div class="oq-answered-body">{answered.map(card)}</div>
        </details>
      ) : null}
    </div>
  );
}
