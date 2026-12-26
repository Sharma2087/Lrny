// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Automation tab: the brief an agent needs to run the workflow without the screen (trigger, inputs, outputs, systems,
// how to do and check each step, rules, exception checks, when to ask a person), the dry run that rehearsed it, and the
// questions for the owner that both raised. System suggestions are the engine's guesses: shown as things to check.
import { AccessPanel } from './workflow-access.tsx';
import type { ComponentChildren } from 'preact';
import type { AutomationMode, BriefResult, DryRunResult, OwnerQuestion, Workflow } from '../../core/schemas.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { IconAlert, IconRefresh, IconZap } from '../components/icons.tsx';
import { Badge, Button, EmptyState, Markup, Notice, type Tone } from '../components/ui.tsx';
import { plainTitle, plural, when } from '../format.ts';
import { assessRehearsal, type Understanding } from '../../core/understanding.ts';
import { OwnerQuestionList } from './owner-questions.tsx';
import { BandPill, UnderstandingPanel, type FlowItem } from './understanding.tsx';

const MODE: Record<AutomationMode, { label: string; tone: Tone; hint: string }> = {
  api: { label: 'API', tone: 'accent', hint: 'Through the system’s API' },
  cli: { label: 'CLI', tone: 'success', hint: 'With a command-line tool' },
  mcp: { label: 'MCP', tone: 'success', hint: 'Through an MCP server the agent has' },
  ui: { label: 'UI', tone: 'accent', hint: 'By operating the app’s screen, as recorded' },
  human: { label: 'Person', tone: 'warning', hint: 'A person does this step' },
};

const ACCESS: Record<BriefResult['systems'][number]['access'], { label: string; tone: Tone }> = {
  api: { label: 'API', tone: 'neutral' },
  cli: { label: 'CLI', tone: 'neutral' },
  mcp: { label: 'MCP', tone: 'neutral' },
  ui: { label: 'UI only', tone: 'accent' },
  unknown: { label: 'Not known', tone: 'neutral' },
};

const TRIGGER: Record<BriefResult['trigger']['kind'], string> = { event: 'Event', schedule: 'Schedule', request: 'On request', unknown: 'Not clear' };

const VERDICT: Record<DryRunResult['verdict'], { label: string; tone: Tone; text: string }> = {
  ready: { label: 'Ready', tone: 'success', text: 'The rehearsal covered every step. Check access in the receiving agent before use.' },
  'needs-answers': { label: 'Needs answers', tone: 'warning', text: 'An agent would get stuck until the questions below are answered.' },
  'not-ready': { label: 'Not ready', tone: 'danger', text: 'Too much is missing for an agent to run it yet.' },
};

const OUTCOME: Record<DryRunResult['walkthrough'][number]['outcome'], { label: string; tone: Tone }> = {
  ready: { label: 'Ready', tone: 'success' },
  unclear: { label: 'Unclear', tone: 'warning' },
  blocked: { label: 'Blocked', tone: 'danger' },
};

export function AutomationTab({
  detail,
  questionId,
  wf,
  numbers,
  onShowStep,
  writing,
  onWrite,
  onAnswer,
  onDismiss,
  und,
  flow,
  onStartFlow,
  onConfirm,
  onShowKnowledge,
}: {
  detail: WorkflowDetail;
  questionId?: string;
  wf: Workflow;
  numbers: Map<string, string>;
  onShowStep: (id: string) => void;
  writing: boolean;
  onWrite: () => void;
  onAnswer: (q: OwnerQuestion, answer: string) => Promise<boolean>;
  onDismiss: (q: OwnerQuestion) => Promise<boolean>;
  /** What is known, assumed and needed, and the same as cards for the answer flow. */
  und: Understanding | null;
  flow: FlowItem[];
  onStartFlow: (key?: string) => void;
  onConfirm: (item: FlowItem) => Promise<boolean>;
  onShowKnowledge: () => void;
}) {
  const a = detail.automation;
  const rehearsal = a?.dryRun ? assessRehearsal(wf, a.dryRun) : null;
  const step = (id: string | null) => (id ? <StepRef wf={wf} id={id} numbers={numbers} onShow={onShowStep} /> : null);
  const panel = und ? <UnderstandingPanel u={und} items={flow} stepRef={step} onStart={onStartFlow} onConfirm={onConfirm} onShowKnowledge={onShowKnowledge} /> : null;

  const questions = (
    <details id="au-questions" class="au-group">
      <summary>Questions for the owner</summary>
      <p class="muted small">Answers become part of this workflow’s knowledge.</p>
      <OwnerQuestionList
        selectedId={questionId}
        questions={detail.questions}
        contextOf={(q) => step(q.nodeId)}
        onAnswer={onAnswer}
        onDismiss={onDismiss}
        empty={detail.questions.length ? 'No open questions.' : 'No questions yet.'}
      />
    </details>
  );

  if (!a) {
    return (
      <div class="au">
        <EmptyState
          art={<IconZap size={28} />}
          title="No automation brief yet"
          actions={
            <Button variant={flow.length && detail.questions.length ? 'secondary' : 'primary'} icon={<IconZap size={15} />} busy={writing} onClick={onWrite}>
              Write the brief
            </Button>
          }
        >
          The brief describes what starts the workflow, what an agent needs and when to ask for help.
          A dry run uses sample inputs to find gaps.
          <p class="muted small au-wait">{writing ? 'Writing the brief and checking each step. You can keep working.' : 'This takes about a minute and uses the reasoning engine in Settings → Engines.'}</p>
        </EmptyState>
        <AccessPanel wf={wf} step={step}/>
        {detail.questions.length ? panel : null}
        {detail.questions.length ? questions : null}
      </div>
    );
  }

  const b = a.brief;

  return (
    <div class="au">
      {!detail.automationCurrent ? (
        <Notice
          tone="warning"
          title="The workflow changed since this brief was written"
          actions={
            <Button size="sm" variant={flow.length ? 'secondary' : 'primary'} icon={<IconRefresh size={13} />} busy={writing} onClick={onWrite}>
              Update brief
            </Button>
          }
        >
          This brief covers version {a.workflowVersion}. Update it for version {wf.version} before using it.
        </Notice>
      ) : null}
      <AccessPanel wf={wf} step={step}/>
      {panel}

      <div class="au-head">
        <p class="au-summary">{b.summary}</p>
        <div class="au-head-meta">
          <span class="muted small">
            Written {when(a.createdAt)}
            {a.engine ? ` with ${a.engine}` : ''}
            {writing ? ' · writing a new one…' : ''}
          </span>
          {detail.automationCurrent ? (
            <Button size="sm" variant="ghost" icon={<IconRefresh size={13} />} busy={writing} onClick={onWrite} title="Write the brief and dry run again (about a minute)">
              Write again
            </Button>
          ) : null}
        </div>
      </div>

      <details class="au-group">
        <summary>Automation brief</summary>
        <div class="au-brief">
          <section class="au-section">
            <h3 class="subhead">Trigger</h3>
            <div class="au-box">
              <p>
                <Badge tone={b.trigger.kind === 'unknown' ? 'warning' : 'accent'}>{TRIGGER[b.trigger.kind]}</Badge> {b.trigger.description}
              </p>
              {b.trigger.signals.length ? (
                <div class="au-signals">
                  <span class="muted small">Signals</span>
                  {b.trigger.signals.map((s) => (
                    <code key={s}>{s}</code>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          {b.inputs.length || b.outputs.length ? (
            <div class="au-io-grid">
              {b.inputs.length ? (
                <section class="au-section">
                  <h3 class="subhead">Inputs</h3>
                  <dl class="au-io">
                    {b.inputs.map((x) => (
                      <div key={x.name}>
                        <dt>
                          <code>{x.name}</code>
                        </dt>
                        <dd>
                          {x.description}
                          {x.source || x.example ? (
                            <span class="au-io-sub">
                              {x.source ? <>From {x.source}</> : null}
                              {x.source && x.example ? ' · ' : null}
                              {x.example ? <>e.g. {x.example}</> : null}
                            </span>
                          ) : null}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null}
              {b.outputs.length ? (
                <section class="au-section">
                  <h3 class="subhead">Outputs</h3>
                  <dl class="au-io">
                    {b.outputs.map((x) => (
                      <div key={x.name}>
                        <dt>
                          <code>{x.name}</code>
                        </dt>
                        <dd>
                          {x.description}
                          {x.destination ? <span class="au-io-sub">To {x.destination}</span> : null}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null}
            </div>
          ) : null}

          {b.systems.length ? (
            <section class="au-section">
              <h3 class="subhead">
                Suggested interfaces <span class="au-unverified">Verify in your agent</span>
              </h3>
              <ul class="au-systems">
                {b.systems.map((s) => (
                  <li key={s.name}>
                    <div class="au-system-head">
                      <strong>{s.name}</strong>
                      <Badge tone={ACCESS[s.access].tone}>{ACCESS[s.access].label}</Badge>
                      <span class="muted small">{s.usedFor}</span>
                    </div>
                    {s.suggestion ? (
                      <div class="au-suggestion">
                        <span class="au-suggestion-label">Suggestion — check before relying on it</span>
                        <code>{s.suggestion}</code>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {b.steps.length ? (
            <section class="au-section">
              <h3 class="subhead">Steps</h3>
              <ol class="au-steps">
                {b.steps.map((s) => (
                  <li key={s.nodeId}>
                    <div class="au-step-head">
                      {step(s.nodeId)}
                      <Badge tone={MODE[s.mode].tone} title={MODE[s.mode].hint}>
                        {MODE[s.mode].label}
                      </Badge>
                    </div>
                    <p class="au-how">
                      <Markup text={s.how} />
                    </p>
                    {s.verify ? (
                      <p class="au-verify">
                        <span class="au-label">Check</span> <Markup text={s.verify} />
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {b.rules.length ? (
            <section class="au-section">
              <h3 class="subhead">Rules</h3>
              <ul class="au-list">
                {b.rules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </section>
          ) : null}

          {b.exceptions.length ? (
            <section class="au-section">
              <h3 class="subhead">Exception checks</h3>
              <ul class="au-cards">
                {b.exceptions.map((x, i) => (
                  <li key={i}>
                    <p>
                      <span class="au-label">If</span> {x.condition}
                    </p>
                    <p>
                      <span class="au-label">Check</span> {x.check}
                    </p>
                    <p>
                      <span class="au-label">Then</span> {x.handling}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {b.askHuman.length ? (
            <section class="au-section">
              <h3 class="subhead">When to ask a person</h3>
              <ul class="au-cards">
                {b.askHuman.map((x, i) => (
                  <li key={i}>
                    <p>
                      <strong>{x.when}</strong>
                    </p>
                    <p class="muted small">{x.why}</p>
                    {x.nodeId ? <div class="au-step-head">{step(x.nodeId)}</div> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </details>
      <details class="au-group">
        <summary>
          Dry run
          {rehearsal && detail.automationCurrent && (
            <Badge tone={VERDICT[rehearsal.run.verdict].tone}>{VERDICT[rehearsal.run.verdict].label}</Badge>
          )}
        </summary>
        {rehearsal ? <>
          {detail.automationCurrent && !!rehearsal.missing.length && <div class="au-box">
            <strong>Not rehearsed</strong>
            <p class="muted small">Review these steps and write the brief again before relying on this path.</p>
            <ul>{rehearsal.missing.map(id => <li key={id}>{step(id)}</li>)}</ul>
          </div>}
          <DryRun run={rehearsal.run} step={step} current={detail.automationCurrent} />
        </> : <p class="muted">No dry run yet. Write the brief again to rehearse it.</p>}
      </details>
      {questions}
    </div>
  );
}

function DryRun({ run, step, current }: { run: DryRunResult; current: boolean; step: (id: string | null) => ComponentChildren }) {
  return (
    <div class="au-box">
      <p class="muted small">{current ? VERDICT[run.verdict].text : "This rehearsal covers an older version."}</p>
      <p>
        <span class="au-label">Scenario</span> {run.scenario}
      </p>
      {run.inputs.length ? (
        <div class="au-signals">
          <span class="muted small">With</span>
          {run.inputs.map((x) => (
            <code key={x.name}>
              {x.name} = {x.value}
            </code>
          ))}
        </div>
      ) : null}
      <ol class="au-walk">
        {run.walkthrough.map((w, i) => (
          <li key={i} class={`is-${w.outcome}`}>
            <Badge tone={OUTCOME[w.outcome].tone}>
              {w.outcome === 'ready' ? null : <IconAlert size={11} />}
              {OUTCOME[w.outcome].label}
            </Badge>
            <span class="au-walk-main">
              {step(w.nodeId)}
              <span class="au-walk-note">{w.note}</span>
              {w.assumption ? (
                <span class="au-walk-assumed">
                  <BandPill confidence={w.confidence} /> Assumed: {w.assumption}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepRef({ wf, id, numbers, onShow }: { wf: Workflow; id: string; numbers: Map<string, string>; onShow: (id: string) => void }) {
  const n = wf.nodes.find((x) => x.id === id);
  if (!n) return <span class="k-link is-gone">A step that was removed</span>;
  const title = plainTitle(n.type === 'decision' ? n.question || n.title : n.title);
  return (
    <button type="button" class="k-link" onClick={() => onShow(id)} title={`Show step ${numbers.get(id) ?? ''}: ${title}`}>
      <span class="k-link-num">{numbers.get(id) ?? '–'}</span>
      <span class="k-link-title">{title}</span>
    </button>
  );
}
