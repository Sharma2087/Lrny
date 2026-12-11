// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Finds the engine CLIs on disk and prepares the environment they run in.
// Codex: the newest working `codex` wins (servers gate models by CLI version; the copy bundled in an app can be old).
// Claude: the standalone CLI or the one the desktop app bundles. Results are cached per process.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { withoutStoredKeys } from '../util/env.ts';
import { claudeCodeRouting } from './destination.ts';

export interface FoundBinary {
  path: string;
  /** Version reported by `--version`, e.g. "0.163.0-alpha.10.2". */
  version: string;
}

export interface DiscoverOptions {
  platform?: NodeJS.Platform;
  /** Include fixed system locations (/Applications, /opt/homebrew, …). Tests turn this off. Default true. */
  system?: boolean;
  /** Timeout for each `--version` probe (default 5 s). */
  probeTimeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Environment for child CLIs
// ---------------------------------------------------------------------------

/**
 * Copy of env for spawning `claude` / `codex`: drops the API keys saved in Lrny (they belong to its own
 * engines), the parent Claude Code session's CLAUDE_CODE_* variables (and the CLAUDECODE marker), and
 * ANTHROPIC_BASE_URL when the parent routes auth through its host (CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH). Claude Code's
 * routing to another cloud (Bedrock, Vertex AI, Foundry…) is the user's own choice, so it is kept (engineDestination
 * names it).
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = withoutStoredKeys(env);
  const hostAuth = !!env.CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH;
  for (const key of Object.keys(out)) {
    if (key.startsWith('CLAUDE_CODE_') || key === 'CLAUDECODE' || key === 'CODEX_ACCESS_TOKEN' || key === 'ANTHROPIC_AUTH_TOKEN') delete out[key];
  }
  Object.assign(out, claudeCodeRouting(env));
  if (hostAuth) delete out.ANTHROPIC_BASE_URL;
  return out;
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Pulls the first semver-like version out of `--version` output ("codex-cli 0.163.0-alpha.10.2" → "0.163.0-alpha.10.2"). */
export function parseVersion(text: string): string | null {
  const m = /(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/.exec(text);
  return m ? m[1]! : null;
}

/** Semver comparison: numeric core first; a pre-release sorts before the release; pre-release parts compare numerically when both are numbers. */
export function compareVersions(a: string, b: string): number {
  const [coreA = '', preA] = splitVersion(a);
  const [coreB = '', preB] = splitVersion(b);
  const na = coreA.split('.').map((x) => Number(x) || 0);
  const nb = coreB.split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length, 3); i++) {
    const d = (na[i] ?? 0) - (nb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (preA === undefined && preB === undefined) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  const pa = preA.split('.');
  const pb = preB.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return Math.sign(d);
    } else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function splitVersion(v: string): [string, string | undefined] {
  const i = v.indexOf('-');
  return i === -1 ? [v, undefined] : [v.slice(0, i), v.slice(i + 1)];
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

function home(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}

function isExecutable(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Every match of `name` on PATH (PATHEXT on Windows), in PATH order. */
export function whichAll(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const out: string[] = [];
  for (const d of dirs) for (const e of exts) out.push(join(d, name + e));
  return out;
}

/** Where Codex may live, most specific first. Missing files are fine; only existing executables are probed. */
export function codexCandidates(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): string[] {
  const platform = opts.platform ?? process.platform;
  const h = home(env);
  const system = opts.system ?? true;
  const list: string[] = [...whichAll('codex', env, platform)];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(h, 'AppData', 'Local');
    const roaming = env.APPDATA || join(h, 'AppData', 'Roaming');
    list.push(
      join(h, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'bin', 'codex.exe'),
      join(h, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'bin', 'codex.cmd'),
      join(local, 'Programs', 'Codex', 'codex.exe'),
      join(local, 'Programs', 'ChatGPT', 'resources', 'codex-cli', 'bin', 'codex.exe'),
      join(roaming, 'npm', 'codex.cmd'),
      join(h, '.local', 'bin', 'codex.exe'),
    );
  } else {
    list.push(join(h, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'bin', 'codex'));
    if (system) {
      list.push(
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
        '/Applications/Codex.app/Contents/Resources/codex',
        join(h, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
      );
    }
    list.push(...globVersions(join(h, '.nvm', 'versions', 'node'), (v) => join(v, 'bin', 'codex')));
    if (system) list.push('/opt/homebrew/bin/codex', '/usr/local/bin/codex');
    list.push(join(h, '.local', 'bin', 'codex'));
  }
  return dedupe(list);
}

/** Where Claude Code may live: PATH, the standalone installers, and the desktop app's bundled CLI (newest version first). */
export function claudeCandidates(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): string[] {
  const platform = opts.platform ?? process.platform;
  const h = home(env);
  const system = opts.system ?? true;
  const list: string[] = [...whichAll('claude', env, platform)];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(h, 'AppData', 'Local');
    const roaming = env.APPDATA || join(h, 'AppData', 'Roaming');
    list.push(
      join(h, '.local', 'bin', 'claude.exe'),
      join(h, '.claude', 'local', 'claude.exe'),
      join(roaming, 'npm', 'claude.cmd'),
      ...desktopBundles(join(roaming, 'Claude', 'claude-code'), (dir) => [join(dir, 'claude.exe')]),
      ...desktopBundles(join(local, 'AnthropicClaude', 'claude-code'), (dir) => [join(dir, 'claude.exe')]),
    );
  } else {
    list.push(join(h, '.local', 'bin', 'claude'), join(h, '.claude', 'local', 'claude'));
    if (system) list.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
    if (platform === 'darwin') {
      list.push(
        ...desktopBundles(join(h, 'Library', 'Application Support', 'Claude', 'claude-code'), (dir) => [join(dir, 'claude.app', 'Contents', 'MacOS', 'claude'), join(dir, 'claude')]),
      );
    }
  }
  return dedupe(list);
}

/** `<root>/<version>/<hash>/…` layouts, newest version first. */
function desktopBundles(root: string, files: (dir: string) => string[]): string[] {
  const out: string[] = [];
  for (const versionDir of globVersions(root, (v) => v)) {
    let hashes: string[] = [];
    try {
      hashes = readdirSync(versionDir).filter((n) => !n.startsWith('.'));
    } catch {
      continue;
    }
    for (const hsh of hashes) out.push(...files(join(versionDir, hsh)));
  }
  return out;
}

/** Subfolders of `root` whose names are versions ("v20.19.0", "2.1.299"), newest first, mapped through `f`. */
function globVersions(root: string, f: (dir: string) => string): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(root).filter((n) => parseVersion(n) !== null);
  } catch {
    return [];
  }
  names.sort((a, b) => compareVersions(parseVersion(b)!, parseVersion(a)!));
  return names.map((n) => f(join(root, n)));
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}

/** Runs `<bin> --version` with a hard timeout; null when it fails, hangs or prints no version. */
export function probeVersion(bin: string, env: NodeJS.ProcessEnv, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    let child: ReturnType<typeof spawn>;
    try {
      const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
      child = shell
        ? spawn(`"${bin}" --version`, { shell: true, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        : spawn(bin, ['--version'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs);
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', () => {});
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code === 0 ? parseVersion(out) : null));
  });
}

async function probeAll(candidates: string[], env: NodeJS.ProcessEnv, opts: DiscoverOptions): Promise<FoundBinary[]> {
  const platform = opts.platform ?? process.platform;
  const existing = candidates.filter((p) => isExecutable(p, platform));
  const probeEnv = childEnv(env);
  const versions = await Promise.all(existing.map((p) => probeVersion(p, probeEnv, opts.probeTimeoutMs ?? 5000)));
  const found: FoundBinary[] = [];
  existing.forEach((p, i) => {
    const v = versions[i];
    if (v) found.push({ path: p, version: v });
  });
  // Newest first; among equal versions keep the search order (PATH before bundled copies). Array.sort is stable.
  return found.sort((a, b) => compareVersions(b.version, a.version));
}

const cache = new Map<string, Promise<FoundBinary[]>>();

function cacheKey(kind: string, env: NodeJS.ProcessEnv, opts: DiscoverOptions): string {
  return JSON.stringify([kind, env.PATH ?? env.Path, env.HOME, env.USERPROFILE, env.LOCALAPPDATA, env.APPDATA, opts.platform, opts.system]);
}

/** Forgets cached discovery results (after an install, or between tests). */
export function clearDiscoveryCache(): void {
  cache.clear();
}

/** Every Codex binary that runs, newest version first (broken ones — e.g. an npm shim missing its vendor binary — are skipped). */
export function findCodexBinaries(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): Promise<FoundBinary[]> {
  const key = cacheKey('codex', env, opts);
  let p = cache.get(key);
  if (!p) {
    p = probeAll(codexCandidates(env, opts), env, opts);
    cache.set(key, p);
  }
  return p;
}

/** The newest working Codex, or null. */
export async function pickCodex(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): Promise<FoundBinary | null> {
  return (await findCodexBinaries(env, opts))[0] ?? null;
}

/** Every Claude Code binary that runs, newest version first. */
export function findClaudeBinaries(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): Promise<FoundBinary[]> {
  const key = cacheKey('claude', env, opts);
  let p = cache.get(key);
  if (!p) {
    p = probeAll(claudeCandidates(env, opts), env, opts);
    cache.set(key, p);
  }
  return p;
}

/** The newest working Claude Code CLI, or null. */
export async function findClaudeBinary(env: NodeJS.ProcessEnv = process.env, opts: DiscoverOptions = {}): Promise<FoundBinary | null> {
  return (await findClaudeBinaries(env, opts))[0] ?? null;
}

/** True when `bin` is what a plain `name` resolves to on PATH (so a Terminal command can use the short name). */
export function isOnPath(bin: string, name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const first = whichAll(name, env, platform).find((p) => existsSync(p));
  return first === bin;
}

// ---------------------------------------------------------------------------
// Codex models (~/.codex/models_cache.json, written by the Codex CLI/app)
// ---------------------------------------------------------------------------

export interface CodexModelInfo {
  slug: string;
  displayName: string;
  /** Lower is more prominent; the Codex picker lists models in this order. */
  priority: number;
  vision: boolean;
}

export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || join(home(env), '.codex');
}

/**
 * The models Codex offers in its picker: entries with visibility "list" (hidden ones are internal), sorted by priority.
 * Empty when the cache file is missing or unreadable.
 */
export function codexModels(env: NodeJS.ProcessEnv = process.env): CodexModelInfo[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(codexHome(env), 'models_cache.json'), 'utf8'));
  } catch {
    return [];
  }
  const models = (raw as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const out: CodexModelInfo[] = [];
  for (const m of models as Record<string, unknown>[]) {
    if (!m || typeof m.slug !== 'string') continue;
    if (m.visibility !== undefined && m.visibility !== 'list') continue;
    if (m.supported_in_api === false) continue;
    const modalities = Array.isArray(m.input_modalities) ? (m.input_modalities as unknown[]) : null;
    out.push({
      slug: m.slug,
      displayName: typeof m.display_name === 'string' ? m.display_name : m.slug,
      priority: typeof m.priority === 'number' ? m.priority : 1000,
      vision: modalities ? modalities.includes('image') : true,
    });
  }
  return out.sort((a, b) => a.priority - b.priority);
}

/** The default model: the most prominent listed model that accepts images; null lets the CLI choose. */
export function codexDefaultModel(env: NodeJS.ProcessEnv = process.env): string | null {
  const models = codexModels(env);
  return (models.find((m) => m.vision) ?? models[0])?.slug ?? null;
}
