// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useMemo, useState } from 'preact/hooks';
import type { WorkflowDetail } from '../../shared/api.ts';
import { checkSkillPaths, gradeSkillReply, skillChallenge, type SkillChecks, type SkillPath } from '../../core/skill-checks.ts';
import { stepAccess } from '../../core/service-access.ts';
import { Dialog } from '../components/dialog.tsx';
import { IconArrowRight, IconBranch, IconCopy } from '../components/icons.tsx';
import { Button, Field, Select, StateBadge, StatusBadge, Tabs, TextArea } from '../components/ui.tsx';
import { plainTitle, plural } from '../format.ts';
import { useApp } from '../state.tsx';

type Props = {
  detail: WorkflowDetail;
  onClose: () => void;
  onTrace: (edges: string[]) => void;
  onInspect: (id: string) => void;
  onReview: () => void;
  onAutomation: () => void;
};

function title(path: SkillPath) {
  return path.choices.join(' → ') || 'Main path';
}

export function SkillTest({ detail, onClose, onTrace, onInspect, onAutomation, onReview }: Props) {
  const wf = detail.workflow;
  const checks = useMemo(() => checkSkillPaths(wf), [wf]);
  const [tab, setTab] = useState<'paths' | 'compare'>('paths');
  const [selected, setSelected] = useState(0);
  const byId = new Map(wf.nodes.map(n => [n.id, n]));
  const paths = checks.paths;
  const cited = wf.nodes.filter(n => n.type !== 'end' && n.type !== 'start');
  const covered = new Set(paths.flatMap(p => p.steps));
  const missing = new Set(paths.flatMap(p => p.uncited));
  const unclear = new Set(paths.flatMap(p => p.clarify));
  const gaps = new Map<string, string[]>();
  for (const id of unclear) {
    const needs = stepAccess(byId.get(id)!).unknowns.join(', ');
    if (!gaps.has(needs)) gaps.set(needs, []);
    gaps.get(needs)!.push(id);
  }
  const inspect = (id: string) => <button type="button" class="link" key={id} onClick={() => onInspect(id)}>{plainTitle(byId.get(id)?.title || id)} <IconArrowRight size={12}/></button>;
  const draft = wf.status === 'draft';
  const open = detail.questions.filter(q => q.status === 'open').length;
  return <Dialog title="Test skill" wide onClose={onClose} actions={<>
    <Button variant="ghost" onClick={onClose}>Close</Button>
    <Button onClick={onAutomation}>{open ? plural(open,'open question') : 'Automation'}</Button>
    {draft && <Button variant="primary" onClick={onReview}>Review workflow</Button>}
  </>}>
    <div class="skill-test">
      <div class="skill-identity"><StatusBadge status={wf.status}/><strong>{wf.title}</strong><span>v{wf.version}</span></div>
      <Tabs label="Skill tests" value={tab} onChange={setTab} tabs={[
        {value:'paths',label:'Path checks'}, {value:'compare',label:'Compare replies'},
      ]}/>
      <div class="test-body" role="tabpanel" tabIndex={0} hidden={tab !== 'paths'}>
          <p>This checks the saved map locally. No agent ran and no services were contacted.</p>
          {checks.incomplete && <p class="test-warning">{checks.incomplete}</p>}
          {checks.issues.length > 0 && <ul>{checks.issues.slice(0,4).map((issue,i) => <li key={i}>{issue}</li>)}</ul>}
          {paths.length > 0 && <>
            <div class="test-totals">
              <span><strong>{paths.length}{checks.incomplete && '+'}</strong>Paths found</span>
              <span title="At least one citation on a step. Check its meaning against the recording."><strong>{covered.size - missing.size} / {cited.length}</strong>Cited steps & decisions</span>
              <span class={unclear.size ? 'test-warning' : ''}><strong>{unclear.size}</strong>Steps with access gaps</span>
            </div>
            <ol class="test-routes">
              {paths.map((path,i) => <li key={i}>
                <button type="button" class="test-route" onClick={() => onTrace(path.edges)} title="Open this path on the map">
                  <span class="test-index">{i+1}</span>
                  <span>
                    <strong>{title(path)}</strong>
                    <span class="test-terminal"><IconBranch size={13} /> {plainTitle(path.end || 'End of path')}</span>
                  </span>
                  <span class="test-effects">
                    <span>{path.operations.length ? path.operations.map((op,j) => <span key={op}>{j > 0 && ' · '}<span class={op === 'Read' ? 'test-read' : 'test-effect'}>{op}</span></span>) : 'No steps'}</span>
                    <small>{path.uncertainEffect ? 'Check operation' : path.confirm.length ? plural(path.confirm.length,'action') + ' to confirm' : 'No changes to confirm'}</small>
                  </span>
                  <IconArrowRight size={15}/>
                </button>
              </li>)}
            </ol>
            <p class="hint">Open a path to see its steps and required access on the map. A citation can still be incorrect.</p>
            {missing.size > 0 && <details class="test-findings"><summary>{plural(missing.size,'step')} without a citation</summary>{[...missing].map(inspect)}</details>}
            {unclear.size > 0 && <details class="test-findings"><summary>Which access details need checking?</summary>
              {[...gaps].map(([needs, ids]) => <div key={needs}>
                <h4>Check {needs} · {plural(ids.length, 'step')}</h4>
                {ids.map(inspect)}
              </div>)}</details>}
          </>}
      </div>
      <div class="test-body" role="tabpanel" tabIndex={0} hidden={tab !== 'compare'}>
        {draft ? <p>Review and approve this workflow first. Then you can try a new case in two chats, with and without the skill. Drafts stay here.</p> :
          checks.incomplete ? <p class="test-warning">{checks.incomplete}</p> :
            <CompareReplies detail={detail} checks={checks} selected={selected} setSelected={setSelected}/>}
      </div>
    </div>
  </Dialog>;
}

function CompareReplies({detail, checks, selected, setSelected}: {
  detail: WorkflowDetail; checks: SkillChecks; selected:number; setSelected:(i:number) => void;
}) {
  const {api, attempt} = useApp();
  // Keep a separate example per path for this version only. Switching paths never regrades an old reply.
  const blank = {input:'', baseline:'', skill:''};
  const [cases, setCases] = useState<Record<number, typeof blank>>({});
  const [copied, setCopied] = useState('');
  const answers = cases[selected] ?? blank;
  const update = (data: Partial<typeof blank>) => {
    setCopied('');
    setCases(prev => ({ ...prev, [selected]: {...(prev[selected] ?? blank), ...data} }));
  };
  const challenge = skillChallenge(detail.workflow, checks, answers.input);
  const copy = async (text: string) => {
    if (await attempt(() => api.copyText(text).then(() => true), 'Select and copy the test prompt manually.')) {
      setCopied(text);
    }
  };
  return <div class="test-compare">
    <div><p>Use the same model in two fresh chats with tools off. Give only the second chat the approved skill instructions.</p>
      <details><summary>View approved SKILL.md</summary><p class="hint">Check for private content before sharing. Use an authorized chat. The prompts below only include the case and choices.</p>
        <pre>{detail.skillMarkdown}</pre></details>
    </div>
    <Field label="Expected path" htmlFor="case-path">
      <Select id="case-path" value={String(selected)} onChange={v => { setSelected(Number(v)); setCopied(''); }}
        options={checks.paths.map((p,i) => ({value:String(i), label:(i+1) + '. ' + title(p) + ' → ' + p.end + (cases[i]?.input.trim() ? ' · Case entered' : '')}))}/>
    </Field>
    <Field label="New case" htmlFor="case-input" hint="Use made-up details. Leave the expected answer out.">
      <TextArea rows={2} id="case-input" value={answers.input} onInput={v => update({...blank, input:v})} placeholder="What happened this time? Include what you know and what is missing."/>
    </Field>
    {'error' in challenge ? <p class="hint">{challenge.error}</p> : <>
      <p class="hint">Preview the prompts before copying. Path and action numbers each start at 1.</p>
      <div class="test-pair">{(['baseline','skill'] as const).map((kind,i) => {
        const label = i === 0 ? 'Without skill' : 'With skill';
        const answer = answers[kind];
        const verdict = answer.trim() ? gradeSkillReply(checks, selected, challenge.actions, answer) : null;
        return <section key={kind}>
          <div class="test-copy"><strong>{i+1}. {label}</strong>
            <Button size="sm" icon={<IconCopy size={14}/>} label={'Copy prompt · ' + label} onClick={() => void copy(challenge[kind])}><span role="status">{copied === challenge[kind] ? 'Copied' : 'Copy prompt'}</span></Button></div>
          <details><summary>Preview prompt</summary><pre>{challenge[kind]}</pre></details>
          <label class="test-label" for={'reply-' + kind}>{label} reply</label>
          <TextArea rows={2} id={'reply-' + kind} value={answer} onInput={v => update({[kind]:v})} placeholder="Paste the JSON reply here"/>
          <div role="status">{verdict && <div class="test-verdict">
            <StateBadge tone={verdict.status === 'match' ? 'success' : verdict.status === 'mismatch' ? 'danger' : 'warning'}>
              {{match:'Match',mismatch:'Mismatch',invalid:'Check reply',abstain:'Unresolved'}[verdict.status]}
            </StateBadge>{verdict.message}</div>}</div>
        </section>;
      })}</div>
      <p class="hint">Checks the chosen path and confirmation list only. Verify skill discovery, permissions and reasoning separately. Closing this dialog clears all cases and replies.</p>
    </>}
  </div>;
}
