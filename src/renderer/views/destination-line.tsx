// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// One quiet line at the point of decision (Record, Link, Import): where this recording's screenshots and transcript
// will go, from the current engine settings, worded by core/llm/destination.ts, with a way to change it.
import { useEffect, useState } from 'preact/hooks';
import type { SpeechModelInfo } from '../../shared/api.ts';
import { bytes } from '../format.ts';
import { CUSTOM_SPEECH, speechReadiness } from '../../shared/speech.ts';
import { engineDestination } from '../../core/llm/destination.ts';
import type { Settings } from '../../core/schemas.ts';
import { IconLock, IconZap } from '../components/icons.tsx';
import { cx } from '../components/ui.tsx';
import { useApp } from '../state.tsx';

let routing: Promise<Record<string, string>> | null = null;

/** Claude Code's routing switches (asked once per window): engineDestination needs them to name the right cloud. */
export function useEngineRouting(): Record<string, string> {
  const { api } = useApp();
  const [env, setEnv] = useState<Record<string, string>>({});
  useEffect(() => {
    routing ??= api.getEngineRouting().catch(() => ({}));
    void routing.then(setEnv);
  }, []);
  return env;
}

/** A supplied transcript can fail to parse. Show the fallback destination without requiring a model up front. */
export function DestinationLine({ class: cls, audio = true, onReady }: { class?: string; audio?: boolean | 'fallback'; onReady?: (ready:boolean) => void }) {
  const { api, navigate, attempt } = useApp();
  const [models, setModels] = useState<SpeechModelInfo[] | null>(null);
  useEffect(() => {
    if (audio !== true) return;
    let live = true;
    const pending = new Map<string, SpeechModelInfo>();
    const off = api.on('download-progress', m => {
      pending.set(m.id, m);
      setModels(list => list?.map(row => row.id === m.id ? m : row) ?? null);
    });
    api.getSpeechModels().then(list => {
      if (live) setModels(list.map(row => pending.get(row.id) ?? row));
    }, () => { if (live) setModels([]); });
    return () => { live = false; off(); };
  }, [api, audio]);
  const routingEnv = useEngineRouting();
  const [settings, setSettings] = useState<Pick<Settings, 'engines' | 'localOnly' | 'speechModel' | 'speechServer'> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api.getSettings().then(setSettings, () => setFailed(true));
  }, [api]);
  const p = settings && engineDestination(settings.engines.perception, routingEnv);
  const r = settings && engineDestination(settings.engines.reasoning, routingEnv);
  const local = !!(p?.local && r?.local);
  const blocked = settings?.localOnly && !local;
  const where = p && r ? (p.where === r.where ? p.where : `${p.where} (screens) and ${r.where} (steps)`) : '';
  let message = failed ? 'Processing destination unavailable.' : 'Checking processing destination…';
  if (settings) {
    if (blocked) message = 'Local-only mode is on. Choose a local model to process this recording.';
    else if (local) message = `Screenshots and transcripts stay on this computer with ${where}.`;
    else message = `Processing sends screenshots and the transcript to ${where}.`;
  }
  const server = audio && settings?.speechModel === CUSTOM_SPEECH;
  const readiness = audio === true && settings && models ? speechReadiness(settings, models) : null;
  const model = readiness?.selected;
  useEffect(() => {
    if (audio !== true || readiness || failed) onReady?.(audio !== true || !!readiness?.ready);
  }, [audio, failed, readiness?.ready, onReady]);
  const locked = (local && !server) || blocked;
  return (
    <p class={cx('dest-line', locked && 'is-local', cls)}>
      {locked ? <IconLock size={13} /> : <IconZap size={13} />}
      <span>
        {readiness && !readiness.ready && <span class="speech-disclosure model-readiness">
          <strong>{model ? 'Transcription needs a model.' : 'Transcription needs setup.'}</strong>{' '}
          {model?.downloading ? `Downloading ${model.name} · ${Math.round(model.receivedBytes / model.sizeBytes * 100)}%` :
            model ? <button class="link" type="button"
              onClick={() => void attempt(() => api.downloadSpeechModel(model.id), 'Check disk space and your connection.')}>
              {model.error ? 'Retry download' : 'Download'} {model.name} <span class="model-size">({bytes(model.sizeBytes)})</span></button> :
            <button class="link" type="button" onClick={() => navigate({ view:'settings', section:'recording' })}>Speech settings</button>}
          {' '}{onReady ? 'Wait for the model to include speech. If you process now, spoken steps may be missing.' : 'You can save the video now and process it later.'}
        </span>}
        {audio === 'fallback' && !server && <span class="speech-disclosure">If Lrny can’t read the transcript, it will try to transcribe the audio.</span>}
        {server && settings && (model || audio === 'fallback') && <span class="speech-disclosure">
          {settings.localOnly || !settings.speechServer
            ? 'The custom speech server is unavailable. Choose a downloaded model for transcription.'
            : audio === 'fallback'
              ? 'If Lrny can’t read the transcript, your local speech server may receive unmasked audio and could forward it.'
              : 'For transcription, your local server receives unmasked audio and could forward it.'}{' '}
          <button type="button" class="link" onClick={() => navigate({ view: 'settings', section: 'recording' })}>Speech settings</button>
        </span>}
        {message}{' '}
        {(settings || failed) && <button type="button" class="link" onClick={() => navigate({ view: 'settings', section: 'engines' })}>
          {blocked || failed ? 'Open Engines' : 'Change'}
        </button>}
      </span>
    </p>
  );
}
