// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The title, context and project a recording carries, shared by both Record setups and Import.
import type { ComponentChildren } from 'preact';
import { IconChevronDown } from '../components/icons.tsx';
import { useSetupField, type FormKind } from '../setup-draft.ts';
import { Field, TextArea, TextInput } from '../components/ui.tsx';
import { useApp } from '../state.tsx';
import { ProjectPicker } from './project-pick.tsx';

/** Record and Import reopen on the project chosen last. */
let lastProject: string | null = null;

/** The project to file the next recording under, remembered across Record and Import (and dropped once deleted). */
export function useRememberedProject(form: FormKind): [string | null, (slug: string | null) => void] {
  const { library } = useApp();
  const [project, setProjectState] = useSetupField(form, 'project', lastProject);
  const setProject = (slug: string | null) => {
    lastProject = slug;
    setProjectState(slug);
  };
  const gone = project !== null && !!library && !library.projects.some((p) => p.slug === project);
  return [gone ? null : project, setProject];
}

export function ProjectField({ id, project, setProject }: { id: string; project: string | null; setProject: (slug: string | null) => void }) {
  return (
    <Field label="Project" htmlFor={id} hint="Optional — its decisions, facts and answered questions join the project’s knowledge for you to review.">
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
        <Field label="What is this about?" htmlFor="rec-notes" hint="Include names or terms to use in the workflow.">
          <TextArea id="rec-notes" value={notes} onInput={setNotes} placeholder="e.g. How I handle a failed BuildBoard run from the #builds alert" />
        </Field>
        <ProjectField id="rec-project" project={project} setProject={setProject} />
      </div>
    </RecordDisclosure>
  );
}
