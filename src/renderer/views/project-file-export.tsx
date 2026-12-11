// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'preact/hooks';
import type { ProjectKnowledgeFile } from '../../shared/api.ts';
import { Button, Checkbox, Field, Loading, Notice, Select } from '../components/ui.tsx';
import { Dialog } from '../components/dialog.tsx';
import { basename, plural } from '../format.ts';
import { useApp } from '../state.tsx';

const DESTINATIONS = [
  { value: 'chatgpt', label: 'ChatGPT project', help: 'Save the file, then add it to Sources in your ChatGPT project.' },
  { value: 'claude', label: 'Claude project', help: 'Save the file, then add it to Project knowledge or the project Library in Claude.' },
  { value: 'folder', label: 'ChatGPT Work with a local folder', help: 'Save the file in a folder you allow this ChatGPT Work project to read. Choose a folder containing only the files this project should see.' },
  { value: 'other', label: 'Other tool', help: 'Save the Markdown file, then add it as a source in your approved tool, such as Perplexity Spaces or NotebookLM.' },
];

export function ProjectFileExport({ project, onClose }: { project: string; onClose: () => void }) {
  const { api, labels, notify, attempt } = useApp();
  const [destination, setDestination] = useState('chatgpt');
  const [owners, setOwners] = useState(false);
  const [sources, setSources] = useState(false);
  const [file, setFile] = useState<ProjectKnowledgeFile | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void api.previewKnowledgePack(project, sources, owners).then(
      value => { if (current) setFile(value); },
      e => { if (current) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { current = false; };
  }, [project, sources, owners, revision]);

  const reset = () => { setFile(null); setError(''); setSaved(null); };
  const save = async () => {
    if (!file || saving) return;
    setSaving(true);
    try {
      setSaved(await api.exportKnowledgePack(project, sources, owners, file.token));
    } catch (e) {
      setFile(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const prompt = async () => {
    if (!saved) return;
    const text = 'Read the project file ' + JSON.stringify(basename(saved)) + '. Identify the workflow that applies to my case and cite the relevant decision or step. Ask me for the inputs and approvals it requires before taking any action.';
    if (await attempt(() => api.copyText(text).then(() => true), 'Try copying the prompt again.')) notify({ kind: 'success', message: 'Starter prompt copied.' });
  };
  const hasContent = !!file && (file.counts.facts + file.counts.workflows + file.counts.handoffs > 0);
  const destinationHelp = DESTINATIONS.find(d => d.value === destination)?.help;
  return <Dialog title="Export project file" wide onClose={() => { if (!saving) onClose(); }} actions={<>
    <Button onClick={onClose} disabled={saving}>{saved ? 'Done' : 'Cancel'}</Button>
    {saved ? <><Button onClick={() => void attempt(() => api.revealPath(saved), 'Open the folder where you saved the file.')}>{labels.reveal}</Button>
      <Button variant="primary" onClick={() => void prompt()}>Copy starter prompt</Button></> :
      <Button variant="primary" busy={saving} disabled={!hasContent} onClick={() => void save()}>Save file…</Button>}
  </>}>
    <Field label="Use in" htmlFor="pack-destination"><Select id="pack-destination" value={destination} options={DESTINATIONS} onChange={setDestination} disabled={saving} /></Field>
    <p>{destinationHelp} The receiving project’s access and sharing settings apply.{destination !== 'folder' && ' Replace the uploaded file when guidance changes.'}</p>
    {saved ? <Notice tone="success" title="Project file saved">{saved}</Notice> :
      <div class="stack"><Checkbox checked={owners} disabled={saving} onChange={value => { reset(); setOwners(value); }}>Include assigned task owners</Checkbox>
      <Checkbox checked={sources} disabled={saving} onChange={value => { reset(); setSources(value); }}>Include speaker names, recording titles, timestamps and quoted passages</Checkbox></div>}
    {file && !saved && !hasContent && <Notice title="Nothing approved to share">Approve project facts, a workflow or a meeting handoff first.</Notice>}
    {file && file.counts.omittedWorkflows > 0 && <Notice tone="warning" title="The file reached its size limit">{plural(file.counts.omittedWorkflows, 'workflow')} omitted. See the Workflows section for the included material.</Notice>}
    {error ? <Notice tone="warning" title={error} actions={<Button onClick={() => { reset(); setRevision(v => v + 1); }}>Refresh preview</Button>} /> :
      file && hasContent ? <details class="about" open={!saved}><summary><span>File preview</span><small>{plural(file.counts.facts, 'fact')} · {plural(file.counts.workflows, 'workflow')} · {plural(file.counts.handoffs, 'handoff')}</small></summary>
        <p class="meeting-path">{file.name}</p>
        <p class="muted small">Check the approved wording for personal or confidential details before sharing.</p>
        <pre class="meeting-preview" tabIndex={0}>{file.text}</pre></details> : file ? null : <Loading label="Preparing the approved project file…" />}
  </Dialog>;
}
