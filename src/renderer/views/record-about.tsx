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
      ? `After ${IDLE_MINUTES} minutes without sound or picture changes, you have one minute to keep recording.`
      : `After ${IDLE_MINUTES} quiet minutes with a still picture, Lrny reminds you and keeps recording.`} />;
}

export function CaptureReturn() {
  const { parent } = useApp();
  return parent?.view === 'project' ? <ReturnLink /> : null;
}

export function ProjectField({ id, project, setProject }: { id: string; project: string | null; setProject: (slug: string | null) => void }) {
  return (
    <Field label="Project" htmlFor={id} hint="Processing adds proposed facts and decisions here. You choose what agents can use.">
      <ProjectPicker id={id} value={project} onChange={setProject} />
    </Field>
  );
}

/** Native disclosure keeps the form in place while the setup view is collapsed. */
export function RecordDisclosure({ label, summary, children }: { label: string; summary?: string; children: ComponentChildren }) {
  return (
    <details class="record-disclosure">
      <summary>
        <span><strong>{label}</strong>{summary ? <small>{summary}</small> : null}</span>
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
  project,
  setProject,
}: {
  title: string;
  setTitle: (v: string) => void;
  notes: string;
  setNotes: (v: string) => void;
  titlePlaceholder: string;
  project: string | null;
  setProject: (slug: string | null) => void;
}) {
  const { library } = useApp();
  const projectName = library?.projects.find(p => p.slug === project)?.title ?? project;
  return (
    <RecordDisclosure label="Add details" summary={[projectName, title.trim()].filter(Boolean).join(' · ') || (notes.trim() ? 'Context added' : 'Title, context and project')}>
      <div class="form">
        <Field label="Title" htmlFor="rec-title">
          <TextInput id="rec-title" value={title} onInput={setTitle} placeholder={titlePlaceholder} />
        </Field>
        <Field label="What is this about?" htmlFor="rec-notes" hint="Mention the decision to watch for, when to stop or a project term to remember.">
          <TextArea id="rec-notes" value={notes} onInput={setNotes} placeholder="e.g. How I handle a failed BuildBoard run from the #builds alert" />
        </Field>
        <ProjectField id="rec-project" project={project} setProject={setProject} />
      </div>
    </RecordDisclosure>
  );
}
