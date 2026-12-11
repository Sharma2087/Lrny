// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'preact/hooks';
import type { Settings } from '../../core/schemas.ts';
import type { SpeechModelInfo } from '../../shared/api.ts';
import { CUSTOM_SPEECH, speechEndpoint, type SpeechServer } from '../../shared/speech.ts';
import { IconLock, IconUsers } from '../components/icons.tsx';
import { Badge, Button, Card, Field, Loading, Notice, ProgressBar, Select, StateBadge, TextInput, Toggle } from '../components/ui.tsx';
import { useApp } from '../state.tsx';
import { bytes } from '../format.ts';

interface Props {
  settings: Settings;
  update: (fn: (s: Settings) => Settings) => void;
}

export function SpeechCard({ settings, update }: Props) {
  const { api, attempt } = useApp();
  const [models, setModels] = useState<SpeechModelInfo[] | null>(null);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setModels(null);
    const changed = new Map<string, SpeechModelInfo>();
    const off = api.on('download-progress', m => {
      changed.set(m.id, m);
      setModels(list => list?.map(row => row.id === m.id ? m : row) ?? null);
    });
    api.getSpeechModels().then(list => { if (live) setModels(list.map(m => changed.get(m.id) ?? m)); }, () => { if (live) setModels([]); });
    return () => { live = false; off(); };
  }, [retry]);
  if (!models) return <Loading />;
  const speaker = models.find(m => m.kind === 'speakers');
  const vad = models.find(m => m.kind === 'vad');
  const choices = models.filter(m => m.kind === 'asr');
  if (!speaker || !vad || !choices.length) return <Notice tone="danger" title="Speech options couldn’t load."
    actions={<Button size="sm" onClick={() => refresh(retry + 1)}>Try again</Button>} />;
  const busy = models.some(m => m.downloading);
  const active = choices.find(m => m.id === settings.speechModel);
  const custom = settings.speechModel === CUSTOM_SPEECH;
  const grouping = settings.speakerSeparation;
  const useModel = (id: string) => update(s => ({ ...s, speechModel: id }));
  const action = (m: SpeechModelInfo) => {
    if (m.downloading) return <Button size="sm" onClick={() => void attempt(() => api.cancelSpeechDownload(m.id), 'Try again.')}>Cancel</Button>;
    const resume = m.receivedBytes > (m.kind === 'asr' ? vad.receivedBytes : 0);
    if (!m.installed) return <Button size="sm" disabled={busy} variant={active === m ? 'primary' : 'secondary'}
      onClick={() => void attempt(() => api.downloadSpeechModel(m.id), 'Check the download status and try again.')}>
      {m.receivedBytes >= m.sizeBytes ? 'Verify files' : (resume ? 'Resume ' : 'Download ') + bytes(m.sizeBytes - m.receivedBytes)}
    </Button>;
    if (m.kind !== 'asr') return <StateBadge tone="success">Installed</StateBadge>;
    if (active === m) return <StateBadge tone="success">In use</StateBadge>;
    return <Button size="sm" onClick={() => useModel(m.id)}>Use model</Button>;
  };
  const feedback = (m: SpeechModelInfo) => <>
    {m.downloading && <div class="model-progress" role="status">
      <ProgressBar value={m.receivedBytes / Math.max(1, m.sizeBytes)} label={'Downloading ' + m.name} />
      <span class="small">{m.receivedBytes === m.sizeBytes ? 'Verifying…' : bytes(m.receivedBytes) + ' of ' + bytes(m.sizeBytes)}</span>
    </div>}
    {m.error && <Notice tone="danger" title={m.error} />}
  </>;
  return <>
    <Card class="speech-card" title="Speech to text" actions={custom ? <Badge tone="warning">{settings.localOnly ? 'Server blocked' : 'Custom server'}</Badge> : <Badge icon={<IconLock size={12} />}>On device</Badge>}>
      <p class="muted small">Choose a model for recordings without a transcript. Downloads come from Hugging Face. Once installed, these models work offline.</p>
      <ul class="models speech-choices">
        {choices.map(m => <li key={m.id} class="model">
          <div class="model-main">
            <div class="model-name"><strong>{m.name}</strong>{active === m && !m.installed && <Badge>Selected</Badge>}</div>
            <p class="muted small">{m.description}</p>
            <span class="muted small">{bytes(m.diskBytes)} {m.installed ? 'on disk' : 'when installed'}{m.installed && active !== m ? ' · Installed' : ''}</span>
            {feedback(m)}
          </div>
          <div class="model-side">{action(m)}</div>
        </li>)}
      </ul>
      {!custom && !active?.installed && <Notice tone="warning" title={active ? 'Download the selected model or use an installed one.' : 'Choose an installed speech model.'}
        fix="Until then, only imported transcripts will include spoken words." />}
      <ServerChoice settings={settings} update={update} ready={vad.installed} />
      {(custom || !vad.installed) && <div class="speech-helper speech-vad">
        <div class="model-main"><strong>Voice detection</strong>
          <span class="muted small">Silero finds speech before transcription. Included with each download and required for a custom server.</span>
          {feedback(vad)}
        </div>{action(vad)}
      </div>}
    </Card>
    <Card class="speaker-settings" title="Speaker labels" actions={<Badge icon={<IconUsers size={13} />}>On device</Badge>}>
      {speaker.installed ? <Toggle label="Separate speakers" description={speaker.description} checked={!!grouping}
        onChange={on => update(s => ({ ...s, speakerSeparation: on ? { count: null } : null }))} /> :
        <div class="speech-helper"><div class="model-main"><strong>Separate speakers</strong><span class="muted small">{speaker.description}</span></div>{action(speaker)}</div>}
      {feedback(speaker)}
      {grouping && speaker.installed && <Field label="Voices in the shared audio" htmlFor="speaker-count"
        hint="For a separate microphone track, count only the people on the meeting channel.">
        <Select id="speaker-count" value={String(grouping.count ?? 'auto')}
          options={['auto','2','3','4','5','6','7','8'].map(value => ({ value, label: value === 'auto' ? 'Detect automatically' : value + ' speakers' }))}
          onChange={v => update(s => ({ ...s, speakerSeparation: { count: v === 'auto' ? null : Number(v) } }))} />
      </Field>}
      <p class="small muted">Works on audio up to two hours. Overlapping voices may stay unlabelled. Imported transcripts keep their own labels. Process an existing recording again to apply changes.</p>
    </Card>
  </>;
}

function ServerChoice({ settings, update, ready }: Props & { ready: boolean }) {
  const saved = settings.speechServer;
  const selected = settings.speechModel === CUSTOM_SPEECH;
  const [url, setUrl] = useState(saved?.url ?? 'http://127.0.0.1:8080/v1');
  const [model, setModel] = useState(saved?.model ?? '');
  let server: SpeechServer | undefined;
  let error = '';
  try { server = speechEndpoint({ url, model }); } catch (e) { error = (e as Error).message; }
  const same = selected && server && server.url === saved?.url && server.model === saved?.model;
  const connect = () => {
    if (!server || settings.localOnly || !ready) return;
    update(s => ({ ...s, speechServer: server!, speechModel: CUSTOM_SPEECH }));
  };
  return <details class="speech-server" open={selected || undefined}>
    <summary>Custom speech server {selected && <StateBadge tone={settings.localOnly ? 'warning' : 'success'}>{settings.localOnly ? 'Blocked' : 'Selected'}</StateBadge>}</summary>
    {settings.localOnly ? <p class="small muted">Local-only mode blocks external speech servers, including localhost. Choose a downloaded model above.</p> :
      <div class="stack">
        <p class="muted small">Run your own model with an OpenAI-compatible transcription API on this computer. Only loopback HTTP is supported. Use a server that requires no key.</p>
        <Field label="Server URL" htmlFor="speech-url" hint="Lrny sends WAV clips to /v1/audio/transcriptions. Redirects are blocked.">
          <TextInput id="speech-url" mono value={url} onInput={setUrl} type="url" />
        </Field>
        <Field label="Model ID" htmlFor="speech-id"><TextInput id="speech-id" mono value={model} onInput={setModel} placeholder="whisper-large-v3" /></Field>
        {error && model && <p class="small" role="alert">{error}</p>}
        <p class="small muted">{!ready && 'Download Voice detection below first. '}Use only a server you trust. It receives unmasked speech and could store or forward it. No connection is made until processing.</p>
        {selected && <p class="small">Active · {saved?.model} on {saved?.url}</p>}
        <div><Button size="sm" disabled={!server || !ready || !!same} onClick={connect}>Use this server</Button></div>
      </div>}
    {saved && <Button size="sm" variant="ghost" onClick={() => {
      setModel(''); setUrl('http://127.0.0.1:8080/v1');
      update(s => ({ ...s, speechServer: null, speechModel: selected ? 'parakeet-tdt-0.6b-v3-int8' : s.speechModel }));
    }}>Forget server{selected ? ' and select Parakeet' : ''}</Button>}
  </details>;
}
