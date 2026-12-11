// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Hand-off engine: writes each request to a folder and waits for an interactive agent (Claude Code, Codex, a person)
// to write the answer file. Nothing leaves this computer. Cancel stops the wait at once, even mid-poll.
import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { EngineConfig } from '../schemas.ts';
import { CancelledError, throwIfAborted } from '../util/abort.ts';
import { slugify, writeFileAtomic, writeJson } from '../util/fs.ts';
import { toPortableSchema, type JsonSchema } from './schema.ts';
import { assertImagesExist, extractJson, validateValue } from './structured.ts';
import { EngineError, type GenerateRequest, type GenerateResult, type LLMProvider, type ProviderCapabilities, type ProviderStatus } from './types.ts';

export const HANDOFF_REQUEST_SCHEMA = 'visuallearner/handoff-request@1';
export const HANDOFF_CAPABILITIES: ProviderCapabilities = { vision: true, maxImages: 50, concurrency: 1, local: true };

export interface HandoffOptions {
  env?: NodeJS.ProcessEnv;
  /** Slow poll in case fs.watch misses an event (network drives, some editors). Default 1000 ms. */
  pollMs?: number;
  /** How long an unparseable answer must stay unchanged before it counts as finished (not half-written). Default 1500 ms. */
  settleMs?: number;
}

export interface HandoffRequestFile {
  schema: typeof HANDOFF_REQUEST_SCHEMA;
  id: string;
  createdAt: string;
  schemaName: string;
  system: string;
  prompt: string;
  images: { id: string; path: string; mediaType: string }[];
  jsonSchema: JsonSchema;
  answerFile: string;
  errorsFile: string;
  instructions: string;
}

export function handoffPaths(dir: string, id: string) {
  const root = resolve(dir);
  return {
    request: join(root, 'requests', `${id}.json`),
    requestMd: join(root, 'requests', `${id}.md`),
    answer: join(root, 'answers', `${id}.json`),
    errors: join(root, 'answers', `${id}.errors.json`),
    rejected: (n: number) => join(root, 'answers', `${id}.rejected-${n}.json`),
  };
}

function instructionsFor(answerFile: string): string {
  return [
    'Answer this Lrny request yourself.',
    'Read `system` and `prompt`, and open every image file listed in `images` (the prompt refers to them by id).',
    `Write one JSON value that matches \`jsonSchema\` exactly to ${answerFile}: every key present, null when unknown, no extra keys, no comments or code fences.`,
    'Write it to a temporary file first and rename it into place, so Lrny never reads half a file.',
    'If Lrny rejects the answer it writes the problems to `errorsFile`; fix them and write the answer file again.',
  ].join('\n');
}

function requestMarkdown(r: HandoffRequestFile): string {
  return [
    `# Lrny request ${r.id}`,
    '',
    `Schema: \`${r.schemaName}\` · created ${r.createdAt}`,
    '',
    '## What to do',
    '',
    r.instructions,
    '',
    `Answer file: \`${r.answerFile}\``,
    '',
    '## System',
    '',
    r.system,
    '',
    '## Prompt',
    '',
    r.prompt,
    '',
    '## Images',
    '',
    ...(r.images.length ? r.images.map((i) => `- \`${i.id}\`: ${i.path}`) : ['(none)']),
    '',
    '## JSON Schema of the answer',
    '',
    '```json',
    JSON.stringify(r.jsonSchema, null, 2),
    '```',
    '',
  ].join('\n');
}

/**
 * Resolves with the text of `file` once it exists and parses as JSON — or, if it never parses, once it has stayed
 * unchanged for `settleMs`. Uses fs.watch on the folder plus a slow poll. Rejects with CancelledError the moment the
 * signal fires, including when it already has.
 */
export function waitForFile(file: string, opts: { signal?: AbortSignal; pollMs?: number; settleMs?: number } = {}): Promise<string> {
  const pollMs = opts.pollMs ?? 1000;
  const settleMs = opts.settleMs ?? 1500;
  const signal = opts.signal;
  return new Promise<string>((resolvePromise, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    let done = false;
    let checking = false;
    let again = false;
    let watcher: FSWatcher | null = null;
    let poll: NodeJS.Timeout | null = null;
    let debounce: NodeJS.Timeout | null = null;
    let invalidSince: { key: string; at: number } | null = null;

    const cleanup = () => {
      done = true;
      watcher?.close();
      if (poll) clearInterval(poll);
      if (debounce) clearTimeout(debounce);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const check = async (): Promise<void> => {
      if (done) return;
      if (checking) {
        again = true;
        return;
      }
      checking = true;
      try {
        let text: string;
        try {
          text = await readFile(file, 'utf8');
        } catch {
          return; // not there yet
        }
        if (done) return;
        try {
          JSON.parse(text);
          cleanup();
          resolvePromise(text);
          return;
        } catch {
          // Half-written, or really invalid: only give up on it once it stops changing.
        }
        const st = await stat(file).catch(() => null);
        if (done || !st) return;
        const key = `${st.size}:${st.mtimeMs}`;
        if (invalidSince?.key === key && Date.now() - invalidSince.at >= settleMs) {
          cleanup();
          resolvePromise(text);
          return;
        }
        if (invalidSince?.key !== key) invalidSince = { key, at: Date.now() };
        if (!debounce) debounce = setTimeout(() => ((debounce = null), void check()), settleMs);
      } finally {
        checking = false;
        if (again && !done) {
          again = false;
          void check();
        }
      }
    };

    try {
      watcher = watch(dirname(file), (_event, name) => {
        if (done) return;
        if (name && name.toString() !== basename(file)) return;
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => ((debounce = null), void check()), 40);
      });
      watcher.on('error', () => {
        watcher?.close();
        watcher = null;
      });
    } catch {
      watcher = null; // the poll still works
    }
    poll = setInterval(() => void check(), pollMs);
    void check();
  });
}

export class HandoffProvider implements LLMProvider {
  readonly id = 'handoff' as const;
  readonly model = 'handoff';
  readonly capabilities = HANDOFF_CAPABILITIES;
  readonly dir: string | null;
  private readonly pollMs: number;
  private readonly settleMs: number;

  constructor(config: EngineConfig, opts: HandoffOptions = {}) {
    this.dir = config.handoffDir ? resolve(config.handoffDir) : null;
    this.pollMs = opts.pollMs ?? 1000;
    this.settleMs = opts.settleMs ?? 1500;
  }

  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    throwIfAborted(req.signal);
    const dir = this.dir;
    if (!dir) throw new EngineError('No hand-off folder is set.', 'Choose a hand-off folder in Settings → Engines.');
    if (req.images.length > this.capabilities.maxImages) {
      throw new EngineError(`The hand-off engine accepts at most ${this.capabilities.maxImages} images per request.`, 'Lower the batch size, or pick another engine in Settings → Engines.');
    }
    await assertImagesExist(req.images);
    const jsonSchema = toPortableSchema(req.schema, req.schemaName);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    const id = `${stamp}-${slugify(req.schemaName, 24)}-${randomUUID().slice(0, 8)}`;
    const p = handoffPaths(dir, id);
    await mkdir(dirname(p.answer), { recursive: true });
    const request: HandoffRequestFile = {
      schema: HANDOFF_REQUEST_SCHEMA,
      id,
      createdAt: new Date().toISOString(),
      schemaName: req.schemaName,
      system: req.system,
      prompt: req.prompt,
      images: req.images.map((i) => ({ id: i.id, path: resolve(i.path), mediaType: i.mediaType })),
      jsonSchema,
      answerFile: p.answer,
      errorsFile: p.errors,
      instructions: instructionsFor(p.answer),
    };
    try {
      throwIfAborted(req.signal);
      await writeFileAtomic(p.requestMd, requestMarkdown(request));
      await writeJson(p.request, request);
      for (let round = 0; round < 2; round++) {
        const text = await waitForFile(p.answer, { signal: req.signal, pollMs: this.pollMs, settleMs: this.settleMs });
        let errors: string[];
        try {
          const v = validateValue(req.schema, extractJson(text));
          if (v.ok) {
            await rm(p.errors, { force: true }).catch(() => {});
            return { value: v.value, usage: { inputTokens: 0, outputTokens: 0 }, model: 'handoff', cached: false };
          }
          errors = v.errors;
        } catch (err) {
          errors = [(err as Error).message];
        }
        // Move the rejected answer aside so the corrected one can be written to the same name.
        await rename(p.answer, p.rejected(round + 1)).catch(() => rm(p.answer, { force: true }));
        await writeJson(p.errors, {
          id,
          errors,
          rejectedFile: p.rejected(round + 1),
          instructions: round === 0 ? `Fix these problems and write the corrected answer to ${p.answer} again.` : 'The corrected answer was rejected too; Lrny gave up on this request.',
        });
        if (round === 1) {
          throw new EngineError(`The hand-off answer for ${req.schemaName} did not match the schema: ${errors.slice(0, 4).join('; ')}`, `Fix the answer (see ${p.errors}) and process again.`);
        }
      }
      throw new Error('unreachable');
    } finally {
      // The request is finished (answered, rejected or cancelled); remove it so the agent doesn't pick it up again.
      void rm(p.request, { force: true }).catch(() => {});
      void rm(p.requestMd, { force: true }).catch(() => {});
    }
  }

  async status(): Promise<ProviderStatus> {
    const base = { version: null, binary: null, loginCommand: null, models: [] };
    if (!this.dir) return { ...base, ok: false, message: 'No hand-off folder is set', fix: 'Choose a hand-off folder in Settings → Engines.' };
    try {
      await mkdir(join(this.dir, 'requests'), { recursive: true });
      await mkdir(join(this.dir, 'answers'), { recursive: true });
      const st = await stat(this.dir);
      if (!st.isDirectory()) throw new Error('not a folder');
      return { ...base, ok: true, message: `Hand-off folder ${this.dir} — an agent answers requests/ into answers/`, fix: null };
    } catch (err) {
      return { ...base, ok: false, message: `The hand-off folder ${this.dir} cannot be used: ${(err as Error).message}`, fix: 'Choose a folder you can write to in Settings → Engines.' };
    }
  }
}

export function createHandoffProvider(config: EngineConfig, env?: NodeJS.ProcessEnv): HandoffProvider {
  return new HandoffProvider(config, { env });
}
