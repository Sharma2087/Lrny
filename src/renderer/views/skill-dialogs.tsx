// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useState } from 'preact/hooks';
import { reviewableSteps } from '../../core/workflow-review.ts';
import type { WorkflowDetail } from '../../shared/api.ts';
import { Dialog } from '../components/dialog.tsx';
import { IconChevronRight, IconFilm, IconImport, IconLink, IconRecord, IconShield } from '../components/icons.tsx';
import { Button, StatusBadge, Tabs } from '../components/ui.tsx';
import { plural } from '../format.ts';
import { useApp } from '../state.tsx';

export function CreateSkill({ onClose }: { onClose: () => void }) {
  const { navigate, library } = useApp();
  const sources = [
    { icon: IconRecord, name: 'Record a task', hint: 'Show the steps and explain when you choose a different path.', route: { view: 'record', mode: 'screen' } },
    { icon: IconImport, name: 'Import a video', hint: 'Start with a saved demo or walkthrough.', route: { view: 'import' } },
    { icon: IconLink, name: 'Use a recording link', hint: 'Play back a meeting or demo you have permission to use.', route: { view: 'record', mode: 'link' } },
    ...(!library?.recordings.length ? [] : [{ icon: IconFilm, name: 'Choose from your library', hint: 'Open a recording to process it or review its workflows.', route: { view: 'library', collection: 'recordings' } } as const]),
  ] as const;
  return <Dialog wide title="Create a skill" onClose={onClose} actions={<Button onClick={onClose}>Cancel</Button>}>
    <div class="skill-create">
      <p>Choose a source. After processing, Lrny turns each task it finds into a workflow map and a draft skill for your agent.</p>
      <div class="welcome-options">
        {sources.map(({ name, hint, icon: Icon, route }) =>
          <button type="button" key={name} onClick={() => { onClose(); navigate(route); }}>
            <Icon size={19}/><span><strong>{name}</strong><small>{hint}</small></span><IconChevronRight size={15}/>
          </button>)}
      </div>
      <p class="skill-note"><IconShield size={16}/><span>Review the steps and approve the skill before sharing it with Claude Code, Codex or a linked Cursor project.</span></p>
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
      <Button variant="primary" onClick={() => { onClose(); navigate({ view: 'project', slug: project.slug, tab: 'agents' }); }}>Project agents</Button> : null}
  </>}>
    <div class="skill-preview">
      <div class="skill-identity"><StatusBadge status={wf.status}/><strong>{wf.title}</strong></div>
      <Tabs label="Skill preview" value={tab} onChange={setTab} tabs={[{value:'overview',label:'Overview'}, {value:'file',label:'SKILL.md'}]}/>
      <div role="tabpanel" class="skill-preview-body" tabIndex={0} key={tab}>
        {tab === 'file' ? <pre class="code">{detail.skillMarkdown}</pre> : <>
          <h3>What the agent learns</h3>
          <p>{wf.goal || wf.summary}</p>
          {wf.whenToUse.length > 0 && <><h3>When to use it</h3><ul>{wf.whenToUse.map((w,i) => <li key={i}>{w}</li>)}</ul></>}
          {wf.parameters.length > 0 && <><h3>Inputs for each run</h3>
            {wf.parameters.map(p => <p key={p.name}><code>{p.name}</code> {p.description}</p>)}</>}
          <h3>Inside the skill</h3>
          <p>{plural(steps.filter(s => s.type !== 'decision').length, 'step')} · {plural(steps.filter(s => s.type === 'decision').length, 'decision')} · {plural(wf.knowledge.length, 'knowledge item')} · {plural(references.length, 'reference file')}</p>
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
