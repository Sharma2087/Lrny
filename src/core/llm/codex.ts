// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Codex engine: the person's own `codex` CLI sign-in, run with `codex exec` (read-only sandbox, no saved session,
// no user config). The prompt goes in on stdin, the schema and final message through temp files.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineConfig } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { childEnv, codexDefaultModel, codexModels, isOnPath, pickCodex, probeVersion, type FoundBinary } from './discover.ts';
import { runProcess, shellQuote, tail, type ProcResult } from './proc.ts';
import { toPortableSchema } from './schema.ts';
import { assertImagesExist, runStructured, type AttemptOutput } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMImage, type LLMProvider, type ProviderCapabilities, type ProviderStatus, type Usage } from './types.ts';

export interface CodexOptions {
  env?: NodeJS.ProcessEnv;
  /** Per-call limit (default 20 minutes). */
  timeoutMs?: number;
}

export const CODEX_CAPABILITIES: ProviderCapabilities = { vision: true, maxImages: 12, concurrency: 3, local: false };

const INSTALL_FIX = 'Install the ChatGPT desktop app (it bundles Codex) or run `npm install -g @openai/codex`, or set the path to the `codex` binary in Settings → Engines.';
const SIGN_IN_FIX = (cmd: string) => `Run \`${cmd}\` in Terminal, use your authorized Codex account, then try again.`;

/** Arguments for one `codex exec` call. The prompt is read from stdin (`-`). Exported for tests. */
export function codexArgs(opts: { model: string | null; images: readonly string[]; schemaFile: string; outFile: string; cwd: string }): string[] {
  return [
    'exec',
    '--ephemeral',
    '-s',
    'read-only',
    '--ignore-user-config',
    // The working folder is a fresh temp dir, not a git repo.
    '--skip-git-repo-check',
    '-C',
    opts.cwd,
    '--color',
    'never',
    ...(opts.model ? ['-m', opts.model] : []),
    ...opts.images.flatMap((p) => ['-i', p]),
    '--output-schema',
    opts.schemaFile,
    '-o',
    opts.outFile,
    '--json',
    '-',
  ];
}

/** Codex has no system-prompt flag: system text, then which attached image is which, then the prompt. */
export function codexPrompt(system: string, prompt: string, images: readonly LLMImage[]): string {
  const parts = [system.trim()];
  if (images.length) {
    parts.push(['Attached images, in order:', ...images.map((img, i) => `${i + 1}. ${img.id}`)].join('\n'));
  }
  parts.push(prompt);
  return parts.join('\n\n') + '\n';
}

export interface CodexEvents {
  usage: Usage;
  /** Text of the last agent_message item (the -o file is preferred). */
  lastMessage: string | null;
  /** Message of turn.failed / the last error event. */
  failure: string | null;
  errors: string[];
}

/** Reads `codex exec --json` events (JSON lines). */
export function parseCodexEvents(stdout: string): CodexEvents {
  const res: CodexEvents = { usage: { inputTokens: 0, outputTokens: 0 }, lastMessage: null, failure: null, errors: [] };
  for (const line of stdout.split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(s);
    } catch {
      continue;
    }
    if (ev.type === 'turn.completed' && ev.usage) {
      res.usage.inputTokens += num(ev.usage.input_tokens);
      res.usage.outputTokens += num(ev.usage.output_tokens);
    } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
      res.lastMessage = ev.item.text;
    } else if (ev.type === 'error' && typeof ev.message === 'string') {
      res.errors.push(unwrapMessage(ev.message));
    } else if (ev.type === 'turn.failed') {
      res.failure = unwrapMessage(typeof ev.error?.message === 'string' ? ev.error.message : JSON.stringify(ev.error ?? 'turn failed'));
    }
  }
  if (!res.failure && res.errors.length && res.lastMessage === null) res.failure = res.errors[res.errors.length - 1]!;
  return res;
}

/** Codex wraps API errors as a JSON string inside the message; dig out the human part. */
function unwrapMessage(m: string): string {
  try {
    const j = JSON.parse(m) as { error?: { message?: string }; message?: string };
    return j.error?.message ?? j.message ?? m;
  } catch {
    return m;
  }
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

const UNAUTHORIZED = /401 Unauthorized|not logged in|please (log|sign) in|login required|missing bearer/i;

export class CodexProvider implements LLMProvider {
  readonly id = 'codex' as const;
  readonly model: string;
  readonly capabilities = CODEX_CAPABILITIES;
  private readonly config: EngineConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly modelArg: string | null;
  private bin: Promise<FoundBinary | null> | null = null;

  constructor(config: EngineConfig, opts: CodexOptions = {}) {
    this.config = config;
    this.env = opts.env ?? process.env;
    this.timeoutMs = opts.timeoutMs ?? 20 * 60_000;
    this.modelArg = config.model ?? codexDefaultModel(this.env);
    this.model = this.modelArg ?? 'default';
  }

  binary(): Promise<FoundBinary | null> {
    if (!this.bin) {
      const explicit = this.config.binary;
      this.bin = explicit ? probeVersion(explicit, childEnv(this.env)).then((v) => ({ path: explicit, version: v ?? 'unknown' })) : pickCodex(this.env);
    }
    return this.bin;
  }

  loginCommand(bin: string | null): string {
    if (!bin || isOnPath(bin, 'codex', this.env)) return 'codex login';
    return `${shellQuote(bin)} login`;
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    const found = await this.binary();
    if (!found) throw new EngineError('Codex was not found on this computer.', INSTALL_FIX);
    await assertImagesExist(req.images);
    const jsonSchema = toPortableSchema(req.schema, req.schemaName);
    const env = childEnv(this.env);
    return runStructured(req, { label: 'Codex', maxImages: this.capabilities.maxImages }, async (prompt): Promise<AttemptOutput> => {
      const dir = await mkdtemp(join(tmpdir(), 'vl-codex-'));
      try {
        const schemaFile = join(dir, 'schema.json');
        const outFile = join(dir, 'last-message.txt');
        await writeFile(schemaFile, JSON.stringify(jsonSchema));
        const args = codexArgs({ model: this.modelArg, images: req.images.map((i) => i.path), schemaFile, outFile, cwd: dir });
        // A signed-out CLI retries for ~25 s before giving up; stop at the first 401 instead.
        let unauthorized = false;
        const local = new AbortController();
        const signal = req.signal ? AbortSignal.any([req.signal, local.signal]) : local.signal;
        let r: ProcResult;
        try {
          r = await runProcess(found.path, args, {
            env,
            cwd: dir,
            input: codexPrompt(req.system, prompt, req.images),
            signal,
            timeoutMs: this.timeoutMs,
            // Only Codex workflow drafts use this progress stream. Other engines can be silent by design.
            idleTimeoutMs: req.schemaName === 'workflow_graph' ? 5 * 60_000 : undefined,
            label: 'Codex',
            onStdoutLine: (line) => {
              if (!unauthorized && line.includes('"type":"error"') && UNAUTHORIZED.test(line)) {
                unauthorized = true;
                local.abort();
              }
            },
          });
        } catch (err) {
          if (unauthorized && !req.signal?.aborted) throw new EngineError('Codex is not signed in.', SIGN_IN_FIX(this.loginCommand(found.path)));
          throw err;
        }
        const ev = parseCodexEvents(r.stdout);
        let text: string | null = null;
        try {
          text = await readFile(outFile, 'utf8');
        } catch {
          text = null;
        }
        if (!text?.trim()) text = ev.lastMessage;
        if (r.code !== 0 || (!text && ev.failure)) throw this.toError(ev, r.code, r.stderr, found);
        return { text, usage: ev.usage, model: this.modelArg ?? 'codex' };
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  private toError(ev: CodexEvents, code: number | null, stderr: string, found: FoundBinary): EngineError {
    const detail = (ev.failure ?? ev.errors.at(-1) ?? tail(stderr)) || `exit ${code}`;
    if (UNAUTHORIZED.test(detail) || UNAUTHORIZED.test(stderr)) return new EngineError('Codex is not signed in.', SIGN_IN_FIX(this.loginCommand(found.path)));
    if (/model/i.test(detail) && /not supported|not found|does not exist|unknown model|requires a newer/i.test(detail)) {
      return new EngineError(
        `Codex ${found.version} cannot use model ${this.modelArg ?? '(default)'}: ${detail}`,
        'Update Codex (the newest `codex` on disk is used automatically), or pick another model for this role in Settings → Engines.',
      );
    }
    if (/usage limit|rate limit|429|too many requests/i.test(detail)) {
      return new EngineError(`Codex hit a usage limit: ${detail}`, 'Wait until your ChatGPT usage limit resets, or switch this role to another engine in Settings → Engines.', true);
    }
    return new EngineError(`Codex failed: ${detail}`, 'Try again; if it keeps failing, check that `codex exec "hi"` works in Terminal.', true);
  }

  async status(): Promise<ProviderStatus> {
    const models = codexModels(this.env).map((m) => m.slug);
    const found = await this.binary();
    if (!found) return { ok: false, message: 'Codex was not found.', fix: INSTALL_FIX, version: null, binary: null, loginCommand: 'codex login', models };
    const loginCommand = this.loginCommand(found.path);
    const base = { version: found.version, binary: found.path, loginCommand, models };
    try {
      const r = await runProcess(found.path, ['login', 'status'], { env: childEnv(this.env), timeoutMs: 20_000, label: 'Codex' });
      if (r.code === 0) {
        const output = r.stdout + r.stderr;
        const method = /api key/i.test(output) ? 'API key' : /chatgpt/i.test(output) ? 'ChatGPT' : null;
        return { ...base, ok: true, message: `Codex ${found.version} — ${method ? 'Logged in using ' + method : 'Signed in'}`, fix: null };
      }
      return { ...base, ok: false, message: `Codex ${found.version} — Not logged in`, fix: SIGN_IN_FIX(loginCommand) };
    } catch (err) {
      if (err instanceof EngineError) return { ...base, ok: false, message: err.message, fix: err.fix };
      throw err;
    }
  }
}

export function createCodexProvider(config: EngineConfig, env?: NodeJS.ProcessEnv): CodexProvider {
  return new CodexProvider(config, { env });
}

