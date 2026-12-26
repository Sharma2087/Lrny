// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small project pieces shared by the Library, Record, Import, Recording and Workflow views: the New project dialog,
// a project chip, and a picker (None / the projects / New project…).
import { useState } from 'preact/hooks';
import type { ProjectSummary } from '../../shared/api.ts';
import { Dialog } from '../components/dialog.tsx';
import { IconFolder } from '../components/icons.tsx';
import { Button, Field, Select, TextArea, TextInput, cx } from '../components/ui.tsx';
import { routeHash } from '../../shared/routes.ts';
import { useApp } from '../state.tsx';

export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (p: ProjectSummary) => void }) {
  const { api, attempt } = useApp();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    const p = await attempt(() => api.createProject(title.trim(), description.trim()), 'Try another name, then press Create project again.');
    setBusy(false);
    if (p) onCreated(p);
  };
  return (
    <Dialog
      title="New project"
      onClose={() => { if (!busy) onClose(); }}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!title.trim()} onClick={() => void create()}>
            Create project
          </Button>
        </>
      }
    >
      <p>Group recordings and workflows here. Only approved knowledge reaches your agents.</p>
      <div class="form">
        <Field label="Name" htmlFor="pj-new-title">
          <TextInput id="pj-new-title" value={title} onInput={setTitle} placeholder="e.g. Build reliability" autoFocus onEnter={() => void create()} />
        </Field>
        <Field label="Description (optional)" htmlFor="pj-new-desc">
          <TextArea id="pj-new-desc" value={description} onInput={setDescription} placeholder="What does this project cover?" rows={2} />
        </Field>
      </div>
    </Dialog>
  );
}

/** A project's name as a chip. With `link` it opens the project; without, it is plain text (e.g. inside a row button). */
export function ProjectChip({ slug, title, link }: { slug: string; title: string; link?: boolean }) {
  const { navigate } = useApp();
  if (!link)
    return (
      <span class="pj-chip" title={`In the project “${title}”`}>
        <IconFolder size={11} />
        <span class="pj-chip-name">{title}</span>
      </span>
    );
  return (
    <a
      class="pj-chip is-link"
      href={routeHash({ view: 'project', slug, tab: 'knowledge' })}
      title={`Open the project “${title}”`}
      onClick={(e) => {
        e.preventDefault();
        navigate({ view: 'project', slug, tab: 'knowledge' });
      }}
    >
      <IconFolder size={11} />
      <span class="pj-chip-name">{title}</span>
    </a>
  );
}

const NONE = '';
const NEW = '+new';

/** An editor keeps its own draft while its dialog temporarily shows the project form. */
export function useProjectCreation(onChange: (slug: string) => void) {
  const [creating, setCreating] = useState(false);
  const start = () => setCreating(true);
  const close = () => setCreating(false);
  const dialog = creating && <NewProjectDialog onClose={close} onCreated={p => { close(); onChange(p.slug); }} />;
  return { start, dialog };
}

/** None / the library's projects / New project… (opens the dialog and picks the new project). */
export function ProjectPicker({ id, value, onChange, disabled, onNew }: { id?: string; onNew?: () => void; value: string | null; onChange: (slug: string | null) => void; disabled?: boolean }) {
  const { library } = useApp();
  const local = useProjectCreation(onChange);
  const projects = library?.projects ?? [];
  // A project that was just created may not be in the snapshot yet; keep it selectable.
  const known = value === null || projects.some((p) => p.slug === value);
  const options = [
    { value: NONE, label: 'None' },
    ...projects.map((p) => ({ value: p.slug, label: p.title })),
    ...(known || value === null ? [] : [{ value, label: value }]),
    { value: NEW, label: 'New project…' },
  ];
  return (
    <div class={cx('pj-picker', disabled && 'is-disabled')}>
      <Select
        id={id}
        label={id ? undefined : 'Project'}
        value={value ?? NONE}
        options={options}
        disabled={disabled}
        onChange={(v) => {
          if (v === NEW) (onNew ?? local.start)();
          else onChange(v === NONE ? null : v);
        }}
      />
      {local.dialog}
    </div>
  );
}
