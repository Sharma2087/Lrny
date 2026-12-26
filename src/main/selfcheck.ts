// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// `--self-check [--out dir]`: a headless run that loads the UI offscreen, visits every view, saves screenshots and a
// report of basic health checks (library, settings, engines, ffmpeg, the processing child, speech model, permissions),
// then exits.
import { Menu, BrowserWindow, screen, type NativeImage } from 'electron';
import { workspaceStarters, workspaceStarterPrompt } from '../shared/project-scope.ts';
import { checkSkillPaths } from '../core/skill-checks.ts';
import { plainTitle } from '../core/search-text.ts';
import { inboxMenu } from './inbox-menu.ts';
import { inboxMessage, inboxTotal } from '../core/inbox.ts';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ffmpegPath, runFfmpeg } from '../core/media/ffmpeg.ts';
import type { VLApi, VLEvents } from '../shared/api.ts';
import type { HudAction, HudState } from '../shared/hud.ts';

interface Options {
  api: Omit<VLApi, 'platform' | 'on' | 'pathForFile'>;
  outDir: string;
  broadcast: <K extends keyof VLEvents>(event: K, payload: VLEvents[K]) => void;
  /** Starts the processing child (the CLI in a utility process) once, to show it runs and ends. */
  processingChild: () => Promise<string>;
  /** Draws the recording pill with a sample state. */
  pill?: (state: HudState) => Promise<{ image: NativeImage; actions: HudAction[] }>;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSelfCheck(win: BrowserWindow, opts: Options): Promise<number> {
  await mkdir(opts.outDir, { recursive: true });
  const consoleErrors: string[] = [];
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') consoleErrors.push(e.message);
  });
  if (win.webContents.isLoading()) await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()));
  await wait(1200);

  const checks: { name: string; ok: boolean; detail: string }[] = [];
  const check = async (name: string, fn: () => Promise<string> | string) => {
    try {
      checks.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      checks.push({ name, ok: false, detail: (e as Error).message });
    }
  };
  let draft: string | undefined;
  let approved: string | undefined;
  let project: string | undefined;
  let publishedProject: string | undefined;
  let firstWorkflow: string | null = null;
  let firstRecording: string | null = null;
  await check('library', async () => {
    const s = await opts.api.listLibrary();
    draft = s.workflows.find((w) => w.status === 'draft')?.slug;
    approved = s.workflows.find(w => w.status === 'approved')?.slug;
    project = s.projects.find((p) => p.facts.needsReview || p.facts.flagged)?.slug;
    publishedProject = s.projects.find(p => p.facts.approved > 0)?.slug;
    firstWorkflow = s.workflows[0]?.slug ?? null;
    firstRecording = s.recordings[0]?.id ?? null;
    return `${s.library}: ${s.recordings.length} recordings, ${s.workflows.length} workflows`;
  });
  await check('inbox in Library, sidebar and tray', async () => {
    const snapshot = await opts.api.listLibrary();
    const total = inboxTotal(snapshot.inbox);
    const menu = Menu.buildFromTemplate([inboxMenu(snapshot.inbox, () => {})]);
    const rendered = await win.webContents.executeJavaScript("({section: document.querySelector('#inbox-title .section-count')?.textContent, sidebar: document.querySelector('.nav-count')?.textContent})");
    const label = menu.items[0]?.label;
    if (Number(rendered.section ?? 0) !== total || Number(rendered.sidebar ?? 0) !== total || label !== (total ? 'Waiting for you (' + total + ')' : inboxMessage([]))) throw new Error('Inbox counts disagree.');
    return total + ' waiting';
  });
  await check('settings', async () => {
    const s = await opts.api.getSettings();
    return `perception ${s.engines.perception.provider}, reasoning ${s.engines.reasoning.provider}`;
  });
  await check('ffmpeg', async () => {
    const { stdout } = await runFfmpeg(['-version']);
    return ffmpegPath() + ' · ' + stdout.toString().split('\n')[0];
  });
  await check('processing child', () => opts.processingChild());
  await check('engines', async () => (await opts.api.getEngineStatus()).map((e) => `${e.provider}: ${e.ok ? 'ok' : 'not ready'} (${e.message})`).join('; '));
  await check('speech models', async () => (await opts.api.getSpeechModels()).map((m) => `${m.id}: ${m.installed ? 'installed' : 'not installed'}`).join('; '));
  await check('permissions', async () => JSON.stringify(await opts.api.getPermissions()));

  const run = (script: string) => win.webContents.executeJavaScript(script);
  const waitFor = async (script: string, failure: string) => {
    const until = Date.now() + 5000;
    while (!await run(script)) {
      if (Date.now() >= until) throw new Error(failure);
      await wait(30);
    }
  };
  const shots: string[] = [];
  const capture = async (name: string) => {
    await run("document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1).forEach(a => a.finish())");
    await wait(550);
    const file = join(opts.outDir, name + '.png');
    const image = await win.webContents.capturePage();
    if (image.isEmpty()) throw Error(name + ' drew nothing.');
    await writeFile(file, image.toPNG());
    shots.push(file);
  };
  const chooseTheme = (value: string) => run("(() => { const select = document.querySelector('.appearance select'); select.value = " + JSON.stringify(value) + "; select.dispatchEvent(new Event('change', {bubbles:true})); })()");
  const dismissPreview = async () => {
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await waitFor("!document.querySelector('.skill-preview,.skill-create,.skill-test')", 'Preview did not close.');
  };
  await check('local search and keyboard focus', async () => {
    const entries = await opts.api.getSearchIndex();
    const example = entries.find(x => x.kind === 'recording') ?? entries.find(x => x.kind === 'workflow');
    const query = JSON.stringify(example ? plainTitle(example.title) : 'Record from a link');
    await run("document.querySelector('.search-trigger').focus(); window.dispatchEvent(new KeyboardEvent('keydown', {key:'k',ctrlKey:true,bubbles:true}))");
    try {
      await waitFor("document.activeElement.matches('.palette input')", 'Search did not focus its input.');
      await run("document.activeElement.value = " + query + "; document.activeElement.dispatchEvent(new Event('input', {bubbles:true}))");
      await waitFor("[...document.querySelectorAll('.palette-row strong')].some(el => el.textContent === " + query + ")", 'No matching local result.');
      const image = await win.webContents.capturePage();
      if (image.isEmpty()) throw new Error('Search drew nothing.');
      const file = join(opts.outDir, 'search.png');
      await writeFile(file, image.toPNG());
      shots.push(file);
    } finally {
      await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}))");
    }
    await waitFor("document.activeElement === document.querySelector('.search-trigger')", 'Closing search did not return keyboard focus.');
    return entries.length + ' local entries, matching result and focus restored';
  });
  const views: { name: string; nav: VLEvents['navigate'] }[] = [
    { name: 'library', nav: { view: 'library' } },
    { name: 'teleprompter', nav: { route: { view: 'teleprompter' } } },
    { name: 'record', nav: { view: 'record' } },
    { name: 'record-link', nav: { route: { view:'record', mode:'link' } } },
    { name: 'diagnostics', nav: { route: { view:'settings', section:'diagnostics' } } },
    { name: 'meeting-reviews', nav: { route: { view: 'meetings' } } },
    { name: 'import', nav: { view: 'import' } },
    { name: 'settings', nav: { view: 'settings' } },
    { name: 'speech', nav: { route: { view: 'settings', section: 'recording' } } },
    { name: 'policy', nav: { route: { view: 'settings', section: 'policy' } } },
    { name: 'agents', nav: { route: { view: 'settings', section: 'agents' } } },
  ];
  if (publishedProject) views.push({ name: 'project-file', nav: { route: { view: 'project', slug: publishedProject, tab: 'agents' } } });
  let citedFact: { id: string; time: number; quote: string | null } | undefined;
  if (project) {
    const detail = await opts.api.getProject(project);
    for (const fact of detail.project.facts) {
      const source = fact.sources.at(-1);
      const recording = detail.recordings.find(r => r.id === source?.recordingId);
      if (!source || source.t === null || !recording?.durationSec || source.t < 0 || source.t >= recording.durationSec) continue;
      if (!(await opts.api.getRecording(recording.id)).videoUrl) continue;
      citedFact = { id: fact.id, time: source.t, quote: source.quote };
      views.push({ name: 'fact-source', nav: { route: { view: 'project', slug: project, tab: 'knowledge', factId: fact.id } } });
      break;
    }
  }
  const firstMeeting = (await opts.api.listMeetings())[0];
  if (firstMeeting) views.push({ name: 'meeting-outcomes', nav: { route: { view: 'meetings', id: firstMeeting.id } } });
  if (firstRecording) views.push({ name: 'recording', nav: { view: 'library', id: firstRecording } });
  if (firstWorkflow) views.push({ name: 'workflow', nav: { view: 'library', id: `workflow:${firstWorkflow}` } });
  if (approved && firstWorkflow !== approved) views.push({ name: 'approved-skill', nav: { route: { view: 'workflow', slug: approved, tab: 'steps' } } });
  if (draft) views.push({ name: 'review-workflow', nav: { route: { view: 'workflow', slug: draft, tab: 'steps', flow: 'review' } } });
  if (project) views.push({ name: 'review-facts', nav: { route: { view: 'project', slug: project, tab: 'knowledge', flow: 'review' } } });
  if (firstWorkflow) views.push({ name: 'workflow-access', nav: { route: { view: 'workflow', slug: firstWorkflow, tab: 'automation' } } });
  for (const v of views) {
    opts.broadcast('navigate', v.nav);
    await wait(1500);
    if (v.name === 'library') await check('glass appearance and solid fallback', async () => {
      const original = await run("document.querySelector('.appearance select').value");
      const preference = await run("localStorage.getItem('vl.glass')");
      const theme = await run("localStorage.getItem('vl.appearance')");
      const storedLevel = await run("localStorage.getItem('vl.glassLevel')");
      const originalLevel = await run("parseFloat(document.documentElement.style.getPropertyValue('--glass-level'))");
      const setLevel = (value: number) => run(`(() => {
        const slider = document.querySelector('.glass-level input');
        slider.value = '${value}';
        slider.dispatchEvent(new Event('input', { bubbles:true }));
      })()`);
      const checked = "document.querySelector('.glass-mode[role=switch]').getAttribute('aria-checked') === 'true'";
      const toggle = () => run("document.querySelector('.glass-mode').click()");
      try {
        if (!await run(checked)) await toggle();
        await waitFor("!!document.documentElement.dataset.glass || !!document.querySelector('#glass-reduced')", 'Glass did not respond.');
        const material = await run("document.documentElement.dataset.glass ?? 'reduced'");
        if (material !== 'reduced') {
          // Check both painted layers, rather than relying on a successful IPC reply.
          const opacity = () => run(`(() => {
            const ctx = document.createElement('canvas').getContext('2d');
            return ['.app', '.sidebar', '.main'].map(selector => {
              ctx.clearRect(0, 0, 1, 1);
              ctx.fillStyle = getComputedStyle(document.querySelector(selector)).backgroundColor;
              ctx.fillRect(0, 0, 1, 1);
              return ctx.getImageData(0, 0, 1, 1).data[3];
            });
          })()`);
          await setLevel(0);
          const [, left, right] = await opacity();
          await setLevel(100);
          const [back, sidebar, workspace] = await opacity();
          if (back || left !== 255 || right !== 255 || sidebar >= workspace || workspace > 205) {
            throw Error('Transparency did not reveal the backdrop through both surfaces.');
          }
          if (await run("localStorage.getItem('vl.glassLevel')") !== '100') throw Error('Glass level was not saved.');
          await setLevel(originalLevel);
        }
        for (const name of ['light', 'dark', 'night', 'system']) {
          await chooseTheme(name);
          if (!await run(checked) || await run("localStorage.getItem('vl.glass')") !== 'on') throw Error('Theme lost the glass preference.');
          if (await run("document.querySelector('.sidebar').scrollWidth > document.querySelector('.sidebar').clientWidth")) throw Error('Sidebar overflow.');
          if (name === 'light' || name === 'dark') await capture('glass-' + name);
        }
        await toggle();
        await waitFor("!document.documentElement.dataset.glass && localStorage.getItem('vl.glass') === 'off'", 'Solid theme did not return.');
        return material + ', four themes and solid restored';
      } finally {
        await chooseTheme(original);
        if (await run("!!document.querySelector('.glass-level input')")) await setLevel(originalLevel);
        if (await run(checked) !== (preference === 'on')) await toggle();
        for (const [key, value] of [['vl.appearance', theme], ['vl.glass', preference], ['vl.glassLevel', storedLevel]]) {
          await run(value === null ? 'localStorage.removeItem(' + JSON.stringify(key) + ')' :
            'localStorage.setItem(' + JSON.stringify(key) + ',' + JSON.stringify(value) + ')');
        }
      }
    });
    if (v.name === 'library') await check('skill creation sources', async () => {
      // A library containing only recordings or projects opens on that collection.
      if (!await run("!!document.querySelector('.create-skill')")) {
        await run("document.querySelector('#library-collection-tab-workflows').click()");
        await waitFor("!!document.querySelector('.create-skill')", 'No way to create a skill in Workflows.');
      }
      await run("document.querySelector('.create-skill').click()");
      try {
        await waitFor("document.querySelectorAll('.skill-create button').length >= 3", 'Missing capture sources.');
        await capture('create-skill');
        return 'Record, import and link available';
      } finally { await dismissPreview(); }
    });
    if (v.name === 'record-link') await check('silent playback visible before start', async () => {
      await waitFor("document.querySelector('.capture-start')?.innerText.includes('Record silently')", 'Missing silent playback control.');
      return 'shown at start';
    });
    if (v.name === 'diagnostics') await check('diagnostics preview and local export control', async () => {
      await run("document.querySelector('.diagnostic-actions button').click()");
      await waitFor("!!document.querySelector('.diagnostic-preview')", 'No preview.');
      const content = await run("document.querySelector('.diagnostic-preview').textContent");
      const report = JSON.parse(String(content));
      if (!report.build?.electron || !report.events?.length || String(content).includes(opts.outDir)) throw new Error('Invalid diagnostic report');
      if (report.detail !== 'sanitized' || report.build.arch || report.events.some((row: { at?: string }) => row.at)) throw new Error('Default preview exposed device details.');
      const change = "document.querySelector('.diagnostic-options [role=switch]').click()";
      await run(change);
      await waitFor("document.querySelector('.diagnostic-preview')?.textContent.includes('\\\"detailed\\\"')", 'No detailed preview.');
      const detailed = JSON.parse(String(await run("document.querySelector('.diagnostic-preview').textContent")));
      if (!detailed.build.arch || !detailed.events[0].at) throw new Error('Detailed preview lacks system information.');
      await run(change);
      await waitFor("document.querySelector('.diagnostic-preview')?.textContent.includes('\\\"sanitized\\\"')", 'Default preview was not restored.');
      if (await run("document.querySelector('.diagnostic-preview').textContent.includes('fingerprint')")) throw new Error('Stale detailed report.');
      return 'sanitized by default, detailed by choice, switching back removes device details';
    });
    if (v.name === 'import') await check('return from engine settings keeps the import draft', async () => {
      await waitFor("!!document.querySelector('.import-review .dest-line > span > button')", 'No way to check the engine from Import.');
      await run("document.querySelector('#imp-title').closest('details').querySelector('summary').click()");
      await waitFor("document.querySelector('#imp-title').checkVisibility()", 'The import title field did not open.');
      await run("document.querySelector('#imp-title').value = 'Example task'; document.querySelector('#imp-title').dispatchEvent(new Event('input', { bubbles: true }))");
      await run("document.querySelector('.import-review .dest-line > span > button').click()");
      await waitFor("!!document.querySelector('.settings-body') && !!document.querySelector('main .crumbs button')", 'No way back from Settings.');
      await run("document.querySelector('main .crumbs button').click()");
      await waitFor("document.querySelector('#imp-title')?.value === 'Example task'", 'The import title was lost.');
      await waitFor("document.querySelector('#imp-title').closest('details').querySelector('summary').innerText.includes('Example task')", 'The saved title is missing from the details summary.');
      if (await run("document.querySelector('.consent input').checked || !document.querySelector('.import-review .start-btn').disabled")) throw new Error('Import enabled without consent.');
      await run("document.querySelector('#imp-title').value = ''; document.querySelector('#imp-title').dispatchEvent(new Event('input', {bubbles:true}))");
      return 'Title preserved, import still requires consent';
    });
    if (v.name === 'speech') await check('speech settings', async () => {
      await waitFor("document.querySelectorAll('.speech-choices .model').length === 3", 'The speech model choices did not load.');
      await run("document.querySelector('.speech-card').scrollIntoView({block:'start'})");
      await wait(300);
      const text = await run("document.querySelector('.speech-card').innerText");
      if (!text.includes('Cohere Transcribe 2 Nano') || !text.includes('Custom speech server')) throw new Error('Missing speech settings.');
      return 'Three on-device recognizers and a custom server option';
    });
    if (v.name === 'teleprompter') await check('floating teleprompter', async () => {
      await opts.api.teleprompterPlacement('camera');
      const script = 'Today I’ll show how we review a refund. Start by comparing the receipt references.\n\nIf the references differ, pause and ask the duty lead.';
      await run("const field=document.querySelector('#prompter-text'); field.value=" + JSON.stringify(script) + "; field.dispatchEvent(new Event('input',{bubbles:true}));");
      await waitFor("!document.querySelector('.prompter-settings .btn-primary').disabled", 'A valid script did not enable the reader.');
      await run("document.querySelector('.prompter-settings .btn-primary').click()");
      const findReader = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/teleprompter.html'));
      const until = Date.now() + 5000;
      try {
        while (!findReader() || !await findReader()!.webContents.executeJavaScript("document.querySelector('#reading')?.textContent?.startsWith('Today')")) {
          if (Date.now() >= until) throw new Error('The detached reader could not display the script.');
          await wait(50);
        }
        const reader = findReader()!;
        const read = (s: string) => reader.webContents.executeJavaScript(s);
        if (!reader.isAlwaysOnTop() || !await read("!window.vl && !!window.vlPrompter")) throw new Error('The reader lacks its isolated floating window.');
        const ownerDisplay = screen.getDisplayMatching(win.getBounds());
        const cameraDisplay = screen.getAllDisplays().find(d => d.internal) ?? ownerDisplay;
        const docked = reader.getBounds();
        const atEdge = process.platform === 'darwin' && cameraDisplay.internal;
        const top = atEdge ? cameraDisplay.bounds.y : cameraDisplay.workArea.y;
        if (Math.abs(docked.x + docked.width / 2 - cameraDisplay.bounds.x - cameraDisplay.bounds.width / 2) > 1 ||
            docked.y !== top) throw new Error('Camera placement missed its display: ' + JSON.stringify({ docked, cameraDisplay }));
        const readingTop = await read("document.querySelector('#reading').getBoundingClientRect().top");
        if (readingTop + docked.y !== cameraDisplay.workArea.y) throw new Error('The script does not start beneath the camera housing.');
        if (atEdge && reader.hasShadow()) throw new Error('Docked reader has a detached window shadow.');
        // The hidden compositor can still hold the empty frame after the DOM receives the script.
        await read("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
        await wait(120);
        const image = await reader.webContents.capturePage();
        if (atEdge) {
          // Electron exposes the Retina frame as a bitmap. Check the leftmost and rightmost pixels in the top row.
          const bitmap = image.toBitmap({ scaleFactor: 1 });
          const scaled = image.getSize(1);
          for (const offset of [0, (scaled.width - 1) * 4]) {
            if (!bitmap.subarray(offset, offset + 4).equals(Buffer.from([0, 0, 0, 255]))) throw new Error('A top corner breaks the black camera edge.');
          }
        }
        await writeFile(join(opts.outDir, 'reading-window.png'), image.toPNG());
        await read("document.querySelector('#reading').click()");
        if (await read("document.querySelector('#position').textContent") !== 'Section 2 of 2') throw new Error('Click did not advance the section.');
        await read("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}))");
        if (await read("document.querySelector('#position').textContent") !== 'Section 1 of 2') throw new Error('The previous-section key did not work.');
        await read("document.querySelector('#placement').click()");
        await waitFor("document.querySelector('#prompter-placement').value === 'desktop'", 'The editor did not follow the reader placement switch.');
        const custom = { x: ownerDisplay.workArea.x + 70, y: ownerDisplay.workArea.y + 96, width: 480, height: 210 };
        reader.setBounds(custom);
        await wait(100);
        await run("const pos = document.querySelector('#prompter-placement'); pos.value='camera'; pos.dispatchEvent(new Event('change',{bubbles:true}))");
        await waitFor("document.querySelector('#prompter-placement').value === 'camera'", 'The editor did not pin the reader.');
        await wait(120);
        if (JSON.stringify(reader.getBounds()) !== JSON.stringify(docked) ||
            await read("document.body.dataset.placement") !== 'camera') throw new Error('The same reader did not return below the camera.');
        await opts.api.teleprompterPlacement('desktop');
        if (JSON.stringify(reader.getBounds()) !== JSON.stringify(custom)) throw new Error('Switching back lost the chosen desktop position: ' + JSON.stringify(reader.getBounds()));
        reader.webContents.send('prompter:next');
        await wait(70);
        if (await read("document.querySelector('#position').textContent") !== 'Section 2 of 2') throw new Error('The meeting-shortcut message did not advance.');
        await opts.api.openTeleprompter({ text: 'One.\n\nTwo.', mode: 'paced', wpm: 300, meetingShortcut: false });
        await wait(100);
        if (findReader() !== reader || !await read("!document.querySelector('#play').hidden && document.querySelector('#play').textContent === 'Play'")) throw new Error('The paced reader did not open paused.');
        await read("document.querySelector('#play').click()");
        const end = Date.now() + 4500;
        while (await read("document.querySelector('#play').textContent") !== 'Replay') {
          if (Date.now() >= end) throw new Error('Automatic pacing did not reach the final section.');
          await wait(50);
        }
        await read("document.querySelector('#close').click()");
        await wait(150);
        if (findReader()) throw new Error('Close did not dismiss the reader.');
        await opts.api.openTeleprompter({ text: 'Reopen.', mode: 'sections', wpm: 140, meetingShortcut: false });
        if (JSON.stringify(findReader()?.getBounds()) !== JSON.stringify(custom)) throw new Error('Reopening lost desktop placement.');
        await opts.api.teleprompterPlacement('camera');
        return 'Verified camera placement at y=' + docked.y + ', script starts at screen y=' + (readingTop + docked.y) + ', desktop placement, section controls and paced playback.';
      } finally { findReader()?.destroy(); }
    });
    if (v.name === 'policy') await check('offline user guide opens from the policy notice', async () => {
      const button = "document.querySelector('.policy-notice button')";
      await waitFor(button, 'The policy notice did not display the guide.');
      await run(button + '.click()');
      const viewer = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/Lrny-User-Guide.pdf'));
      const deadline = Date.now() + 8000;
      let rendered = false;
      try {
        while (Date.now() < deadline) {
          const wc = viewer()?.webContents;
          if (wc && !wc.isLoading() && await wc.executeJavaScript("!window.vl && (document.contentType === 'application/pdf' || !!document.querySelector('embed[type=\"application/pdf\"]') || !!document.querySelector('embed[type=\"application/x-google-chrome-pdf\"]'))").catch(() => false)) {
            rendered = true;
            break;
          }
          await wait(100);
        }
        if (!rendered) throw new Error('The local PDF viewer did not load the bundled guide.');
        const first = viewer();
        await run("document.querySelector('.sidebar-guide').click()");
        await wait(120);
        if (viewer() !== first || BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/Lrny-User-Guide.pdf')).length !== 1) throw new Error('The sidebar did not reuse the guide window.');
        return 'Policy notice and sidebar opened the shipped PDF in one isolated viewer.';
      } finally { viewer()?.destroy(); }
    });
    if (v.name === 'workflow-access') await check('service access expands to linked workflow steps', async () => {
      await waitFor("!!document.querySelector('.access-services details')", 'The workflow has no service access view.');
      await run("document.querySelector('.access-services details').open=true;document.querySelector('.access-panel').scrollIntoView({block:'start'})");
      const count = await run("document.querySelectorAll('.access-services details[open] li .k-link').length");
      if (!count) throw new Error('No access requirements were linked to steps.');
      return count + ' linked steps in the first group';
    });
    if (v.name === 'approved-skill') await check('approved skill destinations', async () => {
      await waitFor("!!document.querySelector('.preview-skill:enabled') && !!document.querySelector('.agents button')", 'Missing approved skill actions.');
      return 'Preview and agent destinations available';
    });
    if (v.name === 'workflow' && await win.webContents.executeJavaScript("!!document.querySelector('.g-node[role=button]')")) {
      await check('workflow graph keyboard selection', async () => {
        const id = await win.webContents.executeJavaScript(`(() => {
          const node = document.querySelector('.g-node.is-decision') || document.querySelector('.g-node[role=button]');
          node.focus();
          if (document.activeElement !== node) throw Error('Graph node did not receive keyboard focus.');
          node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          return node.dataset.node;
        })()`);
        await wait(100);
        const selected = await win.webContents.executeJavaScript("document.querySelector('.g-node[aria-pressed=true]')?.dataset.node");
        if (id !== selected) throw new Error('The focused step did not open.');
        return 'Focused a graph node and opened its details with Enter';
      });
      await check('skill checks reflect the saved map and gate draft comparisons', async () => {
        const { workflow } = await opts.api.getWorkflow(firstWorkflow!);
        const checks = checkSkillPaths(workflow);
        await run("document.querySelector('.check-skill').click()");
        try {
          await waitFor("!!document.querySelector('.skill-test')", 'No test dialog.');
          const count = await run("document.querySelectorAll('.test-route').length");
          if (count !== checks.paths.length) throw Error('Displayed path count differs from saved workflow.');
          await capture('test-skill');
          await run("document.querySelector('.skill-test [data-tab=compare]').click()");
          await waitFor("!!document.querySelector('.skill-test [data-tab=compare][aria-selected=true]')", 'No comparison tab.');
          const allowed = workflow.status === 'approved' && !checks.incomplete;
          if (allowed !== await run("!!document.querySelector('#case-input')")) throw Error('Wrong comparison availability.');
          return count + ' paths, comparison ' + (allowed ? 'available' : 'held for review');
        } finally { await dismissPreview(); }
      });
      await check('skill preview shows the saved instructions', async () => {
        const original = await opts.api.getWorkflow(firstWorkflow!);
        await run("document.querySelector('.preview-skill').click()");
        try {
          await waitFor("!!document.querySelector('.skill-preview')", 'No skill preview.');
          await capture('skill-preview');
          await run("document.querySelector('.skill-preview [data-tab=file]').click()");
          await waitFor("!!document.querySelector('.skill-preview pre')", 'Missing instruction file.');
          if (await run("document.querySelector('.skill-preview pre').textContent") !== original.skillMarkdown) throw Error('Skill contents differ.');
          if (original.workflow.status === 'draft' && await run("!!document.querySelector('.skill-preview .agent-btn, .agents .agent-btn[aria-pressed=false]')")) throw Error('Draft offered an install.');
          return 'Saved SKILL.md matched the preview';
        } finally { await dismissPreview(); }
      });
      if (await run("!!document.querySelector('.trace-start:enabled')")) await check('non-executing path preview and branch navigation', async () => {
        const before = (await opts.api.getWorkflow(firstWorkflow!)).workflow;
        const original = await run("document.querySelector('.appearance select').value");
        const size = win.getSize();
        try {
          await run("document.querySelector('.map-expand').click()");
          await waitFor("!!document.querySelector('.is-map-only')", 'Map did not expand.');
          const zoom = await run("document.querySelector('.graph-zoom-value').textContent");
          await run("document.querySelector('.graph-zoom [aria-label=\"Zoom in\"]').click()");
          await waitFor("document.querySelector('.graph-zoom-value').textContent !== " + JSON.stringify(zoom), 'Zoom did not change.');
          await run("document.querySelector('.graph-zoom-value').click()");
          await capture('expanded-map');
          await run("document.querySelector('.map-expand').click()");
          await waitFor("!document.querySelector('.is-map-only')", 'Details did not return.');
          await run("document.querySelector('.trace-start').click()");
          await waitFor("!!document.querySelector('.trace-exit')", 'Preview failed to start.');
          let count = 0;
          while (count++ < 12 && await run("!!document.querySelector('.trace-next')")) {
            await run("document.querySelector('.map-bar').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
            await wait(65);
          }
          await wait(450);
          const branch = await run("!!document.querySelector('.path-options button') && !!document.querySelector('.g-node.is-selected.is-decision')");
          const current = () => run("document.querySelector('.g-node.is-selected')?.dataset.node");
          const id = await current();
          if (!id) throw Error('No current node.');
          if (await run("!!document.querySelector('.wf-tabs-pane input, .wf-tabs-pane textarea, .wf-tabs-pane .step-actions, .wf-tabs-pane .btn-danger-quiet')")) throw Error('Preview exposed editing controls.');
          for (const theme of ['dark','night','light']) {
            await chooseTheme(theme);
            if (await run("document.documentElement.dataset.appearance") !== theme) throw Error('The appearance control did not switch themes.');
            if (await run("getComputedStyle(document.documentElement).colorScheme") !== (theme === 'light' ? 'light' : 'dark')) throw Error('Unexpected active color scheme.');
            if (await run("localStorage.getItem('vl.appearance')") !== theme) throw Error('The theme was not saved.');
            await capture('trace-' + theme);
          }
          if (branch) {
            await run("document.querySelector('.path-options button').click()");
            await wait(160);
            if (await current() === id) throw Error('The branch did not advance.');
            await run("document.querySelector('.trace-back').click()");
            await wait(150);
            if (await current() !== id) throw Error('Back did not restore the choice.');
            const label = await run("document.querySelectorAll('.g-edge-label.is-choice').length");
            if (label > 1) {
              await run("document.querySelectorAll('.g-edge-label.is-choice')[1].dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
              await wait(180);
              if (await current() === id) throw Error('Keyboard branch selection failed.');
              await capture('path-step');
              await run("document.querySelector('.trace-back').click()");
              await wait(160);
            }
          }
          win.setSize(960, 640);
          await waitFor("innerWidth <= 980", 'The compact workflow layout did not open.');
          await capture('trace-compact');
          if (await run("document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth + 1")) throw Error('Workflow overflowed the compact window.');
          const after = (await opts.api.getWorkflow(firstWorkflow!)).workflow;
          if (before.version !== after.version || before.status !== after.status) throw Error('Preview changed the workflow.');
          return branch ? 'Followed a branch and returned to its decision without editing' : 'Walked the path without editing';
        } finally {
          win.setSize(size[0]!, size[1]!);
          await chooseTheme(original);
          await run("document.querySelector('.trace-exit')?.click()");
          await wait(400);
        }
      });
    }
    if (v.name === 'fact-source' && citedFact) {
      const source = citedFact;
      await check('fact source opens at its recorded time', async () => {
        await run("document.getElementById(" + JSON.stringify('project-fact-' + source.id) + ")?.querySelector('.kb-source-button')?.click()");
        await waitFor("!!document.querySelector('.kb-evidence-detail figure:not([hidden]) video[controls]')", 'The original recording did not load at the cited moment.');
        const current = await run("document.querySelector('.kb-evidence-detail video').currentTime");
        if (Math.abs(current - source.time) >= 0.25) throw new Error('The player opened at a different time.');
        const quote = await run("document.querySelector('.kb-evidence-detail blockquote')?.textContent");
        if (source.quote && !quote?.includes(source.quote)) throw new Error('The displayed quote differs from the saved source.');
        return 'Opened local source at ' + current + ' seconds';
      });
    }
    if (v.name === 'meeting-outcomes' && firstMeeting) {
      await check('private meeting review', async () => {
        const title = await win.webContents.executeJavaScript("document.querySelector('main h1')?.textContent");
        if (title !== firstMeeting.title) throw new Error('The meeting did not open through the desktop bridge.');
        const meeting = await opts.api.getMeeting(firstMeeting.id);
        const pending = meeting.items.filter(item => !item.savedTo && !meeting.setAside?.includes(item.id));
        const reusable = await run("document.querySelectorAll('main .card .outcome-row').length");
        const actions = await run("document.querySelectorAll('.meeting-private-actions .outcome-row').length");
        if (actions !== pending.filter(item => item.kind === 'action').length || reusable + actions !== pending.length) throw new Error('The private and project review counts do not match the meeting.');
        return reusable + ' project outcomes and ' + actions + ' meeting-only actions';
      });
    }
    if (v.name === 'project-file' && publishedProject) {
      const slug = publishedProject;
      const detail = await opts.api.getProject(slug);
      const starters = detail.agentFolders.flatMap(link => workspaceStarters(link, slug, detail.workflows)
        .map(root => ({ link, choice: root.choices[0]! })));
      if (starters.length) await check('linked skills match the desktop prompt without touching the clipboard', async () => {
        await waitFor("!!document.querySelector('.af-start code')", 'No workspace prompt available.');
        for (const { link, choice } of starters) {
          const args = JSON.stringify([slug, link.path, choice.workflow ?? choice.knowledge, link.syncedAt]);
          const actual = await run('window.vl.workspaceStarter(...' + args + ')');
          if (actual !== workspaceStarterPrompt(choice)) throw Error('The desktop prompt differs from the selected workspace copy.');
        }
        return starters.length + ' destinations checked through the desktop bridge';
      });
      await check('approved project file preview', async () => {
        const expected = await opts.api.previewKnowledgePack(slug, false, false);
        await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('main button')).find(b => b.textContent.trim() === 'Preview file…')?.click()");
        await waitFor("!!document.querySelector('[role=dialog] .meeting-preview')", 'Project file preview did not open.');
        const displayed = await win.webContents.executeJavaScript("document.querySelector('[role=dialog] .meeting-preview').textContent");
        const checked = await win.webContents.executeJavaScript("document.querySelectorAll('[role=dialog] input[type=checkbox]:checked').length");
        if (displayed !== expected.text || checked !== 0) throw new Error('Displayed export or default privacy options differ.');
        return expected.counts.facts + ' approved facts, ' + expected.counts.workflows + ' workflows and ' + expected.counts.handoffs + ' meeting handoffs';
      });
    }
    if (v.name === 'agents') {
      await check('terminal installer in Settings', async () => {
        const found = await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('main button')).some(el => el.textContent?.trim() === 'Install command-line tool')");
        if (!found) throw new Error('Terminal installer button is missing.');
        return 'Install action available';
      });
    }
    if (v.name === 'recording' && firstRecording) {
      const recording = await opts.api.getRecording(firstRecording);
      if (recording.speakers.total) await check('recording speaker filter reads the full transcript', async () => {
        const firstSix = recording.speakers.groups.slice(0, 6);
        const group = firstSix.filter(g => g.kind !== 'unlabelled').at(-1);
        const expected = await opts.api.getRecordingPassages(recording.session.id, group?.key ?? null, 0);
        if (!expected.rows.length || expected.total !== (group?.passages ?? recording.speakers.total)) throw new Error('Passage and summary counts disagree.');
        await run(group ? "document.querySelectorAll('.speaker-filter')[" + firstSix.indexOf(group) + "].click()" : "document.querySelector('.speakers-toggle').click()");
        await waitFor("document.querySelector('.speaker-passages .transcript p')?.textContent === " + JSON.stringify(expected.rows[0]!.text), 'The speaker’s first passage was not shown.');
        await run("document.querySelector('.speakers-card').scrollIntoView({block:'start'})");
        return expected.total + ' passages for ' + (group?.label ?? 'all sources');
      });
      await check('recording details editor', async () => {
        const expected = await win.webContents.executeJavaScript("document.querySelector('main h1')?.textContent");
        await win.webContents.executeJavaScript("document.querySelector('.recording-edit')?.click()");
        await wait(160);
        try {
          const title = await win.webContents.executeJavaScript("document.querySelector('#edit-recording-title')?.value");
          if (!expected || expected !== title) throw new Error('The editor did not open with the saved title.');
          const file = join(opts.outDir, 'recording-edit.png');
          await writeFile(file, (await win.webContents.capturePage()).toPNG());
          shots.push(file);
          return 'Title, about and project available';
        } finally {
          await win.webContents.executeJavaScript("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
          await wait(160);
        }
      });
    }
    if (v.name.startsWith('review-')) {
      await check('dialog ' + v.name, async () => {
        const count = await win.webContents.executeJavaScript("document.querySelector('.flow[role=dialog] .flow-count')?.textContent");
        if (!count) throw new Error('The review dialog did not open.');
        return count;
      });
    }
    const img = await win.webContents.capturePage();
    const file = join(opts.outDir, `${v.name}.png`);
    await writeFile(file, img.toPNG());
    shots.push(file);
    checks.push({ name: `screenshot ${v.name}`, ok: !img.isEmpty(), detail: `${img.getSize().width}×${img.getSize().height}` });
  }
  if (opts.pill) {
    await check('recording pill', async () => {
      const state: HudState = { kind: 'link', elapsedSec: 754, markers: 2, silent: true, media: { positionSec: 754, durationSec: 2710, paused: false }, playerVisible: false, warning: null };
      const { image, actions } = await opts.pill!(state);
      if (image.isEmpty()) throw new Error('The pill drew nothing.');
      const file = join(opts.outDir, 'pill.png');
      await writeFile(file, image.toPNG());
      shots.push(file);
      // Silent → its sound button asks to listen; then marker, then stop.
      if (actions.join(',') !== 'listen,marker,stop') throw new Error(`Its buttons asked for “${actions.join(', ') || 'nothing'}”, not listen, marker, stop.`);
      return `${image.getSize().width}×${image.getSize().height}; its buttons ask for ${actions.join(', ')}`;
    });
  }
  checks.push({ name: 'renderer console', ok: consoleErrors.length === 0, detail: consoleErrors.slice(0, 5).join(' | ') || 'no errors' });
  const ok = checks.every((c) => c.ok || c.name === 'engines' || c.name === 'speech models' || c.name === 'permissions');
  await writeFile(join(opts.outDir, 'report.json'), JSON.stringify({ ok, checks, screenshots: shots }, null, 2));
  for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`);
  console.log(`Screenshots: ${opts.outDir}`);
  return ok ? 0 : 1;
}
