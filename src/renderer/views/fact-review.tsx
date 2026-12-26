// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useRef, useState } from 'preact/hooks';
import { awaitsFactReview, factsForReview } from '../../core/guided-review.ts';
import { FACT_KIND_LABEL } from '../../core/knowledge.ts';
import type { Fact } from '../../core/schemas.ts';
import type { FactScope } from '../../shared/routes.ts';
import type { FactReview, ProjectDetail } from '../../shared/api.ts';
import { FactEvidence } from './fact-evidence.tsx';
import { CardFlow } from '../components/card-flow.tsx';
import { IconCheck, IconChevronLeft, IconFolder } from '../components/icons.tsx';
import { Button, Field, Kbd, TextArea, TextInput } from '../components/ui.tsx';
import { plural } from '../format.ts';
import { useApp } from '../state.tsx';
import { ContradictionNotice, StatusBadgeFor } from './project-knowledge.tsx';

export function FactReviewFlow({ detail, onReview, onClose, onFolders, scope = 'all' }: {
  detail: ProjectDetail;
  onReview: (id: string, action: FactReview) => Promise<ProjectDetail | undefined>;
  onClose: () => void;
  onFolders: () => void;
  scope?: 'all' | FactScope;
}) {
  const [queue] = useState(() => factsForReview(detail.project.facts, scope).map(f => f.id));
  const [current, setCurrent] = useState(queue[0]);
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ text: string; owner: string; due: string; updatedAt: string } | null>(null);
  const [error, setError] = useState(false);
  const lock = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  const { api } = useApp();
  const facts = new Map(detail.project.facts.map(f => [f.id, f]));
  // Settling one contradiction can clear later cards. Keep visited cards available for Back.
  const scopedPending = new Set(factsForReview(detail.project.facts, scope).map(f => f.id));
  const keys = queue.filter(id => id === current || outcomes[id] || scopedPending.has(id));
  const f = current ? facts.get(current) : undefined;
  const index = current ? keys.indexOf(current) : keys.length;
  const conflict = f?.flags.find(flag => flag.kind === 'contradicts');
  const other = conflict ? facts.get(conflict.factId ?? '') : undefined;
  const pending = f && awaitsFactReview(f);
  const move = (id: string | undefined) => {
    setCurrent(id);
    setEdit(null);
    setError(false);
  };
  const next = (id: string, result: string, updated = detail) => {
    setOutcomes(previous => ({ ...previous, [id]: result }));
    const remaining = new Set(factsForReview(updated.project.facts, scope).map(fact => fact.id));
    move(queue.slice(queue.indexOf(id) + 1).find(key => remaining.has(key) || outcomes[key]));
  };
  const skip = () => {
    if (!lock.current && current) next(current, outcomes[current] ?? (pending ? 'skipped' : 'resolved'));
  };
  const back = () => { if (!lock.current && index > 0) move(keys[index - 1]); };
  const run = async (key: string, action: FactReview) => {
    if (!f || lock.current) return;
    lock.current = true;
    setBusy(key);
    setError(false);
    try {
      const updated = await onReview(f.id, { ...action, expectedUpdatedAt: edit?.updatedAt ?? f.updatedAt });
      if (!updated) { setError(true); return; }
      setEdit(null);
      const live = updated.project.facts.find(fact => fact.id === f.id);
      if (action.type === 'approve') next(f.id, 'approved', updated);
      else if (action.type === 'resolve' && (!live || !awaitsFactReview(live))) next(f.id, 'resolved', updated);
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };
  const approve = () => { if (f?.status === 'draft' && !conflict && !edit) void run('approve', { type: 'approve' }); };
  const startEdit = () => {
    if (!f || !pending || lock.current) return;
    setEdit({ text: f.text, owner: f.owner ?? '', due: f.due ?? '', updatedAt: f.updatedAt });
    requestAnimationFrame(() => editor.current?.querySelector('textarea')?.focus());
  };
  const save = () => { if (edit?.text.trim()) void run('edit', { type: 'edit', text: edit.text, owner: edit.owner, due: edit.due, asDraft: true }); };
  const resolve = (keep: 'this' | 'other' | 'both') => {
    if (other && !edit) void run('resolve-' + keep, { type: 'resolve', other: other.id, keep, expectedOtherUpdatedAt: other.updatedAt });
  };
  const approved = Object.keys(outcomes).filter(id => outcomes[id] === 'approved' && facts.get(id)?.status === 'approved').length;
  const waiting = factsForReview(detail.project.facts, scope).length;
  const remainingElsewhere = factsForReview(detail.project.facts).length - waiting;
  const finished = !current;
  const hint = edit ? <><Kbd>{api.platform === 'darwin' ? '⌘' : 'Ctrl'}</Kbd> <Kbd>S</Kbd> save edit</> : <>
    {pending && !conflict ? <><Kbd>A</Kbd> approve · </> : null}
    {other ? <><Kbd>T</Kbd> keep this · <Kbd>O</Kbd> keep other · <Kbd>B</Kbd> keep both · </> : null}
    {pending ? <><Kbd>E</Kbd> edit · </> : null}<Kbd>S</Kbd> {pending ? 'skip' : 'next'} · <Kbd>←</Kbd> back
  </>;
  return (
    <CardFlow label={scope === 'flagged' ? 'Review flagged facts' : scope === 'drafts' ? 'Review draft facts' : 'Review facts'} keys={keys} index={index} outcomes={outcomes} onClose={onClose} wide={!finished} hint={hint}
      shortcuts={busy || finished ? {} : edit ? { 'mod+s': save } : { a: approve, e: startEdit, s: skip, arrowright: skip, arrowleft: back,
        t: other ? () => resolve('this') : undefined, o: other ? () => resolve('other') : undefined, b: other ? () => resolve('both') : undefined }}>
      {finished ? (
        <div class="review-finish">
          <h2 class="flow-question">{approved ? plural(approved, 'fact') + ' approved' : 'Review complete'}</h2>
          <p class="flow-why">{!approved ? 'No new facts approved. ' : ''}{waiting ? plural(waiting, 'fact') + ' still ' + (waiting === 1 ? 'needs' : 'need') + ' review.' : remainingElsewhere ? plural(remainingElsewhere, 'other fact') + ' still ' + (remainingElsewhere === 1 ? 'needs' : 'need') + ' review in this project.' : 'Every fact in this project has been reviewed.'}</p>
          <div class="flow-actions is-end">
            <Button onClick={onClose}>Done</Button>
            <Button variant="primary" icon={<IconFolder size={15} />} onClick={onFolders}>{detail.agentFolders.length ? 'View synced folders' : 'Link a project folder'}</Button>
          </div>
        </div>
      ) : f ? (
        <div class="flow-card fact-review-card" key={f.id}>
          <div class="review-columns">
            <div class="review-content" ref={editor}>
              <div class="flow-meta"><span>{FACT_KIND_LABEL[f.kind]}</span><StatusBadgeFor status={f.status} /></div>
              {f.question && <p class="flow-why">{f.question}</p>}
              {edit ? <div class="form">
                <Field label={f.kind === 'qa' ? 'Answer' : 'Wording'} htmlFor="review-wording"><TextArea id="review-wording" value={edit.text} onInput={text => setEdit({ ...edit, text })} /></Field>
                {f.kind === 'action' && <div class="kb-edit-row">
                  <Field label="Owner" htmlFor="review-owner"><TextInput id="review-owner" value={edit.owner} onInput={owner => setEdit({ ...edit, owner })} /></Field>
                  <Field label="Due" htmlFor="review-due"><TextInput id="review-due" value={edit.due} onInput={due => setEdit({ ...edit, due })} /></Field>
                </div>}
                {f.status === 'approved' && <p class="muted small">Saving returns this fact to draft until you approve the edit.</p>}
              </div> : <>
                <h2 class="flow-question">{f.text}</h2>
                {(f.owner || f.due) && <p class="flow-why">{[f.owner && 'Owner · ' + f.owner, f.due && 'Due · ' + f.due].filter(Boolean).join('   ·   ')}</p>}
                <PreviousWording fact={f} />
                {conflict ? <ContradictionNotice guided flag={conflict} f={f} project={detail.project} busy={busy} onResolve={resolve} /> : null}
              </>}
            </div>
            <FactEvidence guide={detail.guide} key={f.id + ':' + f.version} sources={f.sources} project={detail.project.slug} recordings={detail.recordings} />
          </div>
          {error && <p role="alert" class="review-error">The review could not be saved. Close the review and reopen it to check the latest wording.</p>}
          <div class="flow-actions">
            <div class="flow-secondary">
              {index > 0 && <Button size="sm" variant="ghost" icon={<IconChevronLeft size={14} />} onClick={back} disabled={!!busy}>Back</Button>}
              {pending && !edit && <Button size="sm" variant="ghost" onClick={skip} disabled={!!busy}>Skip</Button>}
            </div>
            <div class="flow-primary">
              {edit ? <>
                <Button disabled={!!busy} onClick={() => setEdit(null)}>Cancel edit</Button>
                <Button variant="primary" onClick={save} busy={busy === 'edit'} disabled={!edit.text.trim()}>Save edit</Button>
              </> : pending ? <>
                <Button onClick={startEdit} disabled={!!busy}>Edit</Button>
                {!conflict && <Button class="flow-commit" variant="primary" icon={<IconCheck size={15} />} busy={busy === 'approve'} onClick={approve}>Approve fact</Button>}
              </> : <Button variant="primary" onClick={skip}>Next</Button>}
            </div>
          </div>
        </div>
      ) : <div class="review-finish"><p>This fact has been removed.</p><Button onClick={skip}>Next</Button></div>}
    </CardFlow>
  );
}

function PreviousWording({ fact }: { fact: Fact }) {
  if (fact.status !== 'draft' || fact.version < 2) return null;
  const previous = fact.history.filter(v => v.version < fact.version).toReversed();
  const approved = previous.find(v => v.approvedAt);
  const from = approved ?? previous[0];
  if (!from) return null;
  return <div class="review-before"><h3>{approved ? 'Last approved wording' : 'Earlier wording'}</h3><p>{from.text}</p>
    {(from.owner !== fact.owner || from.due !== fact.due) && <p class="muted small">{[from.owner ? 'Owner · ' + from.owner : 'No owner', from.due ? 'Due · ' + from.due : 'No due date'].join('   ·   ')}</p>}
  </div>;
}
