// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Shared structured-output plumbing for every provider: pull JSON out of model text, re-check it with zod, and retry
// once with the zod errors fed back. Also the schema-in-prompt instructions and image loading.
import { readFile, stat } from 'node:fs/promises';
import type { z } from 'zod';
import { throwIfAborted } from '../util/abort.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMImage, type Usage } from './types.ts';
import type { JsonSchema } from './schema.ts';

export class JsonExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonExtractError';
  }
}

/**
 * Finds the JSON answer in model text: the whole text, the inside of a ```json fence, or the outermost {…} object
 * (string-aware brace matching, so braces inside strings don't confuse it).
 */
export function extractJson(text: string): unknown {
  const s = text.trim().replace(/^﻿/, '');
  if (!s) throw new JsonExtractError('The answer was empty.');
  const direct = tryParse(s);
  if (direct.ok) return direct.value;
  for (const m of s.matchAll(/```(?:json|JSON)?[ \t]*\r?\n?([\s\S]*?)```/g)) {
    const inner = tryParse((m[1] ?? '').trim());
    if (inner.ok) return inner.value;
  }
  let best: unknown = undefined;
  let bestLen = -1;
  for (let i = s.indexOf('{'); i !== -1; i = s.indexOf('{', i + 1)) {
    const end = matchBrace(s, i);
    if (end === -1) continue;
    if (end - i <= bestLen) continue;
    const r = tryParse(s.slice(i, end + 1));
    if (r.ok) {
      best = r.value;
      bestLen = end - i;
      i = end; // anything inside this object is shorter
    }
  }
  if (bestLen >= 0) return best;
  throw new JsonExtractError('The answer did not contain a JSON object.');
}

function tryParse(s: string): { ok: true; value: unknown } | { ok: false } {
  if (!s || (s[0] !== '{' && s[0] !== '[')) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
}

/** Index of the brace that closes the one at `start`, or -1. */
function matchBrace(s: string, start: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return c === '}' ? i : -1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] };

/**
 * zod re-check of an answer. The portable schema turns optional keys into nullable ones, so a null where zod expects
 * an optional key is dropped and the value re-checked before it counts as an error.
 */
export function validateValue<T>(schema: z.ZodType<T>, value: unknown): Validation<T> {
  let current = value;
  for (let pass = 0; pass < 4; pass++) {
    const r = schema.safeParse(current);
    if (r.success) return { ok: true, value: r.data };
    let repaired = false;
    const next = structuredClone(current);
    for (const issue of r.error.issues) {
      if (issue.code !== 'invalid_type') continue;
      if (dropNullAt(next, issue.path)) repaired = true;
    }
    if (!repaired) return { ok: false, errors: formatIssues(r.error.issues) };
    current = next;
  }
  const last = schema.safeParse(current);
  return last.success ? { ok: true, value: last.data } : { ok: false, errors: formatIssues(last.error.issues) };
}

function dropNullAt(root: unknown, path: readonly PropertyKey[]): boolean {
  if (path.length === 0) return false;
  let node: unknown = root;
  for (const key of path.slice(0, -1)) {
    if (typeof node !== 'object' || node === null) return false;
    node = (node as Record<PropertyKey, unknown>)[key];
  }
  const last = path[path.length - 1]!;
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return false;
  const obj = node as Record<PropertyKey, unknown>;
  if (obj[last] !== null) return false;
  delete obj[last];
  return true;
}

export function formatIssues(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.slice(0, 30).map((i) => `${i.path.length ? i.path.map(String).join('.') : '(root)'}: ${i.message}`);
}

/** Instructions for engines without native structured output (or with schemas their strict mode rejects). */
export function schemaInPromptText(jsonSchema: JsonSchema): string {
  return [
    'Reply with exactly one JSON value that matches the JSON Schema below — no prose before or after it and no code fences.',
    'Every property in the schema is required. Use null when a value is unknown or not visible; never invent values. Add no other properties.',
    '',
    'JSON Schema:',
    JSON.stringify(jsonSchema),
  ].join('\n');
}

/** The prompt for the one retry: the original prompt plus what was wrong with the previous answer. */
export function retryPrompt(prompt: string, errors: readonly string[], previous: string | null): string {
  const prev = previous ? (previous.length > 12_000 ? previous.slice(0, 12_000) + '\n…(truncated)' : previous) : null;
  return [
    prompt,
    '',
    '---',
    'Your previous answer was rejected because it does not match the required schema:',
    ...errors.map((e) => `- ${e}`),
    ...(prev ? ['', 'Previous answer:', prev] : []),
    '',
    'Answer again with the complete corrected JSON. Keep everything that was right; fix only what the errors name.',
  ].join('\n');
}

/** One model call made by a provider; either `json` (native structured output) or `text` to extract it from. */
export interface AttemptOutput {
  json?: unknown;
  text?: string | null;
  usage: Usage;
  model: string;
}

export interface StructuredOptions {
  /** Engine name for error messages, e.g. "Codex". */
  label: string;
  maxImages?: number;
}

/**
 * Runs `attempt` with the request's prompt, validates the answer, and on failure runs it once more with the zod
 * errors appended. Token usage covers both calls. Throws EngineError when the second answer is still invalid.
 */
export async function runStructured<T>(
  req: GenerateRequest<T>,
  opts: StructuredOptions,
  attempt: (prompt: string, attemptNo: number) => Promise<AttemptOutput>,
): Promise<GenerateResult<T>> {
  throwIfAborted(req.signal);
  if (opts.maxImages !== undefined && req.images.length > opts.maxImages) {
    throw new EngineError(
      `${opts.label} accepts at most ${opts.maxImages} images per call, but ${req.images.length} were sent.`,
      'Lower the batch size for this engine, or pick an engine that accepts more images in Settings → Engines.',
    );
  }
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let prompt = req.prompt;
  let errors: string[] = [];
  for (let n = 0; n < 2; n++) {
    throwIfAborted(req.signal);
    const out = await attempt(prompt, n);
    usage.inputTokens += out.usage.inputTokens;
    usage.outputTokens += out.usage.outputTokens;
    let candidate: unknown = undefined;
    let have = false;
    if (out.json !== undefined && out.json !== null) {
      candidate = out.json;
      have = true;
    } else {
      try {
        candidate = extractJson(out.text ?? '');
        have = true;
      } catch (err) {
        errors = [(err as Error).message];
      }
    }
    if (have) {
      const v = validateValue(req.schema, candidate);
      if (v.ok) return { value: v.value, usage, model: out.model, cached: false, attempts: n + 1 };
      errors = v.errors;
    }
    if (n === 0) prompt = retryPrompt(req.prompt, errors, have ? JSON.stringify(candidate) : (out.text ?? null));
  }
  const err = new EngineError(
    `${opts.label} returned an answer that does not match the ${req.schemaName} schema, even after one retry: ${errors.slice(0, 4).join('; ')}`,
    'Process it again (finished stages are kept). If it keeps failing, choose a stronger model for this role in Settings → Engines.',
    true,
  );
  throw Object.assign(err, { attempts: 2 }); // both were sent (sent.jsonl counts them)
}

export interface LoadedImage {
  id: string;
  mediaType: LLMImage['mediaType'];
  path: string;
  base64: string;
}

/** Reads every image as base64, failing with a fixable error when a frame file is missing. */
export async function loadImages(images: readonly LLMImage[], signal?: AbortSignal): Promise<LoadedImage[]> {
  await assertImagesExist(images);
  const out: LoadedImage[] = [];
  for (const img of images) {
    throwIfAborted(signal);
    const data = await readFile(img.path);
    out.push({ id: img.id, mediaType: img.mediaType, path: img.path, base64: data.toString('base64') });
  }
  return out;
}

export async function assertImagesExist(images: readonly LLMImage[]): Promise<void> {
  for (const img of images) {
    try {
      const st = await stat(img.path);
      if (!st.isFile()) throw new Error('not a file');
    } catch {
      throw new EngineError(`The frame image ${img.id} is missing (${img.path}).`, 'Process the recording again so its frames are rendered again.');
    }
  }
}

/** Caption placed before each image so the prompt can refer to it by id. */
export function imageCaption(id: string): string {
  return `Image ${id}:`;
}
