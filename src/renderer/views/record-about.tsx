// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The title, context and project a recording carries, shared by both Record setups and Import.
import type { ComponentChildren } from 'preact';
import { ReturnLink } from '../components/return-link.tsx';
import { IconChevronDown } from '../components/icons.tsx';
import { useSetupField, type FormKind } from '../setup-draft.ts';
import { IDLE_MINUTES } from '../../shared/capture-idle.ts';
import { Field, TextArea, TextInput, Toggle } from '../components/ui.tsx';
import { useApp } from '../state.tsx';
import { ProjectPicker } from './project-pick.tsx';

/** Record and Import reopen on the project chosen last. */
let lastProject: string | null = null;

/** The project to file the next recording under, remembered across Record and Import (and dropped once deleted). */
export function useRememberedProject(form: FormKind): [string | null, (slug: string | null) => void] {
  const { library, route } = useApp();
  const target = route.view === 'record' || route.view === 'import' ? route.project : undefined;
  // The project applies to the whole capture, including switches between link and screen.
  const [project, setProjectState] = useSetupField(form === 'link' ? 'screen' : form, 'project', target ?? lastProject);
  const setProject = (slug: string | null) => {
    if (!target) lastProject = slug;
    setProjectState(slug);
  };
  const gone = project !== null && !library?.projects.some((p) => p.slug === project);
  return [gone ? null : project, setProject];
}

export function IdleChoice({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return <Toggle label="Auto-stop when idle" checked={checked} onChange={onChange}
    description={checked
      ? `After ${IDLE_MINUTES} minutes of silence and a still image, you get one minute to cancel auto-stop.`
      : `After ${IDLE_MINUTES} minutes of silence and a still image, Lrny reminds you and keeps recording.`} />;
}

export function CaptureReturn() {
  const { parent } = useApp();
  return parent?.view === 'project' ? <ReturnLink /> : null;
}

/** Native disclosure keeps the form in place while the setup view is collapsed. */
export function RecordDisclosure({ label, summary, children }: { label: string; summary?: string; children: ComponentChildren }) {
  return (
    <details class="record-disclosure">
      <summary>
        <strong>{label}</strong>
        {summary ? <span>{summary}</span> : null}
        <IconChevronDown size={16} />
      </summary>
      <div class="record-disclosure-body">{children}</div>
    </details>
  );
}

export function AboutCard({
  title,
  setTitle,
  notes,
  setNotes,
  titlePlaceholder,
  prefix = 'rec',
  project,
  setProject,
}: {
  title: string;
  setTitle: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
  titlePlaceholder: string;
  prefix?: 'rec' | 'imp';
  project: string | null;
  setProject: (slug: string | null) => void;
}) {
  const { library } = useApp();
  const projectName = library?.projects.find(p => p.slug === project)?.title ?? project;
  return (
    <RecordDisclosure label="Add details" summary={[projectName, title.trim()].filter(Boolean).join(' · ') || (notes.trim() ? 'Context added' : 'Title, project and context')}>
      <div class="form">
        <Field label="Title" htmlFor={prefix + '-title'}>
          <TextInput id={prefix + '-title'} value={title} onInput={setTitle} placeholder={titlePlaceholder} />
        </Field>
        <Field label="Project" htmlFor={prefix + '-project'} hint={project ? 'Only facts and decisions you approve go to agents.' : undefined}>
          <ProjectPicker id={prefix + '-project'} value={project} onChange={setProject} />
        </Field>
        <Field label="What should Lrny look for?" htmlFor={prefix + '-notes'}>
          <TextArea id={prefix + '-notes'} rows={2} value={notes} onInput={setNotes} placeholder="For example, how Priya gives new teammates access" />
        </Field>
      </div>
    </RecordDisclosure>
  );
}
