// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// API keys saved in Lrny (OS keychain) reach its own processing child as a message (or on stdin) and are kept
// in these variables there, where the in-process Anthropic / OpenAI-compatible clients read them. No other program gets them.

export const STORED_KEY_ENV = { anthropic: 'VL_ANTHROPIC_API_KEY', openai: 'VL_OPENAI_API_KEY' } as const;

export function isStoredKeyEnv(name: string): boolean {
  return /^VL_(?:ANTHROPIC|OPENAI)_API_KEY(?:_[a-f0-9]{64})?$/.test(name);
}

export function dedicatedKeyEnv(name: string | null): string | null {
  return name && name !== 'OPENAI_API_KEY' && name !== 'ANTHROPIC_API_KEY' && !isStoredKeyEnv(name) ? name : null;
}

/** env without Lrny's stored keys: for every program it starts (claude, codex, ffmpeg…). */
export function withoutStoredKeys(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of Object.keys(out)) if (isStoredKeyEnv(name)) delete out[name];
  return out;
}

/**
 * Puts the stored keys the app handed over (`--keys-from-app`) into env. Only Lrny's own key variables are
 * taken; programs started from here get them removed again (withoutStoredKeys).
 */
export function applyStoredKeys(keys: unknown, env: NodeJS.ProcessEnv = process.env): void {
  const given = keys && typeof keys === 'object' ? (keys as Record<string, unknown>) : {};
  for (const [name, v] of Object.entries(given)) {
    if (isStoredKeyEnv(name) && typeof v === 'string' && v) env[name] = v;
  }
}

/** The same, as JSON on stdin: when another program, not the app, starts the CLI with `--keys-from-app`. */
export async function readStoredKeys(input: AsyncIterable<unknown>, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let text = '';
  for await (const chunk of input) text += String(chunk);
  applyStoredKeys(text.trim() ? JSON.parse(text) : {}, env);
}
