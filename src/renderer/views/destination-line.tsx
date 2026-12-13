// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// One quiet line at the point of decision (Record, Link, Import): where this recording's screenshots and transcript
// will go, from the current engine settings, worded by core/llm/destination.ts, with a way to change it.
import { useEffect, useState } from 'preact/hooks';
import { CUSTOM_SPEECH } from '../../shared/speech.ts';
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

export function DestinationLine({ class: cls, audio = true }: { class?: string; audio?: boolean }) {
  const { api, navigate } = useApp();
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
    else message = `Screenshots and the transcript go to ${where}.`;
  }
  const server = audio && settings?.speechModel === CUSTOM_SPEECH;
  const locked = (local && !server) || blocked;
  return (
    <p class={cx('dest-line', locked && 'is-local', cls)}>
      {locked ? <IconLock size={13} /> : <IconZap size={13} />}
      <span>
        {server && settings && <span class="speech-disclosure">
          {settings.localOnly || !settings.speechServer
            ? 'The custom speech server is unavailable. Choose a downloaded model for transcription.'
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
