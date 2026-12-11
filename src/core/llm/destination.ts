// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Where an engine sends what it is given, in words a person can check, and the per-recording log of what was sent
// (`.vl/sent.jsonl`). Pure and zod-free: the renderer shows both.
import type { EngineConfig, ProviderId, Settings } from '../schemas.ts';

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface Destination {
  /** The engine, as Settings names it. */
  engine: string;
  /** Who receives screenshots and transcripts, and on whose account. */
  where: string;
  /** Nothing leaves this computer. */
  local: boolean;
}

function host(url: string | null, fallback: string): string {
  if (!url) return fallback;
  try {
    return new URL(url).host || fallback;
  } catch {
    return url;
  }
}

export function isLocalUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Claude Code's own switches to a cloud other than Anthropic's API, who receives the requests then, and the variable
 * that points that route at another endpoint (a company gateway, or the Foundry resource's own address).
 */
const CLAUDE_CODE_CLOUDS: [flag: string, where: string, endpoint: string][] = [
  ['CLAUDE_CODE_USE_BEDROCK', 'Amazon Bedrock, on your own AWS account', 'ANTHROPIC_BEDROCK_BASE_URL'],
  ['CLAUDE_CODE_USE_VERTEX', 'Google Vertex AI, on your own Google Cloud account', 'ANTHROPIC_VERTEX_BASE_URL'],
  ['CLAUDE_CODE_USE_FOUNDRY', 'Microsoft Foundry, on your own Azure account', 'ANTHROPIC_FOUNDRY_BASE_URL'],
  ['CLAUDE_CODE_USE_ANTHROPIC_AWS', 'Anthropic, through your own AWS account', 'ANTHROPIC_AWS_BASE_URL'],
  ['CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'Anthropic, through your own Google Cloud account', 'ANTHROPIC_GOOGLE_CLOUD_BASE_URL'],
  ['CLAUDE_CODE_USE_MANTLE', 'Amazon Bedrock Mantle, on your own AWS account', 'ANTHROPIC_BEDROCK_MANTLE_BASE_URL'],
];

/** The host of an endpoint set for a route, never its path, query or credentials; null when it can't be read. */
function endpointHost(value: string): string | null {
  try {
    return new URL(value).host || null;
  } catch {
    return null;
  }
}

/** Claude Code's routing variables (CLAUDE_CODE_USE_*, CLAUDE_CODE_SKIP_*_AUTH): the user's choice of cloud, kept for it. */
export function isClaudeCodeRouting(name: string): boolean {
  return CLAUDE_CODE_CLOUDS.some(([flag]) => flag === name) || /^CLAUDE_CODE_SKIP_(BEDROCK|VERTEX|FOUNDRY)_AUTH$/.test(name);
}

/** Just the routing variables that are switched on (values like "1", nothing secret): what the UI needs to name the cloud. */
export function claudeCodeRouting(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (isClaudeCodeRouting(k) && v && /^(1|true|yes)$/i.test(v)) out[k] = '1';
  return out;
}

/**
 * What the UI needs to name the destination: the routing switches, plus the origin (scheme and host only) of an
 * endpoint set for a route. Not for the CLI's environment: that keeps the person's own values (see childEnv).
 */
export function claudeCodeDisclosure(env: Record<string, string | undefined>): Record<string, string> {
  const out = claudeCodeRouting(env);
  for (const [, , endpoint] of CLAUDE_CODE_CLOUDS) {
    const value = env[endpoint];
    if (!value) continue;
    try {
      out[endpoint] = new URL(value).origin;
    } catch {
      out[endpoint] = 'custom';
    }
  }
  return out;
}

/**
 * Who receives Claude Code's requests, or null when no single route is switched on. A route pointed at another
 * endpoint is named by that endpoint's host, since the cloud's name alone would no longer say where the data goes.
 */
export function claudeCodeCloud(env: Record<string, string | undefined>): string | null {
  const on = claudeCodeRouting(env);
  const routes = CLAUDE_CODE_CLOUDS.filter(([name]) => on[name]);
  const route = routes.length === 2 && on.CLAUDE_CODE_USE_BEDROCK && on.CLAUDE_CODE_USE_MANTLE ? routes.find(([name]) => name === 'CLAUDE_CODE_USE_MANTLE')! : routes.length === 1 ? routes[0]! : null;
  if (!route) return null;
  const endpoint = env[route[2]];
  if (!endpoint) return route[1];
  const name = route[1].split(',')[0];
  const host = endpointHost(endpoint);
  return host ? `${host}, the endpoint set for ${name}` : `a custom endpoint set for ${name}`;
}

/** `env` is the environment the engine runs with, where it changes the destination (Claude Code routed to Bedrock). */
/**
 * What a person should know about their own account when they choose an engine that runs under it: which account is
 * used, that this follows the provider’s published rules as Lrny reads them, and that the provider decides. Lrny is
 * independent of both providers and gives no assurance for them. null for engines with no provider account of this kind.
 */
export function accountNote(provider: EngineConfig['provider']): string | null {
  if (provider === 'anthropic') {
    return 'Uses your own Anthropic API key, the route Anthropic documents for apps. Lrny is independent of Anthropic and gives no assurance on its behalf. Your agreement with Anthropic applies. If you are unsure, check with Anthropic.';
  }
  if (provider === 'claude-code') {
    return 'Runs your installed Claude Code on your own cloud account. It never uses a Claude subscription sign-in, in line with Anthropic’s credential rules for apps. Lrny is independent of Anthropic and gives no assurance on its behalf. Your agreement with Anthropic applies. If you are unsure, check with Anthropic.';
  }
  if (provider === 'codex') {
    return 'Runs your installed Codex CLI with the sign-in you gave it. OpenAI recommends API-key sign-in for automated use. Lrny is independent of OpenAI and gives no assurance on its behalf. Your agreement with OpenAI applies. If you are unsure, check with OpenAI.';
  }
  return null;
}

export function engineDestination(cfg: Pick<EngineConfig, 'provider' | 'baseUrl'>, env: Record<string, string | undefined> = {}): Destination {
  switch (cfg.provider) {
    case 'claude-code': {
      const cloud = claudeCodeCloud(env);
      return cloud
        ? { engine: 'Claude Code', where: `${cloud} (Claude Code is set to use it)`, local: false }
        : { engine: 'Claude Code', where: 'an approved Claude cloud provider once it is configured', local: false };
    }
    case 'codex':
      return { engine: 'Codex', where: 'OpenAI, through your own Codex CLI authentication (ChatGPT plan or API billing)', local: false };
    case 'anthropic':
      return { engine: 'Anthropic API', where: `Anthropic (${host(cfg.baseUrl, 'api.anthropic.com')}), with your API key`, local: false };
    case 'openai':
      return isLocalUrl(cfg.baseUrl)
        ? { engine: 'Local model', where: `a model running on this computer (${host(cfg.baseUrl, 'localhost')})`, local: true }
        : { engine: 'OpenAI-compatible API', where: `${host(cfg.baseUrl, 'api.openai.com')}, with your API key`, local: false };
    case 'handoff':
      // Lrny only writes files, but whatever agent answers them may send them on: it can't promise local.
      return { engine: 'Hand-off folder', where: 'a hand-off folder on this computer, then to whichever AI the agent you run there uses', local: false };
    default:
      return { engine: 'Test engine', where: 'nowhere (tests only)', local: true };
  }
}

/**
 * Checking an API engine asks its servers for the model list, so only the engines chosen for a role are checked, and
 * under "Keep everything on this computer" only local ones. The rest are shown unchecked, with nothing sent.
 */
export function statusCheckSkipped(id: ProviderId, cfg: Pick<EngineConfig, 'provider' | 'baseUrl'>, settings: Pick<Settings, 'localOnly' | 'engines'>, hasKey: boolean | null): { message: string; fix: string | null } | null {
  if (engineDestination(cfg).local) return null;
  if (settings.localOnly) return { message: 'Off: “Keep everything on this computer” is on.', fix: 'Turn it off in Settings → Privacy & data to use this engine.' };
  const chosen = settings.engines.reasoning.provider === id || settings.engines.perception.provider === id;
  if (chosen || (id !== 'anthropic' && id !== 'openai')) return null;
  return { message: hasKey ? 'Key saved. Checked once you choose this engine for a role.' : 'Not set up. Choose this engine for a role to set it up.', fix: null };
}

/** One model request, as logged when it is actually sent (answers served from the cache are not sent again). */
export interface SentRecord {
  at: string;
  /** Pipeline step, by the schema it asked for (meeting_notes, automation_brief, …). */
  purpose: string;
  engine: string;
  model: string | null;
  where: string;
  local: boolean;
  images: number;
  audioSeconds?: number;
  /** Characters of text (instructions + prompt). */
  characters: number;
  inputTokens: number;
  outputTokens: number;
  /** Times it was sent: a retry after an invalid answer sends it again. Missing in older logs (= 1). */
  attempts?: number;
  /** Why it failed, when it did; it may or may not have reached the engine. */
  failed?: string | null;
}

export interface SentSummary {
  requests: number;
  audioSeconds?: number;
  /** Of those, how many failed (they may not have reached the engine). */
  failed: number;
  images: number;
  characters: number;
  /** Distinct destinations, in first-use order. */
  where: { engine: string; where: string; local: boolean; requests: number }[];
  first: string | null;
  last: string | null;
}

export function summariseSent(records: readonly SentRecord[]): SentSummary {
  const where = new Map<string, SentSummary['where'][number]>();
  let audioSeconds = 0;
  let images = 0;
  let characters = 0;
  let requests = 0;
  let failed = 0;
  for (const r of records) {
    const n = r.attempts && r.attempts > 0 ? r.attempts : 1;
    requests += n;
    images += r.images * n;
    audioSeconds += (r.audioSeconds ?? 0) * n;
    characters += r.characters * n;
    if (r.failed) failed++;
    const k = `${r.engine}\u0000${r.where}`;
    const w = where.get(k) ?? { engine: r.engine, where: r.where, local: r.local, requests: 0 };
    w.requests += n;
    where.set(k, w);
  }
  return { requests, failed, images, characters, ...(audioSeconds ? { audioSeconds } : {}), where: [...where.values()], first: records[0]?.at ?? null, last: records.at(-1)?.at ?? null };
}

/** Everything else Lrny itself ever reaches over the network (Settings → Privacy & data lists it). */
export const OTHER_NETWORK_USE: readonly { what: string; detail: string }[] = [
  { what: 'Speech model download', detail: 'Once, from huggingface.co, when you click Download in Settings → Recording (or run `visuallearner models download`). It only downloads; nothing about you or your recordings is sent.' },
  { what: 'Links you open', detail: 'The link player loads only the pages you paste, signed in with whatever account you use there. Its sign-ins stay in the player and can be cleared.' },
  { what: 'Nothing else', detail: 'No Lrny account or server, no analytics, no crash reports, no update checks.' },
];
