// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useState } from 'preact/hooks';
import { reviewableSteps } from '../../core/workflow-review.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { Dialog } from '../components/dialog.tsx';
import { MeetingIntake } from './meetings.tsx';
import { IconUsers, IconChevronRight, IconFilm, IconImport, IconLink, IconRecord, IconShield } from '../components/icons.tsx';
import { Button, StatusBadge, Tabs } from '../components/ui.tsx';
import { plural } from '../format.ts';
import { useApp } from '../state.tsx';

export function CreateSkill({ onClose, project }: { onClose: () => void; project?: { slug: string; title: string } }) {
  const [transcript, setTranscript] = useState(false);
  const { navigate, library } = useApp();
  if (transcript) return <MeetingIntake onClose={onClose} />;
  const target = project?.slug;
  const sources = [
    { icon: IconRecord, name: 'Record a task', hint: 'Show the steps. Say why you choose a branch and when to stop.', route: { view: 'record', mode: 'screen', project: target } },
    { icon: IconImport, name: 'Import a video', hint: 'Use a saved demo, with optional captions for names and timing.', route: { view: 'import', project: target } },
    { icon: IconLink, name: 'Use a recording link', hint: 'Capture a permitted playback in the background while you work.', route: { view: 'record', mode: 'link', project: target } },
    ...(project || !library?.recordings.length ? [] : [{ icon: IconFilm, name: 'Choose from your library', hint: 'Open a recording to process it or review its workflows.', route: { view: 'library', collection: 'recordings' } } as const]),
  ] as const;
  return <Dialog wide title={project ? 'Add a recording' : 'Create a skill'} onClose={onClose} actions={<Button onClick={onClose}>Cancel</Button>}>
    <div class="skill-create">
      <p>{project ? <>New workflows and proposed facts go to <strong>{project.title}</strong> for review. You can change the project before starting.</> :
        <>Turn a demonstration into a workflow, or a spoken decision into a skill. Add a project to keep the rules behind it.</>}</p>
      <div class="welcome-options">
        {sources.map(({ name, hint, icon: Icon, route }) =>
          <button type="button" key={name} onClick={() => { onClose(); navigate(route); }}>
            <Icon size={19}/><span><strong>{name}</strong><small>{hint}</small></span><IconChevronRight size={15}/>
          </button>)}
        {!project && <button type="button" onClick={() => setTranscript(true)}>
          <IconUsers size={19}/><span><strong>Import a transcript</strong><small>Choose a meeting decision in a VTT or SRT file. No video needed.</small></span><IconChevronRight size={15}/>
        </button>}
      </div>
      <p class="skill-note"><IconShield size={16}/><span>Check the evidence before you approve what Claude Code, Codex or Cursor can use.</span></p>
    </div>
  </Dialog>;
}

export function SkillPreview({ detail, onClose, onReview, onFiles }: {
  detail: WorkflowDetail; onClose: () => void; onReview: () => void; onFiles: () => void;
}) {
  const { navigate } = useApp();
  const [tab, setTab] = useState<'overview' | 'file'>('overview');
  const wf = detail.workflow;
  const draft = wf.status === 'draft';
  const steps = reviewableSteps(wf);
  const checked = steps.filter(n => n.confirmed).length;
  const project = detail.project;
  const references = detail.files.filter(f => f.path.startsWith('references/'));
  return <Dialog wide title="Skill preview" onClose={onClose} actions={<>
    <Button variant="ghost" onClick={onClose}>Close</Button>
    <Button onClick={onFiles}>View files</Button>
    {draft ? <Button variant="primary" onClick={onReview}>Review workflow</Button> : project ?
      <Button variant="primary" onClick={() => { onClose(); navigate({ view: 'project', slug: project.slug, tab: 'agents', skill: wf.slug }); }}>Project agents</Button> : null}
  </>}>
    <div class="skill-preview">
      <div class="skill-identity"><StatusBadge status={wf.status}/><strong>{wf.title}</strong></div>
      <Tabs label="Skill preview" value={tab} onChange={setTab} tabs={[{value:'overview',label:'Overview'}, {value:'file',label:'SKILL.md'}]}/>
      <div role="tabpanel" class="skill-preview-body" tabIndex={0} key={tab}>
        {tab === 'file' ? <>
          <p class="hint">Default export. Linked folders can add a project knowledge link and optional recording evidence. Check for names and quotes before sharing.</p>
          <pre class="code">{detail.skillMarkdown}</pre>
        </> : <>
          <h3>What the agent learns</h3>
          <p>{wf.goal || wf.summary}</p>
          {wf.whenToUse.length > 0 && <><h3>When to use it</h3><ul>{wf.whenToUse.map((w,i) => <li key={i}>{w}</li>)}</ul></>}
          {wf.parameters.length > 0 && <><h3>Inputs for each run</h3>
            {wf.parameters.map(p => <p key={p.name}><code>{p.name}</code> {p.description}</p>)}</>}
          <h3>Inside the skill</h3>
          <p>{plural(steps.filter(s => s.type !== 'decision').length, 'step')} · {plural(steps.filter(s => s.type === 'decision').length, 'decision')} · {plural(wf.knowledge.length, 'knowledge item')} · {plural(references.length, 'local reference file')}</p>
          {wf.apps.length > 0 && <p>Apps used · {wf.apps.join(', ')}</p>}
        </>}
      </div>
      <div class="skill-note"><IconShield size={16}/><span>
        {draft ? <><strong>{checked} of {steps.length} reviewed. </strong>Check the steps and decisions against the recording. Only approved versions can reach your agents.</>
          : <>Use <strong>Add skill to</strong> on the workflow to install this skill. {project && 'Manage linked folders in Project agents. '}The agent still needs permission to access each service.</>}
      </span></div>
    </div>
  </Dialog>;
}
