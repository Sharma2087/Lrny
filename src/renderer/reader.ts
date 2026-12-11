// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { isPlacement, type ReaderPlacement } from '../shared/reader-placement.ts';
import { scriptSections, sectionDurationMs, validScript, type PrompterScript } from '../shared/teleprompter.ts';

declare global {
  interface Window {
    vlPrompter?: {
      listen(onScript: (script: PrompterScript) => void, next: () => void, placement: (mode: ReaderPlacement, cameraInset: number) => void): void;
      setPlacement(mode: ReaderPlacement): void;
    };
  }
}

const reading = document.querySelector<HTMLElement>('#reading')!;
const position = document.querySelector<HTMLElement>('#position')!;
const status = document.querySelector<HTMLElement>('#status')!;
const back = document.querySelector<HTMLButtonElement>('#back')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const speed = document.querySelector<HTMLSelectElement>('#speed')!;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let script: PrompterScript;
let sections: string[] = [];
let index = 0;
let elapsed = 0;
let duration = 0;
let playing = false;
let finished = false;
let frame = 0;
let lastFrame = 0;
let pausedScroll = 0;

function controls() {
  position.textContent = 'Section ' + (index + 1) + ' of ' + sections.length;
  back.disabled = index === 0;
  next.disabled = index === sections.length - 1;
  speed.hidden = play.hidden = script.mode !== 'paced';
  play.textContent = playing ? 'Pause' : finished ? 'Replay' : 'Play';
  status.textContent = script.mode === 'sections' ? (next.disabled ? 'Last section' : 'Click text or press →') :
    finished ? 'Finished' : playing ? 'Playing' : 'Paused';
}

function showSection(at: number) {
  index = at;
  elapsed = 0;
  finished = false;
  lastFrame = performance.now();
  reading.textContent = sections[index]!;
  reading.scrollTop = 0;
  pausedScroll = 0;
  duration = sectionDurationMs(sections[index]!, script.wpm);
  controls();
}

function move(by: number) {
  const target = index + by;
  if (target >= 0 && target < sections.length) showSection(target);
}

function tick(now: number) {
  if (!playing) return;
  // After the machine sleeps, resume at the speaker's place.
  elapsed += Math.min(now - lastFrame, 250);
  lastFrame = now;
  if (elapsed >= duration) {
    if (index + 1 < sections.length) showSection(index + 1);
    else {
      playing = false;
      finished = true;
      reading.scrollTop = reading.scrollHeight;
      controls();
      return;
    }
  } else {
    const line = parseFloat(getComputedStyle(reading).lineHeight);
    const offset = elapsed / duration * reading.scrollHeight;
    reading.scrollTop = reducedMotion.matches ? Math.floor(offset / line) * line : offset;
  }
  frame = requestAnimationFrame(tick);
}

function togglePlay() {
  if (!script || script.mode !== 'paced') return;
  if (finished) showSection(0);
  playing = !playing;
  cancelAnimationFrame(frame);
  if (playing) {
    if (Math.abs(reading.scrollTop - pausedScroll) > 1) elapsed = duration * reading.scrollTop / reading.scrollHeight;
    lastFrame = performance.now();
    frame = requestAnimationFrame(tick);
  } else {
    pausedScroll = reading.scrollTop;
  }
  controls();
}

function load(input: PrompterScript) {
  if (!validScript(input)) return;
  const sameReading = script?.text === input.text && script.mode === input.mode;
  const progress = sameReading && duration ? elapsed / duration : 0;
  script = { ...input };
  speed.replaceChildren(...[...new Set([60, 90, 120, 140, 160, 180, 200, 240, 300, input.wpm])].sort((a, b) => a - b)
    .map(rate => new Option(rate + ' wpm', String(rate))));
  speed.value = String(input.wpm);
  if (sameReading) {
    duration = sectionDurationMs(sections[index]!, script.wpm);
    elapsed = progress * duration;
    controls();
    return;
  }
  sections = scriptSections(input.text);
  cancelAnimationFrame(frame);
  playing = false;
  showSection(0);
  reading.focus({ preventScroll: true });
}

back.onclick = () => move(-1);
next.onclick = () => move(1);
play.onclick = togglePlay;
speed.onchange = () => {
  const progress = elapsed / duration;
  script.wpm = Number(speed.value);
  duration = sectionDurationMs(sections[index]!, script.wpm);
  elapsed = progress * duration;
};
document.querySelector<HTMLButtonElement>('#close')!.onclick = () => window.close();
reading.onclick = () => {
  if (script?.mode === 'sections' && !getSelection()?.toString()) move(1);
};
reading.addEventListener('wheel', () => { if (playing) togglePlay(); }, { passive: true });
window.addEventListener('keydown', e => {
  if (!script || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key === 'Escape') window.close();
  else if (e.target instanceof HTMLSelectElement) return;
  else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    if (!e.repeat) move(e.key === 'ArrowRight' ? 1 : -1);
  } else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    if (!e.repeat) script.mode === 'paced' ? togglePlay() : move(1);
  }
});

const placementButton = document.querySelector<HTMLButtonElement>('#placement')!;
function showPlacement(mode: ReaderPlacement, cameraInset = 0) {
  document.body.style.setProperty('--camera-inset', cameraInset + 'px');
  document.body.dataset.placement = mode;
  const camera = mode === 'camera';
  placementButton.textContent = camera ? 'Move freely' : 'Pin below camera';
  placementButton.title = camera ? 'Switch to a movable desktop window' : 'Center the reader below the camera';
  document.querySelector('header')!.title = camera ? 'Pinned below the camera' : 'Drag to move the reader';
}
placementButton.onclick = () => {
  const mode = document.body.dataset.placement === 'camera' ? 'desktop' : 'camera';
  if (window.vlPrompter) window.vlPrompter.setPlacement(mode);
  else window.opener?.postMessage({ kind: 'prompter-set-placement', mode }, location.origin);
};
if (window.vlPrompter) window.vlPrompter.listen(load, () => move(1), showPlacement);
else if (location.protocol === 'http:' && window.opener) {
  // The browser preview sends the script after this page is ready. Never put it in the URL.
  window.addEventListener('message', e => {
    if (e.source !== window.opener || e.origin !== location.origin) return;
    if (e.data?.kind === 'prompter-script') load(e.data.script);
    if (e.data?.kind === 'prompter-placement' && isPlacement(e.data.mode)) showPlacement(e.data.mode);
  });
  window.addEventListener('pagehide', () => {
    if (document.body.dataset.placement === 'desktop') window.opener?.postMessage({
      kind: 'prompter-closed', x: screenX, y: screenY, width: outerWidth, height: outerHeight,
    }, location.origin);
  });
  window.opener.postMessage('prompter-ready', location.origin);
}
