// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The one interface every engine implements. Providers live next to this file; the pipeline only sees LLMProvider.
import type { z } from 'zod';
import type { EngineConfig, ProviderId } from '../schemas.ts';

export interface LLMImage {
  /** Stable id the prompt refers to (e.g. a frame id); shown to the model as a caption before the image. */
  id: string;
  /** Absolute path to a JPEG/PNG on disk. */
  path: string;
  mediaType: 'image/jpeg' | 'image/png';
}

export interface GenerateRequest<T> {
  system: string;
  prompt: string;
  images: LLMImage[];
  /** zod schema the answer must satisfy; converted to the portable JSON-schema subset for the model. */
  schema: z.ZodType<T>;
  /** Name for the schema (used by APIs that want one, and for request files). */
  schemaName: string;
  audioSeconds?: number;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface GenerateResult<T> {
  value: T;
  usage: Usage;
  model: string;
  /** True when served from the response cache. */
  cached: boolean;
  /** Requests sent to get this answer: a retry after an invalid answer sends it again (default 1). */
  attempts?: number;
}

export interface ProviderCapabilities {
  vision: boolean;
  maxImages: number;
  /** How many generate() calls may run at once. */
  concurrency: number;
  /** True when nothing leaves this computer (local endpoint or hand-off). */
  local: boolean;
}

export interface ProviderStatus {
  ok: boolean;
  /** Short human summary, e.g. "Claude Code 2.1.299 — signed in". */
  message: string;
  /** How to fix it when not ok, e.g. "Run `claude auth login` in Terminal". */
  fix: string | null;
  version: string | null;
  binary: string | null;
  /** Command that opens this engine's own login in a terminal; Lrny never touches tokens. */
  loginCommand: string | null;
  models: string[];
}

export interface LLMProvider {
  readonly id: ProviderId;
  readonly model: string;
  readonly capabilities: ProviderCapabilities;
  /** Read-only lookup for saved, validated responses. A miss never starts a model. */
  lookup?<T>(req: GenerateRequest<T>): Promise<GenerateResult<T> | null>;
  generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>>;
  status(): Promise<ProviderStatus>;
}

/** Raised for failures the person can act on; `fix` always says how. */
export class EngineError extends Error {
  fix: string;
  retryable: boolean;
  constructor(message: string, fix: string, retryable = false) {
    super(message);
    this.name = 'EngineError';
    this.fix = fix;
    this.retryable = retryable;
  }
}

export type ProviderFactory = (config: EngineConfig, env?: NodeJS.ProcessEnv) => LLMProvider;
