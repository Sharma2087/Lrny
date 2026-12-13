// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'preact/hooks';
import type { ProjectDetail } from '../../shared/api.ts';
import type { HandoffPreview, HandoffTarget, ProjectHandoff } from '../../shared/meeting.ts';
import { Button, Card, Field, Notice, Select } from '../components/ui.tsx';
import { Dialog } from '../components/dialog.tsx';
import { FilePreview } from './meetings.tsx';
import { useApp } from '../state.tsx';

function targetKey(t: HandoffTarget) {
  return JSON.stringify([t.folder, t.agent]);
}

export function ProjectHandoffs({ detail, onFolders }: { detail: ProjectDetail; onFolders: () => void }) {
  const { api, attempt, notify } = useApp();
  const [rows, setRows] = useState<ProjectHandoff[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<ProjectHandoff | null>(null);
  const [reading, setReading] = useState<HandoffPreview | null>(null);
  const [which, setWhich] = useState('');
  const [preview, setPreview] = useState<{ file: HandoffPreview; target: HandoffTarget } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<{ name: string; target: HandoffTarget } | null>(null);
  const slug = detail.project.slug;
  useEffect(() => {
    let current = true;
    void api.listProjectHandoffs(slug).then(result => {
      if (current) {
        setRows(result);
        setError('');
      }
    }, e => { if (current) setError(String(e.message || e)); });
    return () => { current = false; };
  }, [detail]);
  if (error) return <Notice tone="danger" title={error} />;
  if (!rows.length) return null;
  const targets = detail.agentFolders.flatMap(f => (['agents', 'claude'] as const).filter(agent => f.options[agent]).map(agent => ({ folder: f.path, agent })));
  // The project can refresh while the picker is open. Never silently retarget by list position.
  const target = targets.find(t => targetKey(t) === which);
  const start = async () => {
    if (!selected || !target || busy) return;
    setBusy(true);
    const file = await attempt(() => api.copyProjectHandoff(slug, selected.name, target), 'Check the linked folder and try again.');
    setBusy(false);
    if (file) setPreview({ file, target });
  };
  const copy = async () => {
    if (!selected || !preview || busy) return;
    setBusy(true);
    const result = await attempt(() => api.copyProjectHandoff(slug, selected.name, preview.target, preview.file.token), 'Check the existing file and destination.');
    setBusy(false);
    if (result) {
      setCopied({ name: result.name, target: preview.target });
      setSelected(null);
      setPreview(null);
    }
  };
  const relativeFile = copied ? `.${copied.target.agent}/skills/${copied.name}/SKILL.md` : '';
  const starter = `Read ${relativeFile} in this project. Explain when it applies, which decision fits my case, and what needs a person's input. Ask before taking action.`;
  return <Card title="Meeting handoffs"><p class="muted small">Approved files in this project. Copy a skill to a linked workspace when it is ready for its audience.</p>
    <div class="meeting-list">{rows.map(row => <div class="meeting-row" key={row.name}><span><strong>{row.title}</strong><small>{row.name}/SKILL.md</small></span>
      <Button size="sm" onClick={async () => {
        const f = await attempt(() => api.getProjectHandoff(slug, row.name), 'Reload the project.');
        if (f) setReading(f);
      }}>Read file</Button>
      <Button size="sm" onClick={() => {
        setSelected(row);
        setWhich(targets.length === 1 ? targetKey(targets[0]!) : '');
      }}>Choose destination…</Button></div>)}</div>
    {reading && <Dialog
      wide
      title="Approved project handoff"
      onClose={() => setReading(null)}
      actions={<Button onClick={() => setReading(null)}>Done</Button>}><p class="meeting-path">{reading.path}</p><pre class="meeting-preview" tabIndex={0}>{reading.markdown}</pre></Dialog>}
    {selected && !preview && <Dialog
      title="Choose an agent workspace"
      onClose={() => { if (!busy) setSelected(null); }}
      actions={<><Button disabled={busy} onClick={() => setSelected(null)}>Cancel</Button>
        {targets.length ? <Button variant="primary" disabled={!target} busy={busy} onClick={() => void start()}>Preview copy</Button>
          : <Button variant="primary" onClick={() => { setSelected(null); onFolders(); }}>Go to code folders</Button>}
      </>}>
      {targets.length ? <Field label="Destination" htmlFor="handoff-target"><Select
        id="handoff-target"
        value={target ? which : ''}
        onChange={setWhich}
        options={[{ value: '', label: 'Choose a workspace…' }, ...targets.map(t => ({ value: targetKey(t), label: (t.agent === 'agents' ? 'Codex / Cursor' : 'Claude Code') + ' · ' + t.folder }))]} /></Field> : <p>Add a code folder and enable Claude Code or Codex and Cursor. Then choose a destination here to preview the skill before copying.</p>}
    </Dialog>}
    {copied && <Dialog title="Use the skill in your project" onClose={() => setCopied(null)} actions={<>
      <Button onClick={() => setCopied(null)}>Done</Button>
      <Button variant="primary" onClick={async () => {
        if (await attempt(() => api.copyText(starter).then(() => true), 'Select and copy the prompt below.')) notify({ kind: 'success', message: 'Starter prompt copied.' });
      }}>Copy starter prompt</Button>
    </>}>
      <p>Open <strong>{copied.target.folder}</strong> in {copied.target.agent === 'claude' ? 'Claude Code' : 'Codex or Cursor'}. Start a chat in that folder with this prompt.</p>
      <pre class="meeting-preview" tabIndex={0}>{starter}</pre>
    </Dialog>}
    {preview && <FilePreview
      file={preview.file}
      heading="Copy approved skill"
      note="This file stays in the workspace until someone removes it. Agents with access to that folder can send its contents to their model under the workspace’s settings."
      action="Copy skill"
      busy={busy}
      onClose={() => setPreview(null)}
      onCommit={() => void copy()} />}
  </Card>;
}
