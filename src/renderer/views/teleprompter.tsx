// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { ReaderPlacement } from '../../shared/reader-placement.ts';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { INITIAL_SCRIPT, MAX_WPM, MIN_WPM, SCRIPT_LIMIT, scriptSections, type PrompterScript } from '../../shared/teleprompter.ts';
import { Button, Checkbox, Field, Select } from '../components/ui.tsx';
import { IconExternal } from '../components/icons.tsx';
import { useApp } from '../state.tsx';

// Remain available when switching to Record or Meetings. Discard the draft when the app window closes.
let draft = { ...INITIAL_SCRIPT };

export function TeleprompterView() {
  const { api, attempt } = useApp();
  const [script, setScript] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [placement, setPlacement] = useState<ReaderPlacement>('camera');
  useEffect(() => {
    let initial = true;
    const off = api.on('prompter-placement', mode => { initial = false; setPlacement(mode); });
    void attempt(() => api.teleprompterPlacement(), 'Reopen Teleprompter to reload its position.').then(mode => {
      if (initial && mode) setPlacement(mode);
    });
    return () => { initial = false; off(); };
  }, [api, attempt]);
  const sections = useMemo(() => scriptSections(script.text), [script.text]);
  let cameraHint = 'Centers the script on the built-in display, or the display with Lrny when using an external monitor alone.';
  if (api.platform === 'darwin') cameraHint = 'On the built-in display, the black panel meets the screen edge and your first line sits just below the camera.';
  if (location.protocol !== 'file:') cameraHint = 'The desktop app pins below the camera. In this preview, your browser controls popup placement.';
  const shortcut = api.platform === 'darwin' ? '⌘ Option →' : 'Ctrl + Alt + →';
  function update(patch: Partial<PrompterScript>) {
    draft = { ...script, ...patch };
    setScript(draft);
    setFeedback('');
  }
  async function open() {
    setBusy(true);
    const registered = await attempt(() => api.openTeleprompter(script), 'Try opening the reader again.');
    setBusy(false);
    if (registered !== undefined) setFeedback(script.meetingShortcut && !registered
      ? 'Reader open. The meeting shortcut is unavailable. Click Next or use → in the reader.'
      : 'Reader open. Close it with × or Esc.');
  }
  return <div class="page prompter-page">
    <header class="page-head"><div><h1>Teleprompter</h1>
      <p class="page-sub">Keep your notes near the camera while you present or record.</p></div></header>
    <div class="prompter-layout">
      <section class="prompter-editor">
        <Field label="Your script" htmlFor="prompter-text" hint="Leave a blank line between sections. Your draft stays in this app window until you close it.">
          <textarea id="prompter-text" class="textarea" value={script.text} maxLength={SCRIPT_LIMIT} spellcheck={false}
            placeholder={'Introduce the topic and what you’ll cover.\n\nWalk through your first example.'}
            onInput={e => update({ text: e.currentTarget.value })} />
        </Field>
        <div class="prompter-count">{sections.length} {sections.length === 1 ? 'section' : 'sections'}</div>
      </section>
      <section class="prompter-settings" aria-labelledby="reader-settings"><h2 id="reader-settings">Reading controls</h2>
        <Field htmlFor="prompter-placement" label="Reader position" hint={placement === 'camera' ? cameraHint
          : 'Drag the reader by its top bar. Your desktop position and size are remembered.'}>
          <Select id="prompter-placement" value={placement} options={[
            { value: 'camera', label: 'Below camera' }, { value: 'desktop', label: 'On the desktop' },
          ]} onChange={mode => void attempt(() => api.teleprompterPlacement(mode), 'Try choosing the position again.')} />
        </Field>
        <Field htmlFor="prompter-mode" label="Reading mode">
          <Select id="prompter-mode" value={script.mode} options={[
            { value: 'sections', label: 'Advance by section' }, { value: 'paced', label: 'Automatic pacing' },
          ]} onChange={mode => update({ mode })} />
        </Field>
        <p class="muted small">{script.mode === 'sections' ? 'Click the text or press → for the next section. Use ← to go back.' :
          'Press Play in the reader to scroll through your script. Pause whenever you need to.'}</p>
        {script.mode === 'paced' && <Field label="Reading speed" htmlFor="prompter-speed">
          <div class="prompter-speed"><input id="prompter-speed" type="range" min={MIN_WPM} max={MAX_WPM} step="5" value={script.wpm}
            aria-valuetext={script.wpm + ' words per minute'} onInput={e => update({ wpm: Number(e.currentTarget.value) })} />
            <output htmlFor="prompter-speed">{script.wpm} wpm</output></div>
        </Field>}
        <Checkbox checked={script.meetingShortcut} onChange={meetingShortcut => update({ meetingShortcut })}>Use a meeting shortcut</Checkbox>
        <p class="muted small">{shortcut} advances a section while another app has focus. Active only while the desktop reader is open.</p>
        <Button variant="primary" icon={<IconExternal size={15}/>} disabled={!sections.length} busy={busy} onClick={() => void open()}>Open reader</Button>
        <p class="small muted" role="status">{feedback}</p>
      </section>
    </div>
    <p class="prompter-sharing">When sharing or recording, select the presentation window. A full-screen share can include your script.</p>
  </div>;
}
