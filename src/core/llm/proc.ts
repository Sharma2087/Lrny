// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Runs an engine CLI (claude / codex) as a child process: stdin in, stdout/stderr out, killed on abort or timeout.
import { spawn } from 'node:child_process';
import { CancelledError } from '../util/abort.ts';
import { EngineError } from './types.ts';

export interface ProcOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  input?: string | Buffer;
  signal?: AbortSignal;
  /** Kill the child and fail after this long (default: no limit). */
  timeoutMs?: number;
  /** Bound a stalled structured CLI request separately from its absolute wall-clock limit. */
  idleTimeoutMs?: number;
  /** Receives each complete stdout line as it arrives (stdout is still collected). */
  onStdoutLine?: (line: string) => void;
  /** Name used in error messages, e.g. "Codex". */
  label?: string;
}

export interface ProcResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

const MAX_CAPTURE = 32 * 1024 * 1024;

/** Windows shims (.cmd/.bat) only run through the shell, so their arguments must be quoted for cmd.exe. */
function needsShell(file: string, platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(file);
}

function quoteForCmd(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg;
  return '"' + arg.replace(/"/g, '""') + '"';
}

/** Stops a child: SIGTERM first, SIGKILL if it is still alive shortly after. On Windows the whole tree is taken down. */
export function killTree(child: ReturnType<typeof spawn>): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    } catch {
      child.kill();
    }
    return;
  }
  child.kill('SIGTERM');
  const t = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 1500);
  t.unref();
}

/**
 * Runs `file args…`. Rejects with CancelledError as soon as the signal fires (also when it fired before the call),
 * with EngineError when the binary is missing or the timeout passes. A non-zero exit code resolves normally.
 */
export function runProcess(file: string, args: readonly string[], opts: ProcOptions = {}): Promise<ProcResult> {
  const label = opts.label ?? file;
  return new Promise<ProcResult>((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new CancelledError());
    const shell = needsShell(file);
    const child = shell
      ? spawn([file, ...args].map(quoteForCmd).join(' '), { shell: true, env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      : spawn(file, [...args], { env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let idle: NodeJS.Timeout | null = null;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (idle) clearTimeout(idle);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      killTree(child);
      finish(() => reject(new CancelledError()));
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        killTree(child);
        finish(() =>
          reject(new EngineError(`${label} did not answer within ${Math.round(opts.timeoutMs! / 1000)} s.`, 'Try again; if it keeps timing out, send fewer images per call or pick a faster model in Settings → Engines.', true)),
        );
      }, opts.timeoutMs);
    }

    if (opts.idleTimeoutMs && opts.idleTimeoutMs > 0) {
      const duration = opts.idleTimeoutMs % 60_000 === 0
        ? (opts.idleTimeoutMs / 60_000) + ' minutes'
        : Math.ceil(opts.idleTimeoutMs / 1000) + ' seconds';
      idle = setTimeout(() => {
        killTree(child);
        finish(() => reject(new EngineError(
          `${label} sent no progress for ${duration}.`,
          'Resume to retry the unfinished task. If it times out again, check your connection and model in Settings → Engines.', true)));
      }, opts.idleTimeoutMs);
    }
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      if (!settled && d.trim()) idle?.refresh();
      if (stdout.length < MAX_CAPTURE) stdout += d;
      if (opts.onStdoutLine) {
        lineBuf += d;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) opts.onStdoutLine(l);
      }
    });
    child.stderr!.on('data', (d: string) => {
      if (stderr.length < MAX_CAPTURE) stderr += d;
    });
    // A child that exits before reading stdin makes writes fail with EPIPE; the exit code tells the real story.
    child.stdin!.on('error', () => {});
    child.on('error', (e: NodeJS.ErrnoException) => {
      const missing = e.code === 'ENOENT' || e.code === 'EACCES';
      finish(() =>
        reject(
          missing
            ? new EngineError(`${label} could not be started (${file}: ${e.code}).`, `Check that ${label} is installed, or set the path to its binary in Settings → Engines.`)
            : new EngineError(`${label} could not be started: ${e.message}`, `Check that ${label} is installed and runs from Terminal.`),
        ),
      );
    });
    child.on('close', (code, signal) => {
      if (opts.onStdoutLine && lineBuf.trim()) opts.onStdoutLine(lineBuf);
      lineBuf = '';
      finish(() => resolve({ code, signal, stdout, stderr }));
    });
    if (opts.input !== undefined) child.stdin!.end(opts.input);
    else child.stdin!.end();
  });
}

/** Last few non-empty lines of a stream, for error messages. */
export function tail(text: string, lines = 6): string {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-lines)
    .join('\n');
}

/** Quotes a path for a copy-paste Terminal command. */
export function shellQuote(arg: string, platform = process.platform): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  if (platform === 'win32') return '"' + arg.replace(/"/g, '""') + '"';
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}
