// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// OpenAI-compatible engine (OpenAI, NVIDIA NIM, Ollama, LM Studio, vLLM) over plain fetch to /chat/completions.
// Structured output: json_schema (strict) → json_object → schema in the prompt, stepping down when a server rejects a format.
import { requestKey } from '../engine-credentials.ts';
import type { EngineConfig } from '../schemas.ts';
import { CancelledError, sleep, throwIfAborted } from '../util/abort.ts';
import { toPortableSchema, type JsonSchema } from './schema.ts';
import { imageCaption, loadImages, runStructured, schemaInPromptText, type AttemptOutput, type LoadedImage } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMProvider, type ProviderCapabilities, type ProviderStatus } from './types.ts';

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
export type ResponseMode = 'json_schema' | 'json_object' | 'prompt';
const MODES: readonly ResponseMode[] = ['json_schema', 'json_object', 'prompt'];

export interface OpenAIOptions {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  /** Per-request limit (default 10 minutes). */
  timeoutMs?: number;
  /** Retries for 429 / 5xx / network errors (default 2). */
  retries?: number;
}

/** True for localhost, 127.0.0.1 and [::1] — nothing leaves this computer. */
export function isLocalUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

/** OpenAI wants ^[a-zA-Z0-9_-]{1,64}$ for json_schema names. */
function schemaName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'answer';
}

/** The chat/completions body for one call. Exported for tests. */
export function openaiRequest(opts: {
  model: string;
  system: string;
  prompt: string;
  images: readonly LoadedImage[];
  jsonSchema: JsonSchema;
  schemaName: string;
  mode: ResponseMode;
}): Record<string, unknown> {
  const text = opts.mode === 'json_schema' ? opts.prompt : `${opts.prompt}\n\n${schemaInPromptText(opts.jsonSchema)}`;
  const content: unknown[] = [];
  for (const img of opts.images) {
    content.push({ type: 'text', text: imageCaption(img.id) });
    content.push({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.base64}` } });
  }
  content.push({ type: 'text', text });
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.images.length ? content : text },
    ],
  };
  if (opts.mode === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: schemaName(opts.schemaName), strict: true, schema: opts.jsonSchema } };
  else if (opts.mode === 'json_object') body.response_format = { type: 'json_object' };
  return body;
}

class HttpError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body.slice(0, 500)}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

/** A 4xx that means "this server does not support that response_format" rather than a bad key or a rate limit. */
function rejectsFormat(err: unknown): boolean {
  return err instanceof HttpError && err.status >= 400 && err.status < 500 && ![401, 403, 404, 408, 429].includes(err.status);
}

export class OpenAIProvider implements LLMProvider {
  readonly id = 'openai' as const;
  readonly model: string;
  readonly capabilities: ProviderCapabilities;
  readonly baseUrl: string;
  private readonly config: EngineConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  /** The first response format that worked, per schema name (servers differ per schema too). */
  private readonly modeFor = new Map<string, ResponseMode>();

  constructor(config: EngineConfig, opts: OpenAIOptions = {}) {
    this.config = config;
    this.env = opts.env ?? process.env;
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10 * 60_000;
    this.retries = opts.retries ?? 2;
    this.baseUrl = (config.baseUrl || OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.model = config.model ?? '';
    this.capabilities = { vision: true, maxImages: 10, concurrency: 4, local: isLocalUrl(this.baseUrl) };
  }

  private headers(): Record<string, string> {
    const key = requestKey('openai', this.baseUrl, this.config.apiKeyEnv, this.env);
    if (!key && !this.capabilities.local) {
      throw new EngineError(`No API key is set for ${new URL(this.baseUrl).origin}.`, 'Add an API key for this endpoint in Settings → Engines.');
    }
    return { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  }

  /** One HTTP call with timeout, cancel and a short retry for 429 / 5xx / network failures. */
  private async request(path: string, init: { method: string; body?: string }, signal?: AbortSignal): Promise<unknown> {
    const headers = this.headers();
    for (let attempt = 0; ; attempt++) {
      throwIfAborted(signal);
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await this.fetchImpl(this.baseUrl + path, { method: init.method, headers, body: init.body, signal: combined, redirect: 'error' });
      } catch (err) {
        if (signal?.aborted) throw new CancelledError();
        if (timeout.aborted) throw new EngineError(`${this.baseUrl} did not answer within ${Math.round(this.timeoutMs / 1000)} s.`, 'Try again, or send fewer images per call.', true);
        if (attempt < this.retries) {
          await sleep(1000 * 4 ** attempt, signal);
          continue;
        }
        throw new EngineError(`Could not reach ${this.baseUrl}: ${(err as Error).message}`, this.capabilities.local ? 'Start the local model server (Ollama, LM Studio or vLLM) and try again.' : 'Check the endpoint URL and your internet connection.', true);
      }
      const text = await res.text().catch(() => '');
      if (res.ok) {
        try {
          return JSON.parse(text);
        } catch {
          throw new EngineError(`${this.baseUrl} returned something that is not JSON.`, 'Check that the base URL points at an OpenAI-compatible API (it usually ends in /v1).');
        }
      }
      if ((res.status === 429 || res.status >= 500) && attempt < this.retries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 1000 * 4 ** attempt, signal);
        continue;
      }
      throw new HttpError(res.status, text);
    }
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    if (!this.model) throw new EngineError(`No model is set for ${this.baseUrl}.`, 'Choose a model for this engine in Settings → Engines.');
    const jsonSchema = toPortableSchema(req.schema, req.schemaName);
    const images = await loadImages(req.images, req.signal);
    return runStructured(req, { label: this.label(), maxImages: this.capabilities.maxImages }, async (prompt): Promise<AttemptOutput> => {
      let i = MODES.indexOf(this.modeFor.get(req.schemaName) ?? 'json_schema');
      for (;;) {
        const mode = MODES[i]!;
        const body = openaiRequest({ model: this.model, system: req.system, prompt, images, jsonSchema, schemaName: req.schemaName, mode });
        try {
          const data = (await this.request('/chat/completions', { method: 'POST', body: JSON.stringify(body) }, req.signal)) as ChatResponse;
          this.modeFor.set(req.schemaName, mode);
          return this.toOutput(data);
        } catch (err) {
          if (rejectsFormat(err) && i < MODES.length - 1) {
            i++;
            continue;
          }
          throw this.toError(err);
        }
      }
    });
  }

  private label(): string {
    return this.capabilities.local ? `The local model server (${this.baseUrl})` : this.baseUrl;
  }

  private toOutput(data: ChatResponse): AttemptOutput {
    const choice = data.choices?.[0];
    const msg = choice?.message;
    if (msg?.refusal) throw new EngineError(`The model declined: ${msg.refusal}`, 'Try again, or pick another model for this role in Settings → Engines.');
    if (choice?.finish_reason === 'length') throw new EngineError('The answer was cut off at the output limit.', 'Send fewer images per call, or pick a model with a larger context in Settings → Engines.', true);
    const content = msg?.content;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
    return {
      text,
      usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
      model: data.model ?? this.model,
    };
  }

  private toError(err: unknown): Error {
    if (!(err instanceof HttpError)) return err instanceof Error ? err : new Error(String(err));
    const detail = extractErrorMessage(err.body) || `HTTP ${err.status}`;
    if (err.status === 401 || err.status === 403) return new EngineError(`${this.baseUrl} rejected the API key: ${detail}`, 'Check the API key for this endpoint in Settings → Engines.');
    if (err.status === 404) return new EngineError(`${this.baseUrl} has no model ${this.model} (or no /chat/completions): ${detail}`, 'Check the base URL and model name in Settings → Engines (for Ollama, `ollama pull <model>` first).');
    if (err.status === 429) return new EngineError(`${this.baseUrl} is rate limiting requests: ${detail}`, 'Wait a minute and process again (finished stages are kept).', true);
    if (err.status >= 500) return new EngineError(`${this.baseUrl} failed: ${detail}`, 'Try again in a moment; for a local server, check its log.', true);
    return new EngineError(`${this.baseUrl} rejected the request: ${detail}`, 'Check the model name in Settings → Engines; vision needs a model that accepts images.');
  }

  async status(): Promise<ProviderStatus> {
    const base = { version: null, binary: null, loginCommand: null };
    try {
      const data = (await this.request('/models', { method: 'GET' })) as { data?: { id?: string }[]; models?: { name?: string }[] };
      const models = (data.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === 'string');
      const ok = !!this.model;
      return {
        ...base,
        ok,
        message: ok ? `${this.baseUrl} — ${this.model}` : `${this.baseUrl} — no model chosen`,
        fix: ok ? null : 'Choose a model for this engine in Settings → Engines.',
        models,
      };
    } catch (err) {
      const e = err instanceof HttpError ? this.toError(err) : err;
      return { ...base, ok: false, message: (e as Error).message, fix: e instanceof EngineError ? e.fix : 'Check the endpoint URL in Settings → Engines.', models: [] };
    }
  }
}

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | { text?: string }[] | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function extractErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string; detail?: string };
    if (typeof j.error === 'string') return j.error;
    return j.error?.message ?? j.message ?? j.detail ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}

export function createOpenAIProvider(config: EngineConfig, env?: NodeJS.ProcessEnv): OpenAIProvider {
  return new OpenAIProvider(config, { env });
}
