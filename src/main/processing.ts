// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Processing runs in a child process (`visuallearner process --config run.json --json`), so a crash or cancel there
// never takes down the UI. JSON-lines progress becomes the ProcessingState the renderer shows. The child is an Electron
// utility process running the bundled CLI, so the app binary never has to act as plain Node (the runAsNode fuse is off:
// otherwise any program could run it as Node and inherit its Screen Recording and Microphone access).
import { utilityProcess, type UtilityProcess } from 'electron';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AskEntry } from '../core/asks.ts';
import { updateSession } from '../core/library.ts';
import { projectDir } from '../core/projects.ts';
import { withRecordingWrite } from '../core/recording-write.ts';
import { modelsDir, rec } from '../core/paths.ts';
import { STAGES, type EngineConfig, type ProgressEvent, type RunConfig, type Settings } from '../core/schemas.ts';
import { storedKeyName } from '../core/engine-credentials.ts';
import { apiOrigin, isKeyProvider } from '../shared/engine-config.ts';
import { withoutStoredKeys } from '../core/util/env.ts';
import { writeJson } from '../core/util/fs.ts';
import { applyEvent } from '../core/progress.ts';
import type { ProcessingState } from '../shared/api.ts';
import { keyEnv } from './keychain.ts';

/**
 * Starts the CLI with `--keys-from-app`: the stored API keys go as a message, never in its environment, which other
 * programs can read. A key set in Lrny's own variable (when the keychain isn't available) goes the same way.
 */
async function forkCli(script: string, args: string[], library: string, configs: readonly EngineConfig[]): Promise<UtilityProcess> {
  const keys: Record<string, string> = {};
  for (const cfg of configs) {
    if (!isKeyProvider(cfg.provider)) continue;
    const origin = apiOrigin(cfg.provider, cfg.baseUrl);
    if (!origin) continue;
    const name = storedKeyName(cfg.provider, origin);
    if (process.env[name]) keys[name] = process.env[name];
  }
  Object.assign(keys, await keyEnv(configs));
  const child = utilityProcess.fork(script, [...args, '--keys-from-app'], {
    env: { ...withoutStoredKeys(process.env), VL_LIBRARY: library },
    stdio: 'pipe',
    serviceName: 'Lrny processing',
  });
  child.once('spawn', () => child.postMessage(keys));
  return child;
}

/**
 * The exit code, once the child has ended and all its output has arrived: a utility process reports 'exit' before its
 * pipes are drained. Electron reports 0 for a process it killed, so callers also check whether they stopped it.
 * Call it right after the fork: at 'exit' Electron drops `child.stdout` and `child.stderr`, so the streams are
 * watched from the start.
 */
function ended(child: UtilityProcess): Promise<number> {
  const drained = (s: NodeJS.ReadableStream | null) =>
    s ? new Promise<void>((resolve) => (s.once('end', resolve), s.once('close', resolve))) : Promise.resolve();
  const output = Promise.all([drained(child.stdout), drained(child.stderr)]);
  return new Promise<number>((resolve) => child.once('exit', resolve)).then(async (code) => {
    await Promise.race([output, new Promise((r) => setTimeout(r, 2000))]);
    return code;
  });
}

/**
 * Asks the child to stop (SIGTERM: the pipeline stops at its next wait and keeps every finished stage), and only after
 * the grace period ends it for good. Electron's own kill() turns into SIGKILL after about 2 s.
 */
function stop(child: UtilityProcess, graceMs: number): void {
  try {
    if (child.pid) process.kill(child.pid, 'SIGTERM');
  } catch {
    // already gone
  }
  setTimeout(() => {
    if (child.pid) child.kill();
  }, graceMs).unref();
}

/** Output and exit code of a short CLI run. */
async function collect(child: UtilityProcess): Promise<{ code: number; out: string; stderr: string }> {
  let out = '';
  let stderr = '';
  child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  const code = await ended(child);
  return { code, out, stderr };
}

export interface CliLocation {
  /** The bundled CLI (dist/cli.cjs), run in a utility process. */
  script: string;
}

export class ProcessManager {
  private runs = new Map<string, { child: UtilityProcess; state: ProcessingState; cancelled: boolean }>();
  private last = new Map<string, ProcessingState>();
  /** Workflows whose automation brief is being written. */
  private briefs = new Set<string>();
  /** Questions being answered (Ask): ended with everything else when the app quits. */
  private asking = new Set<UtilityProcess>();
  private cli: CliLocation;
  private onState: (s: ProcessingState) => void;
  private onFinished: (id: string, ok: boolean, workflows: string[]) => void;

  constructor(cli: CliLocation, onState: (s: ProcessingState) => void, onFinished: (id: string, ok: boolean, workflows: string[]) => void) {
    this.cli = cli;
    this.onState = onState;
    this.onFinished = onFinished;
  }

  get(id: string): ProcessingState | null {
    return this.runs.get(id)?.state ?? this.last.get(id) ?? null;
  }

  isRunning(id: string): boolean {
    return this.runs.has(id);
  }

  async start(id: string, dir: string, library: string, settings: Settings): Promise<void> {
    if (this.runs.has(id)) return;
    const config: RunConfig = {
      recordingDir: dir,
      library,
      engines: settings.engines,
      maxFrames: settings.maxFrames,
      install: [],
      mergeInto: [],
      speechModel: settings.speechModel,
      modelsDir: modelsDir(),
      fresh: [],
    };
    const runFile = join(rec.work(dir), 'run.json');
    await writeJson(runFile, config);
    const state: ProcessingState = {
      recordingId: id,
      running: true,
      stages: STAGES.map((stage) => ({ stage, status: 'pending', done: 0, total: 0, message: null, seconds: null })),
      warnings: [],
      error: null,
      usage: { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 },
      summary: null,
      workflows: [],
    };
    const child = await forkCli(this.cli.script, ['process', '--config', runFile, '--json'], library, Object.values(config.engines));
    const run = { child, state, cancelled: false };
    this.runs.set(id, run);
    this.onState(state);
    let buf = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          applyEvent(state, JSON.parse(line) as ProgressEvent);
          this.onState(state);
        } catch {
          // not a progress line
        }
      }
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    void ended(child).then(async (code) => {
      // A finished run ends with its result line; exit 0 alone can also mean the app stopped it.
      const ok = code === 0 && !run.cancelled && state.summary !== null;
      if (!ok && !state.error) {
        const resume = 'Process it again to resume from the last finished stage.';
        state.error = run.cancelled || code === 130
          ? { message: 'Processing was cancelled.', fix: resume }
          : { message: `Processing stopped unexpectedly (exit ${code}). ${stderr.trim().split('\n').slice(-3).join(' ')}`, fix: resume };
      }
      // Stopped before it could record that itself: don't leave the recording marked as processing.
      if (!ok) {
        await withRecordingWrite(dir, () => updateSession(dir, (sess) => {
          if (sess.status === 'processing') sess.status = run.cancelled ? 'cancelled' : 'failed';
        })).catch(() => {});
      }
      this.runs.delete(id);
      state.running = false;
      for (const s of state.stages) if (s.status === 'running') s.status = 'failed';
      this.last.set(id, state);
      this.onState(state);
      this.onFinished(id, ok, state.workflows);
    });
  }

  /** `visuallearner automate <slug>`: a new brief and dry run. Resolves when written; rejects with the CLI's error and fix. */
  async automate(slug: string, library: string, settings: Settings): Promise<void> {
    if (this.briefs.has(slug)) throw new Error('A brief for this workflow is already being written. Wait for it to finish.');
    this.briefs.add(slug);
    try {
      const child = await forkCli(this.cli.script, ['automate', slug, '--json', '--library', library], library, [settings.engines.reasoning]);
      const { code, out, stderr } = await collect(child);
      if (code === 0) return;
      const failure = out
        .split('\n')
        .map((l) => {
          try {
            return JSON.parse(l) as ProgressEvent;
          } catch {
            return null;
          }
        })
        .find((e): e is Extract<ProgressEvent, { type: 'error' }> => e?.type === 'error');
      throw Object.assign(new Error(failure?.message ?? `Writing the brief stopped unexpectedly (exit ${code}). ${stderr.trim().split('\n').slice(-2).join(' ')}`), {
        fix: failure?.fix ?? 'Check the reasoning engine in Settings → Engines, then try again.',
      });
    } finally {
      this.briefs.delete(slug);
    }
  }

  /**
   * `visuallearner ask <project>`: one question answered from the project's own knowledge. The question goes in a
   * file only this user can read, removed afterwards, so it is never on a command line.
   */
  async ask(project: string, question: string, by: string | null, library: string, settings: Settings): Promise<AskEntry> {
    const dir = projectDir(library, project);
    // A question file left by a run that was cut off (the app quit mid-answer) goes first.
    for (const name of await readdir(dir).catch(() => [] as string[])) if (/^\.ask-.*\.(json|txt)$/.test(name)) await rm(join(dir, name), { force: true });
    const file = join(dir, `.ask-${process.pid}-${Date.now()}.json`);
    // The question and who asks go in the file, not on the command line, which other programs can read.
    await writeFile(file, JSON.stringify({ question, by }), { mode: 0o600 });
    let child: UtilityProcess | null = null;
    try {
      child = await forkCli(this.cli.script, ['ask', project, '--question-file', file, '--json', '--library', library], library, [settings.engines.reasoning]);
      this.asking.add(child);
      const { code, out, stderr } = await collect(child);
      const lines = out.split('\n').map((l) => {
        try {
          return JSON.parse(l) as { type?: string; entry?: AskEntry; message?: string; fix?: string | null };
        } catch {
          return null;
        }
      });
      const done = lines.find((e) => e?.type === 'ask-result')?.entry;
      if (code === 0 && done) return done;
      const failure = lines.find((e) => e?.type === 'error');
      throw Object.assign(new Error(failure?.message ?? `Asking stopped unexpectedly (exit ${code}). ${stderr.trim().split('\n').slice(-2).join(' ')}`), {
        fix: failure?.fix ?? 'Check the reasoning engine in Settings → Engines, then ask again.',
      });
    } finally {
      if (child) this.asking.delete(child);
      await rm(file, { force: true });
    }
  }

  cancel(id: string): void {
    const run = this.runs.get(id);
    if (!run) return;
    run.cancelled = true;
    stop(run.child, 8000);
  }

  /** Self-check: the CLI starts in a utility process, gets its keys and ends by itself. */
  async selfTest(library: string): Promise<string> {
    const started = Date.now();
    const child = await forkCli(this.cli.script, ['list', '--json', '--library', library], library, []);
    let late = false;
    const timer = setTimeout(() => ((late = true), stop(child, 2000)), 30_000);
    const { code, out, stderr } = await collect(child).finally(() => clearTimeout(timer));
    if (late) throw new Error('The processing child did not end by itself within 30 s.');
    if (code !== 0) throw new Error(`The processing child exited with ${code}: ${stderr.trim().split('\n').slice(-2).join(' ')}`);
    const listed = JSON.parse(out) as { workflows?: unknown[] };
    return `ran and ended by itself in ${Date.now() - started} ms (${listed.workflows?.length ?? 0} workflows listed)`;
  }

  cancelAll(): void {
    for (const id of this.runs.keys()) this.cancel(id);
    for (const child of this.asking) stop(child, 2000);
  }
}
