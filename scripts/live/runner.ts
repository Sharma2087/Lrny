// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Test runner for real capture. macOS ties privacy permissions to the app the person launched, so a process started
// from an agent's shell doesn't get Electron.app's. The person starts this once:
//   open -a node_modules/electron/dist/Electron.app --args "$PWD/dist/live-runner.cjs"
// It then runs each job dropped into runs/live/queue (scripts/live/submit.ts does that): it starts a fresh copy of the
// app with `--live-check`, which picks up the latest build, and hosts the window that copy records. Jobs only name a
// scenario in src/main/livecheck/scenarios.ts, so nothing else can run through it. It leaves with `submit quit`, from
// the Dock, or after a few idle hours.
import { app, BrowserWindow, screen } from 'electron';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { RPC_PREFIX, TARGET_TITLE, type LiveJob, type RpcCall, type RpcReply, type TargetApi } from '../../src/main/livecheck/protocol.ts';

const ROOT = join(__dirname, '..');
const LIVE = join(ROOT, 'runs', 'live');
const QUEUE = join(LIVE, 'queue');
const HEARTBEAT = join(LIVE, 'runner.json');
const VIDEO = join(ROOT, 'fixtures', 'out', 'teamspace', 'meeting.webm');
const IDLE_LIMIT_MS = 4 * 60 * 60_000;
const DEFAULT_TIMEOUT_SEC = 30 * 60;

/** The window a job records, plus the window that can cover it. */
class Target implements TargetApi {
  private win: BrowserWindow | null = null;
  private coverWin: BrowserWindow | null = null;

  private get page(): BrowserWindow {
    if (!this.win) throw new Error('The target window is not open.');
    return this.win;
  }

  async open(o: { alwaysOnTop: boolean; volume: number }): Promise<void> {
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(1024, area.width);
    const height = Math.min(720, area.height);
    const win = new BrowserWindow({
      title: TARGET_TITLE,
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height,
      show: false,
      webPreferences: { autoplayPolicy: 'no-user-gesture-required' },
    });
    this.win = win;
    if (o.alwaysOnTop) win.setAlwaysOnTop(true, 'screen-saver');
    // Visible from whichever desktop the person is on, or it wouldn't be listed as a capture source.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    await win.loadFile(join(__dirname, 'live', 'target.html'), { query: { video: pathToFileURL(VIDEO).href, volume: String(o.volume) } });
    win.showInactive();
    // A window only becomes a capture source a moment after it appears.
    await new Promise((r) => setTimeout(r, 1000));
  }

  async play(): Promise<void> {
    await this.page.webContents.executeJavaScript('document.getElementById("video").play().then(() => true)');
  }

  ended(): Promise<boolean> {
    return this.page.webContents.executeJavaScript('document.getElementById("video").ended');
  }

  async buttons() {
    const content = this.page.getContentBounds();
    const centres = (await this.page.webContents.executeJavaScript('window.buttonCentres()')) as { name: string; x: number; y: number }[];
    return centres.map((c) => ({ name: c.name, x: content.x + c.x, y: content.y + c.y }));
  }

  clicked(): Promise<string[]> {
    return this.page.webContents.executeJavaScript('window.clickedButtons');
  }

  async focus(): Promise<void> {
    app.focus({ steal: true });
    this.page.show();
    this.page.focus();
  }

  async cover(on: boolean): Promise<void> {
    if (!on) {
      this.coverWin?.destroy();
      this.coverWin = null;
      return;
    }
    const cover = new BrowserWindow({ ...this.page.getBounds(), frame: false, backgroundColor: '#ff00ff', focusable: false, show: false });
    cover.setAlwaysOnTop(true, 'screen-saver', 1);
    cover.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    cover.showInactive();
    this.coverWin = cover;
  }

  async minimize(on: boolean): Promise<void> {
    if (on) this.page.minimize();
    else this.page.showInactive();
  }

  async close(): Promise<void> {
    this.coverWin?.destroy();
    this.coverWin = null;
    this.win?.destroy();
    this.win = null;
    // Hand the keyboard back to whatever the person was using.
    app.hide();
  }
}

function prepareJobDir(name: string, queued: string): { dir: string; job: LiveJob } {
  const dir = join(LIVE, name);
  mkdirSync(join(dir, 'data'), { recursive: true });
  renameSync(queued, join(dir, 'job.json'));
  // Reuse the installed speech model; everything else this job touches stays in its own folder.
  const models = join(homedir(), 'Library', 'Application Support', 'VisualLearner', 'models');
  if (existsSync(models) && !existsSync(join(dir, 'data', 'models'))) symlinkSync(models, join(dir, 'data', 'models'));
  return { dir, job: JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')) as LiveJob };
}

function runJob(name: string, queued: string): Promise<void> {
  const { dir, job } = prepareJobDir(name, queued);
  const log = join(dir, 'log.txt');
  const target = new Target();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [ROOT, '--live-check', dir, ...(job.electronArgs ?? [])], {
      env: { ...process.env, VL_DATA: join(dir, 'data'), VL_LIBRARY: join(dir, 'lib') },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), (job.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000);
    const answer = async (call: RpcCall) => {
      const reply: RpcReply = { id: call.id };
      try {
        reply.result = await (target[call.method] as (...args: unknown[]) => Promise<unknown>).apply(target, call.args);
      } catch (e) {
        reply.error = (e as Error).message;
      }
      child.stdin.write(`${JSON.stringify(reply)}\n`);
    };
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line.startsWith(RPC_PREFIX)) void answer(JSON.parse(line.slice(RPC_PREFIX.length)) as RpcCall);
      else appendFileSync(log, `${line}\n`);
    });
    createInterface({ input: child.stderr }).on('line', (line) => appendFileSync(log, `${line}\n`));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      void target.close();
      writeFileSync(join(dir, 'done.json'), `${JSON.stringify({ code, signal, at: new Date().toISOString() })}\n`);
      resolve();
    });
  });
}

async function serve(): Promise<void> {
  mkdirSync(QUEUE, { recursive: true });
  let lastJob = Date.now();
  for (;;) {
    writeFileSync(HEARTBEAT, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
    const next = readdirSync(QUEUE).filter((f) => f.endsWith('.json')).sort()[0];
    if (next) {
      const name = basename(next, '.json');
      if (name === 'quit') {
        renameSync(join(QUEUE, next), join(LIVE, 'quit.done'));
        break;
      }
      await runJob(name, join(QUEUE, next));
      lastJob = Date.now();
    } else if (Date.now() - lastJob > IDLE_LIMIT_MS) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  app.quit();
}

app.setName('Lrny Test Runner');
// Target windows come and go between jobs; only serve() ends the runner.
app.on('window-all-closed', () => {});
void app.whenReady().then(serve);
