// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Electron main process: windows, IPC (the window.vl bridge), tray and global shortcuts, live recording (a screen or
// window, or a link in the player), processing via the CLI, background work, the vl-file:// protocol, and headless
// modes: --cli (terminal commands), --mcp-stdio (MCP server), --self-check and, in development builds, --live-check.
import { saveIntake } from '../core/learning-store.ts';
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, session, shell, Tray, desktopCapturer } from 'electron';

import { startHealth, recordHealth, jobFor, trackCapture, trackProcessing, previewDiagnostics, saveDiagnostics } from './health.ts';
import { mkdir } from 'node:fs/promises';
import { release, userInfo } from 'node:os';
import { join } from 'node:path';
import { videoExtensions, transcriptExtensions } from '../shared/import-formats.ts';
import { windowGlass } from '../shared/glass.ts';
import { speechReadiness } from '../shared/speech.ts';
import { listSpeechModels } from '../core/asr/models.ts';
import { ensureModel } from '../core/asr/download.ts';
import { setupSnippets, writeLibraryIndex } from '../core/export/index-files.ts';
import { writeFileAtomic } from '../core/util/fs.ts';
import { assertKnowledgeFileCurrent } from '../core/project-knowledge-file.ts';
import { questionChecks, proposeProjectAnswer } from './question-review.ts';
import { exportQuestions } from '../core/export/question-pack.ts';
import { meetingApi } from './meetings.ts';
import { importVideo } from '../core/import.ts';
import { claudeCodeDisclosure } from '../core/llm/destination.ts';
import { readSession, recordingDir } from '../core/library.ts';
import { failureCategory } from '../core/diagnostics.ts';
import { dataDir, lib, modelsDir } from '../core/paths.ts';
import type { ProviderId, Settings } from '../core/schemas.ts';
import { assertLocalOnly, libraryFrom, loadSettings, saveSettings } from '../core/settings.ts';
import { finishInterruptedRecordings } from '../core/timeline.ts';
import type { InboxItem } from '../core/inbox.ts';
import { readSearchIndex } from './search-index.ts';
import { Teleprompter } from './teleprompter.ts';
import { openUserGuide } from './user-guide.ts';
import { inboxMenu } from './inbox-menu.ts';
import { routeHash, type Route } from '../shared/routes.ts';
import { readLibraryInbox, readyCounts, readyMessage } from '../core/ready.ts';
import type { ImportOptions, RecordingState, SpeechModelInfo, StartRecordingOptions, VLApi, VLEvents } from '../shared/api.ts';
import { hudStateFrom } from '../shared/hud.ts';
import { Background } from './background.ts';
import { startInputCapture } from './input-session.ts';
import { engineStatuses, signIn, testEngine } from './engines.ts';
import { keyEnv, setApiKey } from './keychain.ts';
import { launchMode } from './launch-mode.ts';
import { withWorkflowWrite } from '../core/workflow-write.ts';
import { LibraryWrites } from './library-writes.ts';
import { installCliLauncher } from './cli-launcher.ts';
import { saveRecordingDetails } from './recording-metadata.ts';
import type { RecordingDetails } from '../core/recording-details.ts';
import { handleFileScheme, LibraryService, registerFileScheme } from './library-service.ts';
import { hudFiles, RecordingHud } from './hud.ts';
import { LinkPlayer } from './link-player.ts';
import { linkCapturePlan } from './link-recording.ts';
import { fixPermission, getPermissions } from './permissions.ts';
import { ProcessManager } from './processing.ts';
import { recorderFiles, RecordingController } from './recording.ts';
import { closeAllTaps, sweepLeftoverTaps, tapsSupported } from './capture/audio-tap-mac.ts';

const DIST = __dirname;
const argv = process.argv;
declare const __DEV__: boolean;
const mode = launchMode(argv, Boolean(process.defaultApp), __DEV__);
const SELF_CHECK = mode.kind === 'self-check';
const LIVE_CHECK = __DEV__ && mode.kind === 'live-check';
const HEADLESS = SELF_CHECK || LIVE_CHECK;

// Electron 44 chooses its OS encryption identity during startup. Keep existing keys and cookies readable.
app.setName('VisualLearner');
const profile = dataDir();
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.prependOnceListener('will-finish-launching', () => app.setName('Lrny'));

if (mode.kind === 'cli') {
  // CLI commands use the caller's environment and saved settings. Never decrypt the app's stored keys here.
  app.dock?.hide();
  void app.whenReady().then(async () => {
    const { runCli, flushCliOutput } = await import('../cli/main.ts');
    const code = await runCli(mode.args, { appPath: app.getAppPath(), packaged: app.isPackaged });
    await flushCliOutput();
    app.exit(code);
  }).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    app.exit(1);
  });
} else if (mode.kind === 'mcp') {
  // The packaged app doubles as the library's MCP server: no windows, protocol on stdout only.
  app.dock?.hide();
  void app.whenReady().then(async () => {
    const settings = await loadSettings();
    const { runMcpServer } = await import('../mcp/server.ts');
    await runMcpServer({ library: libraryFrom(settings) });
    app.quit(); // the client disconnected
  });
} else if (!HEADLESS && !app.requestSingleInstanceLock()) {
  // Another copy is running: it shows its window (second-instance below). This one must start nothing at all, since
  // quit() is asynchronous and main() would otherwise sweep audio taps and touch a live recording.
  app.quit();
} else {
  registerFileScheme();
  // No web view can be attached anywhere, and a window that sets no handler of its own opens no others.
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  void app.whenReady().then(main);
}

let settings: Settings;
let mainWindow: BrowserWindow | null = null;
let applyGlass: ReturnType<typeof windowGlass> | undefined;
let tray: Tray | null = null;
let trayInbox: InboxItem[] | null = null;
const downloads = new Map<string, { info: SpeechModelInfo; controller: AbortController }>();

/** Events go to the app's own window only: never to the player's pages or the recorder. */
function broadcast<K extends keyof VLEvents>(event: K, payload: VLEvents[K]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(`vl-event:${event}`, payload);
}

const getLibrary = () => libraryFrom(settings);

async function main(): Promise<void> {
  // macOS checks spelling with its own dictionaries. Elsewhere Chromium would download them from Google's servers, a
  // request nobody asked for (SECURITY.md promises none), so spelling isn't checked there.
  if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerEnabled(false);
  settings = await loadSettings();
  startHealth(getLibrary, __filename);
  try {
    await mkdir(lib.recordings(getLibrary()), { recursive: true });
    for (const recovered of await finishInterruptedRecordings(getLibrary())) {
      const saved = await readSession(recovered.dir);
      recordHealth({event:'recovery', job:jobFor(recovered.id), phase:recovered.status === 'failed' ? 'failed' : 'done',
        track:saved.media.hasAudio, audio:saved.audioCheck ?? 'unverified'});
    }
  } catch { recordHealth({event:'failure', reason:'library'}); }
  handleFileScheme(getLibrary);

  const teleprompter = new Teleprompter(DIST, HEADLESS, mode => broadcast('prompter-placement', mode));
  const background = new Background({ onNotificationClick: showRoute });
  const titleOf = async (id: string) => (await readSession(recordingDir(getLibrary(), id)).catch(() => null))?.title ?? 'The recording';
  const processes = new ProcessManager(
    { script: join(DIST, 'cli.cjs') },
    (s) => {
      trackProcessing(s);
      background.set(`process:${s.recordingId}`, s.running ? 'processing' : null);
      broadcast('process-progress', structuredClone(s));
    },
    (id, ok, workflows) => {
      broadcast('library-changed', { reason: 'processed' });
      if (ok) library.syncLinked();
      void titleOf(id).then((title) => {
        const recordingRoute: Route = { view: 'recording', id };
        if (!ok) return background.notify('Processing stopped', 'Open the recording to retry or review diagnostics.', recordingRoute);
        // What is ready and what waits for the person: workflows, notes, owner questions, facts to review.
        void readyCounts(getLibrary(), id, workflows).then(
          (c) => {
            const m = readyMessage(c);
            const next = c.inbox.find((item) => item.route.view === 'workflow' && workflows.includes(item.route.slug))
              ?? c.inbox.find((item) => item.route.view === 'project' && item.route.slug === c.projectSlug);
            background.notify(m.title, m.body, next?.route ?? recordingRoute);
          },
          () => background.notify('Processing finished', `“${title}” is ready.`, recordingRoute),
        );
      });
    },
  );
  processes.currentSettings = () => settings;
  /** Folders the person chose in the folder dialog during this run of the app. */
  const pickedFolders = new Set<string>();
  const writes = new LibraryWrites();
  const editWorkflow = <T>(slug: string, edit: () => Promise<T>) => {
    const root = getLibrary();
    return writes.run(join(root, slug), () => {
      if (getLibrary() !== root) throw new Error('Your library folder changed. Open the workflow in the current library.');
      return withWorkflowWrite(root, slug, edit);
    });
  };
  const startRecordingProcess = (id: string, dir: string, root: string, rebuild = false) =>
    writes.run(dir, () => processes.start(id, dir, root, settings, rebuild));

  // Keep a recording available even on a new installation. Downloads and later processing are explicit.
  const processAfterSave = async (id: string, dir: string, root: string, notify: boolean, chosen: Settings) => {
    const route = { view: 'recording', id } as const;
    try {
      const saved = await readSession(dir);
      const routing = (s: Settings) => JSON.stringify([s.engines, s.localOnly, s.speechModel, s.speechServer]);
      if (root !== getLibrary() || routing(chosen) !== routing(settings)) throw new Error('Settings changed');
      assertLocalOnly(settings, Object.values(settings.engines));
      if (!saved.transcript && saved.media.hasAudio &&
          !speechReadiness(settings, listSpeechModels(modelsDir(), undefined, true)).ready) {
        recordHealth({ event:'deferred', reason:'model', job:jobFor(id) });
        if (notify) background.notify('Recording saved', 'Open the recording to set up transcription and process it.', route);
        return;
      }
      await startRecordingProcess(id, dir, root);
      if (notify) background.notify('Recording saved', 'Open the recording to follow processing.', route);
    } catch {
      recordHealth({ event:'deferred', reason:'configuration', job:jobFor(id) });
      if (notify) background.notify('Processing on hold', 'Check your engines and library, then open the recording to process it.', route);
    }
  };

  const saveDetails = (id: string, fields: Partial<RecordingDetails>, expected?: RecordingDetails, linkOnly = false) => {
    const root = getLibrary();
    const dir = recordingDir(root, id);
    return writes.run(dir, async () => {
      if (getLibrary() !== root) throw new Error('The library folder changed. Open the recording in the current library.');
      const result = await saveRecordingDetails(root, id, fields, expected, () => processes.isRunning(id), linkOnly);
      if (result.projectChanged) library.syncLinked(root);
      if (result.changed) broadcast('library-changed', { reason: 'recording-details' });
      if (result.merge) {
        try { await processes.start(id, dir, root, settings); }
        catch { throw new Error('The details were saved, but processing could not start. Open the recording and choose Process again.'); }
      }
      return root;
    });
  };
  const library = new LibraryService(getLibrary, processes, () => settings.ownerName?.trim() || userInfo().username || null);
  library.onFoldersSynced = () => broadcast('folders-synced', {});
  const player = new LinkPlayer({
    onChange: (page) => {
      broadcast('link-page', page);
      // The pill and the app show the player's sound switch and whether it is on screen.
      if (recording.state().kind === 'link') updateTray(pushRecordingState(recording.state()));
    },
    isQuitting: () => background.isQuitting(),
  });
  const hud = new RecordingHud({
    files: hudFiles(DIST),
    enabled: () => settings.recordingPill,
    headless: HEADLESS,
    onAction: (action) => {
      if (action === 'stop') void recording.stop();
      else if (action === 'keep') recording.keepRecording(recording.state().id);
      else if (action === 'marker') recording.addMarker(null);
      else if (action === 'silent' || action === 'listen') player.setSilent(action === 'silent');
      else if (action === 'show-player') player.show();
      else if (action === 'hide-player') player.hide();
      else showView('library');
    },
  });
  const withSound = (s: RecordingState): RecordingState => ({ ...s, silent: s.kind === 'link' ? player.isSilent() : s.silent });
  const recordingState = () => withSound(recording.state());
  const pushRecordingState = (raw: RecordingState) => {
    const s = withSound(raw);
    broadcast('recording-state', s);
    hud.update(hudStateFrom(s, s.kind === 'link' ? player.page() : null));
    return s;
  };
  const files = recorderFiles(DIST);
  let showingIdle = false;
  let captureSettings: Settings | undefined;
  const recording = new RecordingController({
    getLibrary,
    startInput: startInputCapture,
    recorderHtml: files.html,
    recorderPreload: files.preload,
    onState: (raw) => {
      const s = pushRecordingState(raw);
      if (s.active && !captureSettings) captureSettings = settings;
      if (s.idle && !showingIdle) {
        background.notify('Is the meeting over?', s.idle.stopIn !== null
          ? 'No sound or picture changes for 20 minutes. Saving in one minute. Open Lrny to keep recording.'
          : 'No sound or picture changes for 20 minutes. Recording continues until you stop it.', { view: 'record' });
      }
      showingIdle = !!s.idle;
      trackCapture(s);
      processes.setCapturing(s.active);
      background.set('recording', s.active ? 'recording' : null);
      updateTray(s);
    },
    onStopped: (id, dir, reason) => {
      broadcast('library-changed', { reason: 'recorded' });
      void processAfterSave(id, dir, getLibrary(), reason === 'auto', captureSettings ?? settings);
      captureSettings = undefined;
    },
    onFailed: (id, issue) => {
      captureSettings = undefined;
      broadcast('library-changed', { reason: 'recording-failed' });
      background.notify('Check the recording', issue === 'write' ? 'Check disk space and library access.' :
        'Capture stopped before everything could be verified. Open the recording for details.', { view:'recording', id });
    },
  });
  recording.installDisplayMediaHandler();

  let latestSnapshot = 0;
  const snapshot = async () => {
    const request = ++latestSnapshot;
    try {
      const result = await library.snapshot();
      if (tray && request === latestSnapshot) {
        trayInbox = result.inbox;
        updateTray(recording.state());
      }
      const activeJobs = result.recordings.flatMap(r => {
        const p = r.status === 'processing' ? processes.get(r.id) : null;
        return p?.running ? [p] : [];
      });
      return { ...result, activeJobs };
    } catch (error) {
      if (tray && request === latestSnapshot) {
        trayInbox = null;
        updateTray(recording.state());
      }
      throw error;
    }
  };

  const api: Omit<VLApi, 'platform' | 'on' | 'pathForFile'> = {
    ...meetingApi(getLibrary, () => settings, async () => {
      const result = await dialog.showOpenDialog({ title: 'Choose a meeting transcript', properties: ['openFile'], filters: [{ name: 'Timed transcripts', extensions: transcriptExtensions }] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    }, () => broadcast('library-changed', { reason: 'meeting-handoff' })),
    listLibrary: snapshot,
    getSearchIndex: () => readSearchIndex(getLibrary()),
    getRecording: (id) => library.recording(id),
    getRecordingPassages: (id, group, offset) => library.recordingPassages(id, group, offset),
    deleteRecording: async (id) => {
      const root = getLibrary();
      await writes.run(recordingDir(root, id), () => library.removeRecording(id, root));
      library.syncLinked(root);
      broadcast('library-changed', { reason: 'deleted' });
    },
    ...questionChecks(getLibrary, () => settings, cfg => keyEnv([cfg])),
    proposeProjectAnswer: async (project, slug, version, id) => {
      await proposeProjectAnswer(getLibrary(), project, slug, version, id);
      broadcast('library-changed', { reason: 'fact-added' });
    },
    exportQuestions: async request => {
      const root = getLibrary();
      const pick = await dialog.showOpenDialog({ title: 'Save a new question folder for your agent', buttonLabel: 'Save questions here', properties: ['openDirectory', 'createDirectory'] });
      if (pick.canceled || !pick.filePaths[0]) return null;
      if (getLibrary() !== root) throw new Error('Your library changed. Review your selection again.');
      return editWorkflow(request.slug, () => exportQuestions(root, request, pick.filePaths[0]!));
    },
    getWorkflow: (slug) => library.workflow(slug),
    saveWorkflow: async (wf, expectedVersion) => {
      const d = await editWorkflow(wf.slug, () => library.save(wf, expectedVersion));
      broadcast('library-changed', { reason: 'saved' });
      library.syncLinked();
      return d;
    },
    approveWorkflow: async (slug, expectedVersion) => {
      const d = await editWorkflow(slug, () => library.approve(slug, settings.autoInstall, expectedVersion));
      broadcast('library-changed', { reason: 'approved' });
      library.syncLinked();
      return d;
    },
    deleteWorkflow: async (slug) => {
      await editWorkflow(slug, () => library.removeWorkflow(slug));
      broadcast('library-changed', { reason: 'deleted' });
      // Its copies in linked code folders go too.
      library.syncLinked();
    },
    installWorkflow: async (slug, targets) => {
      const r = await editWorkflow(slug, () => library.install(slug, targets));
      broadcast('library-changed', { reason: 'installed' });
      return r;
    },
    uninstallWorkflow: async (slug, targets) => {
      const r = await editWorkflow(slug, () => library.uninstall(slug, targets));
      broadcast('library-changed', { reason: 'uninstalled' });
      return r;
    },
    teleprompterPlacement: mode => teleprompter.placement(mode),
    openTeleprompter: script => teleprompter.open(script, mainWindow),
    openUserGuide: () => openUserGuide(HEADLESS),
    revealPath: async (p) => {
      shell.showItemInFolder(p);
    },
    copyText: async (text) => clipboard.writeText(text),
    getCaptureSources: async () => {
      const screenFix = `Allow ${app.isPackaged ? 'Lrny' : 'Electron'} in System Settings → Privacy & Security → Screen & System Audio Recording. Reopen the app if needed.`;
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: false }).catch(() => {
        throw Object.assign(new Error('Lrny can’t see your screens yet.'), { fix: process.platform === 'darwin' ? screenFix : 'Close other screen-capture apps and press Refresh.' });
      });
      if (!sources.length && process.platform === 'darwin' && getPermissions().screen !== 'granted') throw Object.assign(new Error('Lrny can’t see your screens yet.'), { fix: screenFix });
      return sources
        .filter((s) => !s.name.startsWith('Lrny') && !s.name.startsWith('VisualLearner'))
        .map((s) => ({ id: s.id, name: s.name, kind: s.id.startsWith('screen') ? ('screen' as const) : ('window' as const), displayId: s.display_id || null, thumbnail: s.thumbnail.toDataURL() }));
    },
    getPermissions: async () => getPermissions(),
    fixPermission: (kind) => fixPermission(kind),
    startRecording: async (o: StartRecordingOptions) => {
      try { return await recording.start(o); }
      catch (err) {
        recordHealth({event:'failure', reason:/isolat|app audio/i.test(String(err)) ? 'isolation' : failureCategory(String(err))});
        throw err;
      }
    },
    stopRecording: () => recording.stop(),
    keepRecording: async id => recording.keepRecording(id),
    addMarker: async (label) => recording.addMarker(label),
    getRecordingState: async () => recordingState(),
    openLink: async (url) => {
      if (recording.state().kind === 'link') throw new Error('Stop the current recording before opening another page.');
      return player.open(url);
    },
    getLinkPage: async () => player.page(),
    linkPlayer: async (action) => {
      if (['close', 'back', 'reload'].includes(action) && recording.state().kind === 'link') throw new Error('The player is recording. Stop the recording first.');
      ({
        show: () => player.show(),
        hide: () => player.hide(),
        back: () => player.back(),
        reload: () => player.reload(),
        close: () => player.close(),
        silent: () => player.setSilent(true),
        listen: () => player.setSilent(false),
      })[action]();
      return player.page();
    },
    startLinkRecording: (o) => recording.begin(linkCapturePlan(player, o)),
    forgetLinkSignIns: () => player.clearSignIns(),
    pickFile: async (kind) => {
      const r = await dialog.showOpenDialog(mainWindow ?? (undefined as unknown as BrowserWindow), {
        properties: ['openFile'],
        filters: kind === 'video' ? [{ name: 'Videos', extensions: videoExtensions }] : [{ name: 'Transcripts', extensions: transcriptExtensions }],
      });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    importVideo: async (o: ImportOptions) => {
      const root = getLibrary();
      const chosen = settings;
      const entry = await importVideo(root, { video: o.video, transcript: o.transcript, title: o.title, notes: o.notes, meetingConsent: o.meetingConsent, project: o.project });
      broadcast('library-changed', { reason: 'imported' });
      void processAfterSave(entry.id, entry.dir, root, false, chosen);
      return { id: entry.id };
    },
    createProject: async (title, description) => {
      const p = await library.createProject(title, description);
      broadcast('library-changed', { reason: 'project-created' });
      return p;
    },
    getProject: (slug) => library.project(slug),
    saveLearning: async (slug, createdAt, input) => {
      const root = getLibrary();
      const added = await saveIntake(root, slug, createdAt, input);
      if (root !== getLibrary()) throw new Error('Library changed. Return to the original project to check the saved item.');
      broadcast('library-changed', { reason: 'project-saved' });
      // A changed document can put an existing approved fact in dispute.
      if (input.type === 'documents' && added.length) library.syncLinked(root);
      const detail = await library.project(slug);
      if (root !== getLibrary() || detail.project.createdAt !== createdAt) throw new Error('Project changed. Reopen the original project to check the saved item.');
      return { detail, added };
    },
    updateProject: async (slug, patch) => {
      const d = await library.updateProjectInfo(slug, patch);
      broadcast('library-changed', { reason: 'project-saved' });
      library.syncLinked();
      return d;
    },
    deleteProject: async (slug) => {
      await library.removeProject(slug);
      broadcast('library-changed', { reason: 'project-deleted' });
    },
    setRecordingProject: async (id, project, mode) => { await saveDetails(id, { project }, undefined, mode === 'link-only'); },
    updateRecordingDetails: async (id, fields, expected) => {
      const root = await saveDetails(id, fields, expected);
      return library.recording(id, root);
    },
    reviewFact: async (project, factId, review) => {
      const d = await library.reviewFact(project, factId, review);
      broadcast('library-changed', { reason: 'fact-reviewed' });
      library.syncLinked();
      return d;
    },
    approveReadyFacts: async (project, expected) => {
      const d = await library.approveReadyFacts(project, expected);
      broadcast('library-changed', { reason: 'facts-approved' });
      library.syncLinked();
      return d;
    },
    answerQuestion: async (slug, id, answer, expectedVersion) => {
      const d = await editWorkflow(slug, () => library.answerQuestion(slug, id, answer, expectedVersion));
      broadcast('library-changed', { reason: 'answered' });
      library.syncLinked();
      return d;
    },
    settleAssumption: async (slug, input) => {
      const d = await editWorkflow(slug, () => library.settleAssumption(slug, input));
      broadcast('library-changed', { reason: 'answered' });
      library.syncLinked();
      return d;
    },
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(mainWindow ?? (undefined as unknown as BrowserWindow), { properties: ['openDirectory', 'createDirectory'], title: 'Choose a code folder', buttonLabel: 'Use this folder' });
      const folder = r.canceled ? null : (r.filePaths[0] ?? null);
      if (folder) pickedFolders.add(folder);
      return folder;
    },
    linkAgentFolder: async (project, folder, options) => {
      // Only a folder the person chose in the system's own dialog (or one already linked) is ever written into: a
      // page can't name a path of its own.
      if (typeof folder !== 'string' || (!pickedFolders.has(folder) && !(await library.isLinkedFolder(project, folder)))) throw new Error('Choose the folder with “Add a folder…” first.');
      return library.linkAgentFolder(project, folder, options);
    },
    workspaceStarter: (project, folder, path, syncedAt) => library.workspaceStarter(project, folder, path, syncedAt),
    syncAgentFolders: (project) => library.syncAgentFolders(project),
    unlinkAgentFolder: (project, folder) => library.unlinkAgentFolder(project, folder),
    previewKnowledgePack: (project, includeSources, includeOwners) => library.knowledgePack(project, includeSources === true, includeOwners === true),
    exportKnowledgePack: async (project, includeSources, includeOwners, token) => {
      const pack = await library.knowledgePack(project, includeSources === true, includeOwners === true);
      assertKnowledgeFileCurrent(pack, token);
      const r = await dialog.showSaveDialog(mainWindow ?? (undefined as unknown as BrowserWindow), { title: 'Save the knowledge pack', defaultPath: join(app.getPath('documents'), pack.name), filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (r.canceled || !r.filePath) return null;
      // Recheck approvals after the person returns from the native save dialog.
      assertKnowledgeFileCurrent(await library.knowledgePack(project, includeSources === true, includeOwners === true), token);
      await writeFileAtomic(r.filePath, pack.text, 0o600);
      return r.filePath;
    },
    writeDecisionRecords: (project, folder) => library.writeDecisionRecords(project, folder),
    askProject: async (project, question) => {
      // The question and the sources go to the reasoning engine: refused under "keep everything on this computer"
      // unless that engine is local.
      assertLocalOnly(settings, [settings.engines.reasoning]);
      // Quitting in the middle asks first, like a recording or processing.
      background.set(`ask:${project}`, 'answering a question');
      try {
        await processes.ask(project, question, library.getOwner(), getLibrary(), settings);
      } finally {
        background.set(`ask:${project}`, null);
      }
      return library.project(project);
    },
    resolveAsk: async (project, askId, answer) => {
      const d = await library.resolveAsk(project, askId, answer);
      broadcast('library-changed', { reason: 'fact-reviewed' });
      library.syncLinked();
      return d;
    },
    dismissQuestion: async (slug, id) => {
      const d = await editWorkflow(slug, () => library.dismissQuestion(slug, id));
      broadcast('library-changed', { reason: 'dismissed' });
      return d;
    },
    refreshAutomation: async (slug) => {
      await processes.automate(slug, getLibrary(), settings);
      broadcast('library-changed', { reason: 'automation' });
      return library.workflow(slug);
    },
    processRecording: async (id, mode) => startRecordingProcess(id, recordingDir(getLibrary(), id), getLibrary(), mode === 'rebuild'),
    cancelProcessing: async (id) => processes.cancel(id),
    getProcessing: async (id) => processes.get(id),
    async setWindowGlass(enabled) {
      return applyGlass?.(enabled === true, nativeTheme.prefersReducedTransparency || nativeTheme.shouldUseHighContrastColors) ?? 'solid';
    },
    previewDiagnostics,
    saveDiagnostics,
    getSettings: async () => settings,
    saveSettings: async (s) => {
      const previousLibrary = getLibrary();
      if (recording.state().active && libraryFrom(s) !== previousLibrary) throw new Error('Stop the recording before switching libraries.');
      settings = await saveSettings(s);
      if (getLibrary() !== previousLibrary) broadcast('library-changed', { reason: 'library-folder' });
      return settings;
    },
    getEngineStatus: () => engineStatuses(settings),
    getEngineRouting: async () => claudeCodeDisclosure(process.env),
    testEngine: (role) => testEngine(settings, role),
    signIn: (provider: ProviderId) => signIn(provider, settings),
    setApiKey: (provider, key, origin) => setApiKey(provider, key, origin),
    getSpeechModels: async () => {
      const list = listSpeechModels(modelsDir(), undefined, true);
      return list.map((m) => downloads.get(m.id)?.info ?? { ...m, downloading: false, error: null });
    },
    downloadSpeechModel: async (id) => {
      if (downloads.has(id)) return;
      if (downloads.size) throw new Error('Wait for the current speech download to finish, or cancel it first.');
      const m = listSpeechModels(modelsDir(), undefined, true).find((x) => x.id === id);
      if (!m) throw new Error(`Unknown speech model ${id}.`);
      const controller = new AbortController();
      if (m.installed) return;
      const info: SpeechModelInfo = { ...m, downloading: true, error: null };
      downloads.set(id, { info, controller });
      broadcast('download-progress', { ...info });
      let last = 0;
      void ensureModel(modelsDir(), id, {
        signal: controller.signal,
        onProgress: (p) => {
          info.receivedBytes = m.sizeBytes - p.total + p.received;
          if (Date.now() - last > 250) {
            last = Date.now();
            broadcast('download-progress', { ...info });
          }
        },
      })
        .then(() => Object.assign(info, { installed: true, downloading: false, receivedBytes: info.sizeBytes }))
        .catch((e: Error) => Object.assign(info, { downloading: false, error: controller.signal.aborted ? null : e.message }))
        .finally(() => {
          downloads.delete(id);
          for (const status of listSpeechModels(modelsDir(), undefined, true)) {
            if (status.id === id) Object.assign(info, status);
            else broadcast('download-progress', { ...status, downloading: false, error: null });
          }
          broadcast('download-progress', { ...info });
        });
    },
    cancelSpeechDownload: async (id) => downloads.get(id)?.controller.abort(),
    installCliTool: async () => {
      const options: Electron.OpenDialogOptions = {
        title: 'Choose a folder for the Lrny command',
        buttonLabel: 'Install command here',
        properties: ['openDirectory', 'createDirectory'],
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) return null;
      return installCliLauncher(result.filePaths[0], process.platform, process.execPath, app.isPackaged ? undefined : app.getAppPath());
    },
    getIntegrationSnippets: async () => {
      // Packaged: the app binary itself is the MCP server. Dev: Electron as Node running the CLI bundle.
      return app.isPackaged
        ? setupSnippets(getLibrary(), [process.execPath], { args: ['--mcp-stdio'] })
        : setupSnippets(getLibrary(), [process.execPath, join(DIST, 'cli.cjs')], { serverEnv: { ELECTRON_RUN_AS_NODE: '1' } });
    },
  };

  for (const [method, fn] of Object.entries(api)) {
    ipcMain.handle(`vl:${method}`, async (_e, ...args: unknown[]) => {
      try {
        if (!mainWindow || _e.sender !== mainWindow.webContents || _e.senderFrame !== mainWindow.webContents.mainFrame) {
          throw new Error('This action is available only in the Lrny window.');
        }
        return { ok: true, value: await (fn as (...a: unknown[]) => unknown)(...args) };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        recordHealth({ event:'failure', reason:code === 'ENOSPC' ? 'no-space' : code === 'EPERM' || code === 'EACCES' ?
          'permission' : method === 'startRecording' || method === 'startLinkRecording' ? 'start' : 'other' });
        // Anything can be thrown (desktopCapturer rejects with non-Errors): always send a real sentence plus its fix.
        const message = (err instanceof Error ? err.message : typeof err === 'string' ? err : '') || `${method} failed.`;
        const fix = (err as { fix?: string } | null)?.fix;
        return { ok: false, message: fix ? `${message} — ${fix}` : message };
      }
    });
  }

  await writeLibraryIndex(getLibrary()).catch(() => {});
  mainWindow = createMainWindow();

  if (SELF_CHECK) {
    const { runSelfCheck } = await import('./selfcheck.ts');
    const code = await runSelfCheck(mainWindow, {
      api,
      outDir: argValue('--out') ?? join(app.getPath('temp'), 'visuallearner-selfcheck'),
      broadcast,
      processingChild: () => processes.selfTest(getLibrary()),
      pill: (state) => hud.selfTest(state),
    }).catch((error: unknown) => {
      // A failed preflight (e.g. an unreadable meeting) must not strand a hidden app.
      console.error('Self-check stopped.', error instanceof Error ? error.message : 'Could not complete the checks.');
      return 1;
    });
    app.exit(code);
    return;
  }
  if (__DEV__ && LIVE_CHECK) {
    const { runLiveCheck } = await import('./livecheck/index.ts');
    app.exit(await runLiveCheck({ api, jobDir: argValue('--live-check') as string, library: getLibrary() }));
    return;
  }

  createTray(recording, player);
  registerShortcuts(recording);
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
    else mainWindow.show();
  });
  app.on('second-instance', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    processes.cancelAll();
    closeAllTaps();
  });
  // App-audio taps are public CoreAudio objects that outlive a crash; remove any a previous run left behind.
  if (tapsSupported()) {
    setTimeout(() => {
      try {
        sweepLeftoverTaps();
      } catch {
        // CoreAudio unavailable: nothing to sweep
      }
    }, 3000);
  }
}

function argValue(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** `hash` is a renderer route (src/shared/routes.ts) to open at, like "/recording/<id>". */
function createMainWindow(hash?: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'Lrny',
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Keep the native material visible when the user moves focus to another app.
    ...(process.platform === 'darwin' ? { visualEffectState: 'active' as const } : {}),
    backgroundColor: '#000000',
    webPreferences: {
      preload: join(DIST, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      ...(HEADLESS ? { offscreen: true } : {}),
    },
  });
  applyGlass = windowGlass(win, process.platform, release());
  const refreshAppearance = () => broadcast('system-appearance', null);
  nativeTheme.on('updated', refreshAppearance);
  win.once('closed', () => {
    nativeTheme.off('updated', refreshAppearance);
    if (win === mainWindow) applyGlass = undefined;
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  void win.loadFile(join(DIST, 'renderer', 'index.html'), hash ? { hash } : undefined);
  if (!HEADLESS) win.once('ready-to-show', () => win.show());
  // Closing it doesn't stop a recording or processing: see background.ts.
  return win;
}

function trayIcon(active: boolean): Electron.NativeImage {
  // A 16×16 @2x ring (template image on macOS); filled while recording.
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 15.5, y - 15.5);
      const on = active ? d < 11 : d < 11 && d > 7.5;
      const i = (y * size + x) * 4;
      const a = on ? 255 : Math.max(0, Math.min(255, (active ? 11.8 - d : Math.min(11.8 - d, d - 6.7)) * 255));
      buf[i] = active && process.platform !== 'darwin' ? 220 : 0;
      buf[i + 1] = 0;
      buf[i + 2] = 0;
      buf[i + 3] = on ? 255 : a > 0 && a < 255 ? a : 0;
    }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 });
  if (process.platform === 'darwin' && !active) img.setTemplateImage(true);
  return img;
}

let recordingRef: RecordingController | null = null;
let playerRef: LinkPlayer | null = null;

function createTray(recording: RecordingController, player: LinkPlayer): void {
  recordingRef = recording;
  playerRef = player;
  tray = new Tray(trayIcon(false));
  tray.setToolTip('Lrny');
  if (process.platform === 'darwin' || process.platform === 'win32') {
    let request = 0;
    const showMenu = async () => {
      const latest = ++request;
      const items = await readLibraryInbox(getLibrary()).catch(() => null);
      if (latest === request && tray && !tray.isDestroyed()) tray.popUpContextMenu(trayMenu(recording.state(), items));
    };
    tray.on('click', () => void showMenu());
    tray.on('right-click', () => void showMenu());
  }
  updateTray(recording.state());
}

function updateTray(s: RecordingState): void {
  if (!tray) return;
  tray.setImage(trayIcon(s.active));
  tray.setToolTip(s.active ? (s.kind === 'link' ? 'Lrny: recording a link' : 'Lrny: recording') : 'Lrny');
  if (process.platform !== 'darwin' && process.platform !== 'win32') tray.setContextMenu(trayMenu(s, trayInbox));
}

function trayMenu(s: RecordingState, items: InboxItem[] | null): Menu {
  const mod = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
  return Menu.buildFromTemplate([
    s.active
      ? { label: `Stop recording (${mod}+Shift+R)`, click: () => void recordingRef?.stop() }
      : { label: 'Record…', click: () => showView('record') },
    ...(s.idle ? [{ label: 'Keep recording', click: () => recordingRef?.keepRecording(s.id) }] : []),
    { label: `Add marker (${mod}+Shift+M)`, enabled: s.active, click: () => recordingRef?.addMarker(null) },
    ...(s.kind === 'link'
      ? [
          { label: 'Show the player', click: () => playerRef?.show() },
          // Silent is the default; this is the same switch as in the app and on the recording pill.
          { label: s.silent === false ? 'Go silent (only the recording hears it)' : 'Listen in', click: () => playerRef?.setSilent(s.silent === false) },
        ]
      : []),
    { type: 'separator' },
    inboxMenu(items, showRoute),
    { label: 'Open Lrny', click: () => showView('library') },
    { label: 'Quit', role: 'quit' },
  ]);
}

function showRoute(route: Route): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow(routeHash(route).slice(1));
  else broadcast('navigate', { route });
  mainWindow.show();
  mainWindow.focus();
}

function showView(view: 'library' | 'record'): void {
  showRoute({ view });
}

function registerShortcuts(recording: RecordingController): void {
  recordingRef = recording;
  const ok1 = globalShortcut.register('CommandOrControl+Shift+R', () => {
    if (recording.state().active) void recording.stop();
    // Repeats the last screen recording, unless it recorded a meeting: consent is asked each time.
    else if (recording.lastOptions) void recording.start(recording.lastOptions).catch(() => showView('record'));
    else showView('record');
  });
  const ok2 = globalShortcut.register('CommandOrControl+Shift+M', () => recording.addMarker(null));
  if (!ok1 || !ok2) console.warn('A global shortcut is taken by another app; use the tray menu instead.');
}

