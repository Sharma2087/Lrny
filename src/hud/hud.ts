// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The recording pill's page. It draws what the main process sends and sends back one of a fixed list of actions.
import { clock, type HudAction, type HudState } from '../shared/hud.ts';

declare global {
  interface Window {
    vlHud: { onState(cb: (s: HudState) => void): void; ready(): void; act(a: HudAction): void };
  }
}

const SVG = (d: string) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  muted: SVG('<path d="M2.5 6.2h2.2L8 3.5v9L4.7 9.8H2.5z"/><path d="M11 6.3l3 3.4M14 6.3l-3 3.4"/>'),
  sound: SVG('<path d="M2.5 6.2h2.2L8 3.5v9L4.7 9.8H2.5z"/><path d="M10.6 5.8a3.2 3.2 0 0 1 0 4.4M12.4 4a5.8 5.8 0 0 1 0 8"/>'),
  marker: SVG('<path d="M4 14V2.5M4 3h7.5l-1.8 2.7L11.5 8.5H4"/>'),
  eye: SVG('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>'),
  stop: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/></svg>',
};

const pill = document.getElementById('pill') as HTMLElement;
let built: HudState['kind'] | null = null;
let markers = -1;

function button(cls: string, label: string, title: string, icon: string, text: string | null, action: () => HudAction): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.title = title;
  b.setAttribute('aria-label', label);
  b.innerHTML = icon + (text ? `<span>${text}</span>` : '');
  b.addEventListener('click', () => window.vlHud.act(action()));
  return b;
}

let state: HudState | null = null;

function build(kind: HudState['kind']): void {
  built = kind;
  pill.textContent = '';
  const time = document.createElement('div');
  time.className = 'time';
  time.innerHTML = '<span class="dot"></span><span id="elapsed" aria-live="off">0:00</span>';
  pill.append(time);
  if (kind === 'link') {
    const media = document.createElement('span');
    media.id = 'media';
    media.className = 'media';
    pill.append(media);
    pill.append(Object.assign(document.createElement('span'), { className: 'sep' }));
    pill.append(button('sound', 'Sound', '', ICON.muted, 'Silent', () => (state?.silent ? 'listen' : 'silent')));
    pill.append(button('icon player', 'Show the player', 'Show the player', ICON.eye, null, () => (state?.playerVisible ? 'hide-player' : 'show-player')));
  } else {
    pill.append(Object.assign(document.createElement('span'), { className: 'sep' }));
  }
  pill.append(button('keep', 'Keep recording', 'Keep recording and cancel auto-stop for this session', '', 'Keep', () => 'keep'));
  pill.append(button('icon marker', 'Add a marker', 'Add a marker at this moment', ICON.marker, null, () => 'marker'));
  pill.append(button('stop', 'Stop recording', 'Stop and check the saved recording', ICON.stop, 'Stop', () => 'stop'));
  if (kind === 'link') {
    const progress = document.createElement('div');
    progress.className = 'progress';
    progress.innerHTML = '<i id="bar"></i>';
    pill.append(progress);
  }
}

function render(s: HudState): void {
  state = s;
  if (built !== s.kind) build(s.kind);
  pill.classList.toggle('idle', !!s.idle);
  (document.getElementById('elapsed') as HTMLElement).textContent = s.idle
    ? (s.idle.stopIn === null ? 'Idle ' + Math.floor(s.idle.seconds / 60) + 'm' : 'Stop in ' + clock(s.idle.stopIn))
    : s.phase === 'saving' ? 'Saving…' : s.phase === 'starting' ? 'Starting…' :
    s.audioSignal === 'quiet' && Math.floor(s.elapsedSec / 3) % 2 ? 'Quiet' : clock(s.elapsedSec);
  pill.classList.toggle('paused', Boolean(s.media?.paused) || s.audioSignal === 'quiet');
  for (const control of pill.querySelectorAll('button')) control.disabled = s.phase === 'saving';
  if (s.kind === 'link') {
    const media = document.getElementById('media') as HTMLElement;
    const m = s.media;
    media.textContent = !m ? '' : m.paused ? 'paused' : m.durationSec ? `${clock(m.positionSec)} / ${clock(m.durationSec)}` : 'live';
    const bar = document.getElementById('bar') as HTMLElement;
    bar.style.width = m?.durationSec ? `${Math.min(100, (m.positionSec / m.durationSec) * 100).toFixed(2)}%` : '0';
    const sound = pill.querySelector('button.sound') as HTMLButtonElement;
    const listening = s.silent === false;
    sound.setAttribute('aria-pressed', String(listening));
    sound.title = listening ? 'You hear the page. Click to keep it off your speakers.' : 'Only the recording hears the page. Click to listen in.';
    sound.innerHTML = (listening ? ICON.sound : ICON.muted) + `<span>${listening ? 'Listening' : 'Silent'}</span>`;
    const player = pill.querySelector('button.player') as HTMLButtonElement;
    player.title = s.playerVisible ? 'Hide the player' : 'Show the player';
    player.setAttribute('aria-label', player.title);
  }
  if (markers >= 0 && s.markers > markers) {
    const b = pill.querySelector('button.marker') as HTMLElement;
    b.classList.remove('flash');
    void b.offsetWidth; // restart the animation
    b.classList.add('flash');
  }
  markers = s.markers;
  pill.title = s.idle ? 'No sound or picture changes for 20 minutes. Keep recording or stop and save.' : s.warning ?? (s.audioSignal === 'quiet' ? 'No recent sound. Check playback or the selected input.' :
    s.audioSignal === 'detected' ? (s.silent ? 'Sound detected · Recording silently' : 'Sound detected') : '');
}

window.vlHud.onState(render);
window.vlHud.ready();
