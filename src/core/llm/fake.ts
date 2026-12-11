// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// In-memory engine for tests: answers come from a responder function, every call is recorded, answers are
// re-checked with the request's zod schema just like a real engine's.
import type { ProviderId } from '../schemas.ts';
import { throwIfAborted } from '../util/abort.ts';
import { validateValue } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMProvider, type ProviderCapabilities, type ProviderStatus, type Usage } from './types.ts';

export type FakeResponder = (req: GenerateRequest<unknown>, callIndex: number) => unknown | Promise<unknown>;

export interface FakeProviderOptions {
  id?: ProviderId;
  model?: string;
  capabilities?: Partial<ProviderCapabilities>;
  /** Usage reported per call (default 100 in / 10 out). */
  usage?: Usage;
}

export class FakeProvider implements LLMProvider {
  readonly id: ProviderId;
  readonly model: string;
  readonly capabilities: ProviderCapabilities;
  /** Every request, in call order. */
  readonly calls: GenerateRequest<unknown>[] = [];
  private readonly responder: FakeResponder;
  private readonly usage: Usage;

  constructor(responder: FakeResponder, opts: FakeProviderOptions = {}) {
    this.responder = responder;
    this.id = opts.id ?? 'fake';
    this.model = opts.model ?? 'fake-model';
    this.capabilities = { vision: true, maxImages: 50, concurrency: 4, local: true, ...opts.capabilities };
    this.usage = opts.usage ?? { inputTokens: 100, outputTokens: 10 };
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    const index = this.calls.length;
    this.calls.push(req as GenerateRequest<unknown>);
    const raw = await this.responder(req as GenerateRequest<unknown>, index);
    throwIfAborted(req.signal);
    const v = validateValue(req.schema, raw);
    if (!v.ok) throw new EngineError(`The fake engine's answer for ${req.schemaName} does not match the schema: ${v.errors.slice(0, 4).join('; ')}`, 'Fix the fake responder in the test.');
    return { value: v.value, usage: { ...this.usage }, model: this.model, cached: false };
  }

  async status(): Promise<ProviderStatus> {
    return { ok: true, message: 'Fake engine (tests)', fix: null, version: null, binary: null, loginCommand: null, models: [this.model] };
  }
}
