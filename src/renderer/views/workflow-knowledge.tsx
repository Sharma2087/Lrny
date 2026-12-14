// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Knowledge tab (Q&A with asker → answerer, tips, warnings, facts, each linked to its steps) and Files tab
// (the pack's files, SKILL.md preview, reveal in Finder / Explorer).
import type { Knowledge, Workflow } from '../../core/schemas.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { IconAlert, IconArrowRight, IconBulb, IconChat, IconCopy, IconFile, IconFolder, IconInfo } from '../components/icons.tsx';
import { Button, EmptyState, Markup } from '../components/ui.tsx';
import { bytes, duration, plainTitle, plural } from '../format.ts';
import { useApp } from '../state.tsx';

export function KnowledgeTab({ wf, numbers, onShowStep }: { wf: Workflow; numbers: Map<string, string>; onShowStep: (id: string) => void }) {
  const qa = wf.knowledge.filter((k) => k.kind === 'qa');
  const tips = wf.knowledge.filter((k) => k.kind === 'tip');
  const warnings = wf.knowledge.filter((k) => k.kind === 'warning');
  const facts = wf.knowledge.filter((k) => k.kind === 'fact');
  if (!wf.knowledge.length) {
    return (
      <EmptyState art={<IconChat size={28} />} title="No questions or tips yet">
        Questions from this task appear here with available answers, speaker labels and links to the steps they explain.
      </EmptyState>
    );
  }
  const linked = (k: Knowledge) =>
    k.nodeIds.length ? (
      <div class="k-links">
        <span class="muted small">About</span>
        {k.nodeIds.map((id) => {
          const n = wf.nodes.find((x) => x.id === id);
          if (!n) return null;
          return (
            <button key={id} type="button" class="k-link" onClick={() => onShowStep(id)} title={plainTitle(n.title)}>
              <span class="k-link-num">{numbers.get(id) ?? '–'}</span>
              <span class="k-link-title">{plainTitle(n.type === 'decision' ? n.question || n.title : n.title)}</span>
            </button>
          );
        })}
      </div>
    ) : null;

  return (
    <div class="knowledge">
      {qa.length ? (
        <section>
          <h3 class="subhead">
            <IconChat size={14} /> Questions and answers
          </h3>
          {qa.map((k) => (
            <article key={k.id} class="k-card">
              <div class="k-meta">
                <span class="k-who">{k.asker ?? 'Someone'}</span>
                <IconArrowRight size={12} class="muted" />
                <span class="k-who">{k.answer ? k.answerer ?? 'Unknown speaker' : 'Open question'}</span>
                {k.t !== null ? <span class="k-time">{duration(k.t)}</span> : null}
              </div>
              <p class="k-question">{k.question ?? k.text}</p>
              {k.answer ? <p class="k-answer">{k.answer}</p> : <p class="k-answer muted">No verified answer. Check the transcript or ask the owner.</p>}
              {k.text && k.text !== k.question && k.text !== k.answer ? <p class="k-note">{k.text}</p> : null}
              {linked(k)}
            </article>
          ))}
        </section>
      ) : null}
      {[
        { list: warnings, title: 'Warnings', icon: <IconAlert size={14} />, cls: 'is-warning' },
        { list: tips, title: 'Tips', icon: <IconBulb size={14} />, cls: 'is-tip' },
        { list: facts, title: 'Facts', icon: <IconInfo size={14} />, cls: 'is-fact' },
      ]
        .filter((g) => g.list.length)
        .map((g) => (
          <section key={g.title}>
            <h3 class="subhead">
              {g.icon} {g.title}
            </h3>
            {g.list.map((k) => (
              <article key={k.id} class={`k-card ${g.cls}`}>
                <p class="k-text">
                  <Markup text={k.text} />
                </p>
                {k.quote ? (
                  <p class="k-quote">
                    <q>{k.quote}</q>
                    {k.t !== null ? <span class="k-time">{duration(k.t)}</span> : null}
                  </p>
                ) : null}
                {linked(k)}
              </article>
            ))}
          </section>
        ))}
    </div>
  );
}

export function FilesTab({ detail, saved, onReview }: { detail: WorkflowDetail; saved: boolean; onReview: () => void }) {
  const { api, attempt, labels, notify } = useApp();
  const copySkill = async () => {
    const current = await attempt(() => api.getWorkflow(detail.workflow.slug), 'Reopen the workflow to check the latest version.');
    if (!current) return;
    if (current.workflow.status !== 'approved' || current.workflow.version !== detail.workflow.version || current.skillMarkdown !== detail.skillMarkdown) {
      notify({ kind: 'error', message: 'This workflow changed. Reopen it and check the latest instructions before copying.' });
      return;
    }
    await copy(current.skillMarkdown, 'SKILL.md');
  };
  const frames = detail.files.filter((f) => f.path.startsWith('frames/'));
  const others = detail.files.filter((f) => !f.path.startsWith('frames/'));
  const total = detail.files.reduce((a, f) => a + f.size, 0);
  const copy = async (text: string, what: string) => {
    const ok = await attempt(() => api.copyText(text).then(() => true), 'Select the text and copy it with the keyboard instead.');
    if (ok) notify({ kind: 'success', message: `Copied ${what}.` });
  };
  return (
    <div class="files-tab">
      <div class="path-row">
        <IconFolder size={15} />
        <code class="path">{detail.dir}</code>
        <Button size="sm" variant="ghost" icon={<IconCopy size={14} />} label="Copy path" title="Copy path" onClick={() => void copy(detail.dir, 'the folder path')} />
        <Button size="sm" onClick={() => void attempt(() => api.revealPath(detail.dir), `Open ${labels.fileManager} and go to ${detail.dir}.`)}>
          {labels.reveal}
        </Button>
      </div>
      <p class="muted small">
        Local library · {plural(detail.files.length, 'file')} · {bytes(total)}. This folder can contain sensitive recording material. Use the skill preview below to check the default export.
      </p>
      <ul class="file-list">
        {others.map((f) => (
          <li key={f.path}>
            <IconFile size={14} class="muted" />
            <span class="file-path">{f.path}</span>
            <span class="file-size">{bytes(f.size)}</span>
          </li>
        ))}
        {frames.length ? (
          <li>
            <details class="file-group">
              <summary>
                <IconFolder size={14} class="muted" />
                <span class="file-path">frames/</span>
                <span class="file-note">{plural(frames.length, 'screenshot')} cited by the steps</span>
                <span class="file-size">{bytes(frames.reduce((a, f) => a + f.size, 0))}</span>
              </summary>
              <ul>
                {frames.map((f) => (
                  <li key={f.path}>
                    <span class="file-path">{f.path.slice('frames/'.length)}</span>
                    <span class="file-size">{bytes(f.size)}</span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ) : null}
      </ul>
      <div class="skill-head">
        <h3 class="subhead">SKILL.md · {detail.workflow.status === 'draft' ? 'Draft preview' : 'Default export'}</h3>
        {detail.workflow.status === 'draft' ? <Button size="sm" disabled={!saved} onClick={onReview}>Review workflow</Button>
          : <Button size="sm" disabled={!saved} variant="ghost" icon={<IconCopy size={14} />} onClick={() => void copySkill()}>Copy instructions</Button>}
      </div>
      <pre class="code skill-md">{detail.skillMarkdown}</pre>
    </div>
  );
}
