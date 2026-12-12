// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A recording's meeting notes: summary, topics, decisions, action items, facts/rules/risks, every question (answered or
// not) and who spoke. Each item carries the time it was said. Empty sections are left out.
import type { ComponentChildren } from 'preact';
import type { MeetingNotes, NoteFact } from '../../core/schemas.ts';
import { IconAlert, IconArrowRight, IconBranch, IconChat, IconFlag, IconInfo, IconShield, IconUsers } from '../components/icons.tsx';
import { useSearchTarget } from '../components/search-target.ts';
import { Badge, Card, type Tone } from '../components/ui.tsx';
import { duration, elapsed, percent, plural, when } from '../format.ts';

const FACT_KIND: Record<NoteFact['kind'], { label: string; tone: Tone }> = {
  fact: { label: 'Fact', tone: 'neutral' },
  rule: { label: 'Rule', tone: 'accent' },
  risk: { label: 'Risk', tone: 'warning' },
};

function At({ t }: { t: number | null }) {
  return t === null ? null : (
    <span class="mn-time" title="When it was said in the recording">
      {duration(t)}
    </span>
  );
}

function Section({ title, icon, count, children }: { title: string; icon: ComponentChildren; count: number; children: ComponentChildren }) {
  if (!count) return null;
  return (
    <section class="mn-section">
      <h3 class="subhead">
        {icon} {title}
        <span class="kb-group-count">{count}</span>
      </h3>
      <ul class="mn-list">{children}</ul>
    </section>
  );
}

export function MeetingNotesCard({ notes, noteId }: { notes: MeetingNotes; noteId?: string }) {
  useSearchTarget(noteId ? 'recording-note-' + noteId : undefined);
  const answered = notes.qa.filter((q) => q.answer);
  const open = notes.qa.filter((q) => !q.answer);
  const talk = notes.people.reduce((a, p) => a + p.seconds, 0);
  const loudest = Math.max(1, ...notes.people.map((p) => p.seconds));
  const people = [...notes.people].sort((a, b) => b.seconds - a.seconds);
  return (
    <Card title="Meeting notes" actions={<span class="muted small">Written {when(notes.createdAt)}</span>} class="mn-card">
      <div id="recording-note-summary" tabIndex={-1}>
        {notes.summary ? <p class="mn-summary">{notes.summary}</p> : null}
        {notes.topics.length ? (
          <div class="chips mn-topics" aria-label="Topics">
            {notes.topics.map((t) => (
              <span key={t} class="chip">
                {t}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div class="mn-grid">
        <Section title="Decisions" icon={<IconBranch size={14} />} count={notes.decisions.length}>
          {notes.decisions.map((d) => (
            <li key={d.id} id={'recording-note-decision:' + d.id} tabIndex={-1}>
              <p class="mn-text">{d.text}</p>
              <p class="mn-meta">
                {d.madeBy ? <span class="k-who">{d.madeBy}</span> : <span class="muted">Decided together</span>}
                <At t={d.t} />
              </p>
              {d.quote ? <q class="kb-quote">{d.quote}</q> : null}
            </li>
          ))}
        </Section>

        <Section title="Action items" icon={<IconFlag size={14} />} count={notes.actions.length}>
          {notes.actions.map((a) => (
            <li key={a.id} id={'recording-note-action:' + a.id} tabIndex={-1}>
              <p class="mn-text">{a.text}</p>
              <p class="mn-meta">
                {a.owner ? <span class="k-who">{a.owner}</span> : <span class="muted">No owner named</span>}
                {a.due ? <span>· due {a.due}</span> : null}
                <At t={a.t} />
              </p>
            </li>
          ))}
        </Section>

        <Section title="Facts, rules and risks" icon={<IconShield size={14} />} count={notes.facts.length}>
          {notes.facts.map((f) => (
            <li key={f.id} id={'recording-note-fact:' + f.id} tabIndex={-1}>
              <p class="mn-text">
                <Badge tone={FACT_KIND[f.kind].tone}>{FACT_KIND[f.kind].label}</Badge> {f.text}
              </p>
              <p class="mn-meta">
                {f.speaker ? <span class="k-who">{f.speaker}</span> : null}
                <At t={f.t} />
              </p>
            </li>
          ))}
        </Section>

        <Section title="Questions" icon={<IconChat size={14} />} count={notes.qa.length}>
          {answered.map((q) => (
            <li key={q.id} id={'recording-note-qa:' + q.id} tabIndex={-1}>
              <p class="mn-meta">
                <span class="k-who">{q.asker ?? 'Someone'}</span>
                <IconArrowRight size={12} class="muted" />
                <span class="k-who">{q.answerer ?? 'someone'}</span>
                <At t={q.t} />
              </p>
              <p class="mn-text mn-q">{q.question}</p>
              <p class="k-answer">{q.answer}</p>
            </li>
          ))}
          {open.map((q) => (
            <li key={q.id} id={'recording-note-qa:' + q.id} tabIndex={-1}>
              <p class="mn-meta">
                <span class="k-who">{q.asker ?? 'Someone'}</span>
                <Badge tone="warning" icon={<IconAlert size={11} />}>
                  Open question
                </Badge>
                <At t={q.t} />
              </p>
              <p class="mn-text mn-q">{q.question}</p>
            </li>
          ))}
        </Section>
      </div>

      {people.length ? (
        <details class="mn-section mn-people">
          <summary><IconUsers size={14} /> Speaking time in saved notes</summary>
          <p class="hint">Estimated from the duration of passages for each saved speaker or channel label.</p>
          <ul class="mn-speakers">
            {people.map((p) => (
              <li key={p.name}>
                <span class="mn-speaker-name">{p.name}</span>
                <span class="mn-bar" aria-hidden="true">
                  <span style={{ width: percent(p.seconds / loudest) }} />
                </span>
                <span class="mn-speaker-stat">
                  {elapsed(p.seconds)} · {plural(p.turns, 'turn')}
                  {talk ? <span class="muted"> · {percent(p.seconds / talk)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {!notes.decisions.length && !notes.actions.length && !notes.facts.length && !notes.qa.length ? (
        <p class="muted small">
          <IconInfo size={13} /> No decisions, action items, facts or questions came up in this recording.
        </p>
      ) : null}
    </Card>
  );
}
