// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Claude Code engine: the person's own cloud credentials and unmodified `claude` CLI, run headless with stream-json in and out.
// The CLI is isolated from the person's setup (no tools, settings, MCP servers, skills or saved sessions).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EngineConfig } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { childEnv, findClaudeBinary, probeVersion, type FoundBinary } from './discover.ts';
import { claudeCodeCloud } from './destination.ts';
import { runProcess, tail } from './proc.ts';
import { toPortableSchema, type JsonSchema } from './schema.ts';
import { imageCaption, loadImages, runStructured, type AttemptOutput, type LoadedImage } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMProvider, type ProviderCapabilities, type ProviderStatus, type Usage } from './types.ts';

export interface ClaudeCodeOptions {
  env?: NodeJS.ProcessEnv;
  /** Per-call limit (default 20 minutes). */
  timeoutMs?: number;
}

export const CLAUDE_CODE_CAPABILITIES: ProviderCapabilities = { vision: true, maxImages: 20, concurrency: 3, local: false };

const CLOUD_FIX = 'Select Anthropic API in Settings → Engines and add your organization’s API key, or configure Claude Code for a supported cloud provider.';
const INSTALL_FIX = 'Install Claude Code (https://claude.com/claude-code) or the Claude desktop app, or choose Anthropic API in Settings → Engines.';

/** Arguments for one headless call. Exported for tests. */
export function claudeArgs(opts: { jsonSchema: JsonSchema; system: string; model: string | null }): string[] {
  return [
    '--bare',
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    // `-p` with stream-json output refuses to run without --verbose (checked against claude 2.1.299 --help and a real run).
    '--verbose',
    '--json-schema',
    JSON.stringify(opts.jsonSchema),
    ...(opts.model ? ['--model', opts.model] : []),
    '--tools',
    '',
    '--system-prompt',
    opts.system,
    '--safe-mode',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
  ];
}

/** The single stream-json user message: each image captioned with its id, then the prompt. */
export function claudeInputMessage(prompt: string, images: readonly LoadedImage[]): string {
  const content: unknown[] = [];
  for (const img of images) {
    content.push({ type: 'text', text: imageCaption(img.id) });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } });
  }
  content.push({ type: 'text', text: prompt });
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

export interface ClaudeStreamResult {
  /** structured_output from the result event, or the StructuredOutput tool input. */
  json: unknown;
  text: string | null;
  usage: Usage;
  model: string | null;
  isError: boolean;
  /** e.g. "authentication_failed", "rate_limit" from the assistant message, or the result subtype. */
  errorKind: string | null;
  errorText: string | null;
  sawResult: boolean;
}

/** Reads the CLI's stream-json output (one JSON event per line). */
export function parseClaudeStream(stdout: string): ClaudeStreamResult {
  const res: ClaudeStreamResult = {
    json: undefined,
    text: null,
    usage: { inputTokens: 0, outputTokens: 0 },
    model: null,
    isError: false,
    errorKind: null,
    errorText: null,
    sawResult: false,
  };
  let toolJson: unknown = undefined;
  let lastText: string | null = null;
  for (const line of stdout.split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(s);
    } catch {
      continue;
    }
    if (ev.type === 'system' && ev.subtype === 'init' && typeof ev.model === 'string') res.model = ev.model;
    if (ev.type === 'assistant' && ev.message) {
      if (typeof ev.error === 'string') {
        res.errorKind = ev.error;
        res.isError = true;
      }
      for (const block of (ev.message.content ?? []) as Record<string, any>[]) {
        if (block.type === 'tool_use' && block.name === 'StructuredOutput' && block.input !== undefined) toolJson = block.input;
        if (block.type === 'text' && typeof block.text === 'string') lastText = block.text;
      }
      if (typeof ev.message.model === 'string' && ev.message.model !== '<synthetic>') res.model = ev.message.model;
    }
    if (ev.type === 'result') {
      res.sawResult = true;
      if (ev.is_error) res.isError = true;
      if (ev.is_error && !res.errorKind && typeof ev.subtype === 'string' && ev.subtype !== 'success') res.errorKind = ev.subtype;
      if (typeof ev.result === 'string') res.text = ev.result;
      if (ev.structured_output !== undefined && ev.structured_output !== null) res.json = ev.structured_output;
      const u = ev.usage ?? {};
      res.usage = {
        inputTokens: num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens),
        outputTokens: num(u.output_tokens),
      };
      const models = ev.modelUsage && typeof ev.modelUsage === 'object' ? Object.keys(ev.modelUsage) : [];
      if (models[0]) res.model = models[0];
    }
  }
  if (res.json === undefined && toolJson !== undefined) res.json = toolJson;
  if (res.text === null) res.text = lastText;
  if (res.isError) res.errorText = res.text ?? lastText;
  return res;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export class ClaudeCodeProvider implements LLMProvider {
  readonly id = 'claude-code' as const;
  readonly model: string;
  readonly capabilities = CLAUDE_CODE_CAPABILITIES;
  private readonly config: EngineConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private bin: Promise<FoundBinary | null> | null = null;

  constructor(config: EngineConfig, opts: ClaudeCodeOptions = {}) {
    this.config = config;
    this.env = childEnv(opts.env ?? process.env);
    // Cloud processing uses the configured cloud's credentials, including during CLI discovery.
    delete this.env.ANTHROPIC_API_KEY;
    delete this.env.ANTHROPIC_AUTH_TOKEN;
    delete this.env.ANTHROPIC_BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 20 * 60_000;
    this.model = config.model ?? 'default';
  }

  /** The binary from Settings, else the newest one discovered. */
  binary(): Promise<FoundBinary | null> {
    if (!this.bin) {
      const explicit = this.config.binary;
      this.bin = explicit
        ? probeVersion(explicit, this.env).then((version) => version ? { path: explicit, version } : null)
        : findClaudeBinary(this.env);
    }
    return this.bin;
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    if (!claudeCodeCloud(this.env)) throw new EngineError('Claude Code needs one configured cloud route for app processing.', CLOUD_FIX);
    const found = await this.binary();
    if (!found) throw new EngineError('Claude Code was not found on this computer.', INSTALL_FIX);
    const jsonSchema = toPortableSchema(req.schema, req.schemaName);
    const images = await loadImages(req.images, req.signal);
    const model = this.config.model;
    return runStructured(req, { label: 'Claude Code', maxImages: this.capabilities.maxImages }, async (prompt): Promise<AttemptOutput> => {
      // A fresh empty folder as the working directory, so nothing from the current project is picked up.
      const cwd = await mkdtemp(join(tmpdir(), 'vl-claude-'));
      try {
        const r = await runProcess(found.path, claudeArgs({ jsonSchema, system: req.system, model }), {
          env: this.env,
          cwd,
          input: claudeInputMessage(prompt, images),
          signal: req.signal,
          timeoutMs: this.timeoutMs,
          label: 'Claude Code',
        });
        const parsed = parseClaudeStream(r.stdout);
        if (parsed.isError || !parsed.sawResult) throw this.toError(parsed, r.code, r.stderr);
        return { json: parsed.json, text: parsed.text, usage: parsed.usage, model: parsed.model ?? model ?? 'claude' };
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  private toError(p: ClaudeStreamResult, code: number | null, stderr: string): EngineError {
    const detail = (p.errorText ?? tail(stderr) ?? '').trim();
    const all = `${p.errorKind ?? ''} ${detail} ${stderr}`;
    if (p.errorKind === 'authentication_failed' || /not logged in|please run \/login|invalid api key|oauth token/i.test(all)) {
      return new EngineError('Claude Code could not authenticate with the configured cloud provider.', CLOUD_FIX);
    }
    if (p.errorKind === 'rate_limit' || /rate.?limit|usage limit|limit reached/i.test(all)) {
      return new EngineError(`Claude Code hit a usage limit: ${detail || 'rate limited'}`, 'Wait until your Claude usage limit resets, or switch this role to another engine in Settings → Engines.', true);
    }
    if (/model/i.test(detail) && /not (found|available|supported)|invalid/i.test(detail)) {
      return new EngineError(`Claude Code rejected the model: ${detail}`, 'Pick another model for this role in Settings → Engines (or leave it on Default).');
    }
    if (!p.sawResult) {
      return new EngineError(
        `Claude Code stopped without an answer (exit ${code ?? 'signal'}): ${tail(stderr) || 'no output'}`,
        'Check that your cloud provider is configured for Claude Code and update Claude Code if it is old.',
        true,
      );
    }
    return new EngineError(`Claude Code failed: ${detail || p.errorKind || 'unknown error'}`, 'Try again; if it keeps failing, run `claude doctor` in Terminal.', true);
  }

  async status(): Promise<ProviderStatus> {
    const base = { version: null, binary: null, loginCommand: null, models: CLAUDE_MODEL_ALIASES };
    const cloud = claudeCodeCloud(this.env);
    if (!cloud) return { ...base, ok: false, message: 'Choose a cloud route for app processing.', fix: CLOUD_FIX };
    const found = await this.binary();
    if (!found) return { ...base, ok: false, message: 'Claude Code was not found.', fix: INSTALL_FIX };
    return { ...base, version: found.version, binary: found.path, ok: true, message: `Configured for ${cloud}. Test the connection to verify access.`, fix: null };
  }
}

/** Model names `claude --model` accepts besides full ids. */
export const CLAUDE_MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'];

export function createClaudeCodeProvider(config: EngineConfig, env?: NodeJS.ProcessEnv): ClaudeCodeProvider {
  return new ClaudeCodeProvider(config, { env });
}
