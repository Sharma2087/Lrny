// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'preact/hooks';
import type { Settings } from '../../core/schemas.ts';
import type { EngineStatus } from '../../shared/api.ts';
import type { MeetingListEntry } from '../../shared/meeting.ts';
import { IconBranch, IconChevronRight, IconFile, IconFolder, IconImport, IconLink, IconRecord, IconSettings } from '../components/icons.tsx';
import { Button, Loading, Notice, Spinner, StateBadge } from '../components/ui.tsx';
import { when } from '../format.ts';
import { useApp } from '../state.tsx';
import { MeetingIntake } from './meetings.tsx';

export function Welcome({ onProject }: { onProject: () => void }) {
  const { api, navigate } = useApp();
  const [reviewTranscript, setReviewTranscript] = useState(false);
  const [reviews, setReviews] = useState<MeetingListEntry[] | null>(null);
  const [listError, setListError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setListError(false);
    void api.listMeetings().then(
      rows => { if (current) setReviews(rows); },
      () => { if (current) setListError(true); },
    );
    return () => { current = false; };
  }, [api, retry]);
  const recent = reviews?.[0];
  const count = reviews?.length ?? 0;
  const showExample = reviews?.length === 0;
  const record = () => navigate({ view: 'record', mode: 'screen' });
  const choices = [
    ...(!showExample ? [{ title: 'Record a task', detail: 'Teach a workflow by showing the steps on screen.', icon: IconRecord, go: record }] : []),
    { title: 'Review a meeting transcript', detail: 'Choose the procedures and decisions to keep in a project.', icon: IconFile, go: () => setReviewTranscript(true) },
    { title: 'Import a video', detail: 'Draft a workflow from a saved screen recording.', icon: IconImport, go: () => navigate({ view: 'import' }) },
    { title: 'Use a recording link', detail: 'Learn from a meeting or demo you can play back.', icon: IconLink, go: () => navigate({ view: 'record', mode: 'link' }) },
    { title: 'Create a project', detail: 'Keep related workflows and approved knowledge together.', icon: IconFolder, go: onProject },
  ];
  return (
    <div class="welcome">
      {listError && <Notice tone="warning" title="Couldn’t load your meeting reviews" actions={<Button size="sm" onClick={() => setRetry(value => value + 1)}>Try again</Button>} />}
      {!reviews && !listError && <Loading label="Loading meeting reviews…" />}
      {recent && <section class="welcome-recent" aria-labelledby="welcome-recent-title">
        <div class="welcome-recent-copy">
          <p>Private meeting review</p>
          <h2 id="welcome-recent-title">{recent.title || 'Untitled meeting'}</h2>
          <small>Created <time dateTime={recent.createdAt}>{when(recent.createdAt)}</time></small>
        </div>
        <div class="welcome-recent-actions">
          <Button variant="primary" onClick={() => navigate({ view: 'meetings', id: recent.id })}>Open review</Button>
          {count > 1 && <Button variant="ghost" size="sm" onClick={() => navigate({ view: 'meetings' })}>All meeting reviews ({count})</Button>}
        </div>
      </section>}
      {showExample && <section class="welcome-intro" aria-labelledby="welcome-title">
        <div class="welcome-copy">
          <h2 id="welcome-title">Turn a demo into a skill</h2>
          <p>Show a task and explain your decisions. Lrny maps the steps and drafts a skill for you to review before an agent can use it.</p>
          <Button variant="primary" icon={<IconRecord size={16} />} onClick={record}>Record a task</Button>
        </div>
        <ExampleWorkflow />
      </section>}
      <div class="welcome-options">
        {choices.map(({ title, detail, icon: Icon, go }) => (
          <button key={title} type="button" onClick={go}>
            <Icon size={18} /><span><strong>{title}</strong><small>{detail}</small></span><IconChevronRight size={14} />
          </button>
        ))}
      </div>
      <EngineReady />
      {reviewTranscript && <MeetingIntake onClose={() => setReviewTranscript(false)} />}
    </div>
  );
}

/** An illustrative decision. Selecting a branch only changes the caption. */
function ExampleWorkflow() {
  const [choice, setChoice] = useState<'Yes' | 'No' | null>(null);
  const paths = [
    { label: 'Yes', step: 'Check the amount', detail: 'Compare the requested refund with the original payment.' },
    { label: 'No', step: 'Ask the duty lead', detail: 'Stop here until the duty lead verifies the receipt.' },
  ] as const;
  return <figure class="welcome-example">
    <figcaption>Example workflow <span aria-hidden="true">·</span> Refund review</figcaption>
    <div class="example-question"><IconBranch size={16} />Do the receipt references match?</div>
    <div class="example-paths" role="group" aria-label="Try a path through the example">
      {paths.map(path => <button key={path.label} type="button" aria-pressed={choice === path.label}
        onClick={() => setChoice(choice === path.label ? null : path.label)}>
        <strong>{path.label}</strong>{path.step}
      </button>)}
    </div>
    <p role="status">{paths.find(p => p.label === choice)?.detail ?? 'Choose a path to see what the agent would do next.'}</p>
  </figure>;
}

function EngineReady() {
  const { api, navigate } = useApp();
  const [state, setState] = useState<{ engines: Settings['engines']; status: EngineStatus[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    Promise.all([api.getSettings(), api.getEngineStatus()]).then(
      ([s, status]) => setState({ engines: s.engines, status }),
      () => setFailed(true),
    );
  }, [api]);
  const roles = state?.engines;
  const separateEndpoints = roles?.perception.provider === 'openai' && roles.reasoning.provider === 'openai'
    && roles.perception.baseUrl?.replace(/\/+$/, '') !== roles.reasoning.baseUrl?.replace(/\/+$/, '');
  const selected = state ? [...new Set([state.engines.perception.provider, state.engines.reasoning.provider])]
    .map((id) => state.status.find((e) => e.provider === id)).filter((e): e is EngineStatus => !!e) : [];
  return (
    <section class="welcome-engines" aria-label="Processing engines">
      <div>
        <h3>Processing engines</h3>
        <div class="engine-summary" role="status">
          {failed ? 'Engine status unavailable.' : !state ? <><Spinner size={12} /> Checking connections…</> : separateEndpoints ? 'Two OpenAI-compatible endpoints configured' :
            selected.map(e => <span key={e.provider} class="engine-summary-item" title={e.message}>
              {e.label} <StateBadge tone={e.unchecked ? 'neutral' : e.ok ? 'success' : 'warning'}>{e.unchecked ? 'Not checked' : e.ok ? 'Available' : 'Setup needed'}</StateBadge>
            </span>)}
        </div>
      </div>
      <Button variant="ghost" size="sm" icon={<IconSettings size={14} />} onClick={() => navigate({ view: 'settings', section: 'engines' })}>Configure engines</Button>
    </section>
  );
}
