// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Anthropic API engine (@anthropic-ai/sdk): streamed, strict structured output via output_config.format, and
// server-side refusal fallbacks. Schemas with more unions than strict mode allows go in the prompt instead.
import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlockParam, BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { requestKey } from '../engine-credentials.ts';
import type { EngineConfig } from '../schemas.ts';
import { CancelledError, throwIfAborted } from '../util/abort.ts';
import { ANTHROPIC_MAX_UNIONS, countUnions, toPortableSchema, type JsonSchema } from './schema.ts';
import { imageCaption, loadImages, runStructured, schemaInPromptText, type AttemptOutput, type LoadedImage } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMProvider, type ProviderCapabilities, type ProviderStatus } from './types.ts';

export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5';
/** `fallbacks: "default"` needs this beta header (the array form uses server-side-fallback-2026-06-01). */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const ANTHROPIC_CAPABILITIES: ProviderCapabilities = { vision: true, maxImages: 20, concurrency: 4, local: false };

const KEY_FIX = 'Add an Anthropic API key in Settings → Engines';

export interface AnthropicOptions {
  env?: NodeJS.ProcessEnv;
  /** Override the API host (tests, proxies). Default: config.baseUrl, else https://api.anthropic.com. */
  baseURL?: string;
  maxTokens?: number;
}

/** Whether the schema can go into strict output_config, or must be described in the prompt. */
export function useStrictOutput(jsonSchema: JsonSchema): boolean {
  return countUnions(jsonSchema) <= ANTHROPIC_MAX_UNIONS;
}

/** The request body for one call. Exported for tests. */
export function anthropicRequest(opts: {
  model: string;
  system: string;
  prompt: string;
  images: readonly LoadedImage[];
  jsonSchema: JsonSchema;
  strict: boolean;
  maxTokens: number;
}): BetaMessageStreamParams {
  const content: BetaContentBlockParam[] = [];
  for (const img of opts.images) {
    content.push({ type: 'text', text: imageCaption(img.id) });
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } });
  }
  content.push({ type: 'text', text: opts.strict ? opts.prompt : `${opts.prompt}\n\n${schemaInPromptText(opts.jsonSchema)}` });
  return {
    model: opts.model,
    max_tokens: opts.maxTokens,
    system: opts.system,
    messages: [{ role: 'user', content }],
    betas: [FALLBACK_BETA],
    fallbacks: 'default',
    ...(opts.strict ? { output_config: { format: { type: 'json_schema', schema: opts.jsonSchema } } } : {}),
  };
}

export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic' as const;
  readonly model: string;
  readonly capabilities = ANTHROPIC_CAPABILITIES;
  private readonly config: EngineConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly baseURL: string;
  private readonly maxTokens: number;
  private client: Anthropic | null = null;
  /** Schemas the strict mode rejected once; they go in the prompt from then on. */
  private readonly promptOnly = new Set<string>();

  constructor(config: EngineConfig, opts: AnthropicOptions = {}) {
    this.config = config;
    this.env = opts.env ?? process.env;
    this.model = config.model || ANTHROPIC_DEFAULT_MODEL;
    // Explicit so the SDK never picks up a parent process's ANTHROPIC_BASE_URL (Claude Code sets one for itself).
    this.baseURL = opts.baseURL ?? config.baseUrl ?? 'https://api.anthropic.com';
    this.maxTokens = opts.maxTokens ?? 64_000;
  }

  private api(): Anthropic {
    const key = requestKey('anthropic', this.baseURL, this.config.apiKeyEnv, this.env);
    if (!key) throw new EngineError(`No Anthropic API key is set for ${new URL(this.baseURL).origin}.`, KEY_FIX);
    this.client ??= new Anthropic({ apiKey: key, authToken: null, baseURL: this.baseURL, fetchOptions: { redirect: 'error' }, maxRetries: 2 });
    return this.client;
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    const client = this.api();
    const jsonSchema = toPortableSchema(req.schema, req.schemaName);
    const images = await loadImages(req.images, req.signal);
    return runStructured(req, { label: 'Anthropic API', maxImages: this.capabilities.maxImages }, async (prompt): Promise<AttemptOutput> => {
      let strict = useStrictOutput(jsonSchema) && !this.promptOnly.has(req.schemaName);
      for (;;) {
        const body = anthropicRequest({ model: this.model, system: req.system, prompt, images, jsonSchema, strict, maxTokens: this.maxTokens });
        try {
          const msg = await client.beta.messages.stream(body, { signal: req.signal }).finalMessage();
          return this.toOutput(msg);
        } catch (err) {
          if (strict && err instanceof Anthropic.BadRequestError && /schema|output_config|format/i.test(err.message)) {
            // The strict compiler rejected this schema (too complex); describe it in the prompt instead.
            this.promptOnly.add(req.schemaName);
            strict = false;
            continue;
          }
          throw this.toError(err, req.signal);
        }
      }
    });
  }

  private toOutput(msg: BetaMessage): AttemptOutput {
    if (msg.stop_reason === 'refusal') {
      const cat = msg.stop_details && 'category' in msg.stop_details ? ` (${String(msg.stop_details.category)})` : '';
      throw new EngineError(`The model declined this request${cat}.`, 'Try again, or switch this role to another engine in Settings → Engines.');
    }
    if (msg.stop_reason === 'max_tokens') {
      throw new EngineError('The answer was cut off at the output limit.', 'Send fewer images per call, or pick a model with a larger output limit in Settings → Engines.', true);
    }
    const text = msg.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('');
    const u = msg.usage;
    return {
      text,
      usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 },
      model: msg.model,
    };
  }

  private toError(err: unknown, signal?: AbortSignal): Error {
    if (signal?.aborted || err instanceof Anthropic.APIUserAbortError) return new CancelledError();
    if (err instanceof EngineError) return err;
    if (err instanceof Anthropic.AuthenticationError) return new EngineError('The Anthropic API key was rejected.', 'Check the Anthropic API key in Settings → Engines.');
    if (err instanceof Anthropic.PermissionDeniedError) return new EngineError(`The Anthropic API refused access: ${err.message}`, 'Check that the API key’s workspace may use this model, in the Anthropic Console.');
    if (err instanceof Anthropic.NotFoundError) return new EngineError(`Model ${this.model} was not found: ${err.message}`, 'Pick another model for this role in Settings → Engines.');
    if (err instanceof Anthropic.RateLimitError) return new EngineError('The Anthropic API is rate limiting this key.', 'Wait a minute and process again (finished stages are kept).', true);
    if (err instanceof Anthropic.BadRequestError) return new EngineError(`The Anthropic API rejected the request: ${err.message}`, 'Check the model chosen in Settings → Engines; if the request is too large, lower the frame cap.');
    if (err instanceof Anthropic.APIConnectionError) return new EngineError(`Could not reach the Anthropic API: ${err.message}`, 'Check your internet connection and try again.', true);
    if (err instanceof Anthropic.APIError) return new EngineError(`The Anthropic API failed (${err.status ?? 'error'}): ${err.message}`, 'Try again in a moment.', true);
    return err instanceof Error ? err : new Error(String(err));
  }

  async status(): Promise<ProviderStatus> {
    const base = { version: null, binary: null, loginCommand: null };
    try {
      if (!requestKey('anthropic', this.baseURL, this.config.apiKeyEnv, this.env)) return { ...base, ok: false, message: 'No Anthropic API key for this endpoint', fix: KEY_FIX, models: [ANTHROPIC_DEFAULT_MODEL] };
      const page = await this.api().models.list({ limit: 50 });
      const models = page.data.map((m) => m.id);
      return { ...base, ok: true, message: `Anthropic API — key works (${this.model})`, fix: null, models: models.length ? models : [ANTHROPIC_DEFAULT_MODEL] };
    } catch (err) {
      const e = this.toError(err);
      return { ...base, ok: false, message: e.message, fix: e instanceof EngineError ? e.fix : 'Try again in a moment.', models: [ANTHROPIC_DEFAULT_MODEL] };
    }
  }
}

export function createAnthropicProvider(config: EngineConfig, env?: NodeJS.ProcessEnv): AnthropicProvider {
  return new AnthropicProvider(config, { env });
}
