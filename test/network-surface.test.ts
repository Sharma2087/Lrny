// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// SECURITY.md promises that Lrny reaches the network only through the engine you chose, the speech model
// download and the links you open, and starts only a known set of programs. These tests keep that promise honest:
// a new way to reach the network, or a new program started, fails here until it is reviewed, added below and
// described in SECURITY.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { SPEECH_MODELS } from '../src/core/asr/models.ts';

const ROOT = join(import.meta.dirname, '..');

// Development-only code that never ships: live checks (excluded from packages) and the browser preview's mock.
const DEV_ONLY = [/^src\/main\/livecheck\//, /^src\/renderer\/mock-api\.ts$/, /^src\/renderer\/preview\.tsx$/];

// Module names in either quote style, with or without the node: prefix, imported or required.
const mod = (names: string) => new RegExp(`(?:from|require\\(|import\\()\\s*['"\`](?:node:)?(?:${names})['"\`]`);
const NETWORK = new RegExp(
  [
    /\bfetch\s*\(|fetchImpl\s*\(|net\.(?:fetch|request)\b|\bWebSocket\b|XMLHttpRequest|sendBeacon|\bEventSource\b|\.loadURL\s*\(|openExternal\s*\(/.source,
    mod('https?|http2|net|tls|dgram|dns|undici|@anthropic-ai\\/sdk|openai|@modelcontextprotocol\\/sdk\\/client[^\'"`]*').source,
  ].join('|'),
);
const PROGRAMS = new RegExp([mod('child_process').source, /utilityProcess/.source].join('|'));

/** Every file that can reach the network, and why that is allowed. */
const NETWORK_ALLOWED: Record<string, string> = {
  'src/core/llm/anthropic.ts': 'the Anthropic API engine, when you choose it (your key, your base URL)',
  'src/core/llm/openai.ts': 'the OpenAI-compatible engine, when you choose it (your endpoint: OpenAI, NIM, or a local model)',
  'src/core/asr/local-api.ts': 'opt-in loopback transcription only, no redirects or proxies, blocked in local-only mode',
  'src/core/asr/download.ts': 'the speech model download from huggingface.co',
  'src/main/link-player.ts': 'the links you paste into the player',
  'src/main/library-service.ts': 'net.fetch of file:// URLs: library files for the vl-file:// scheme, never the network',
  'src/main/index.ts': 'https:// links you click open in your own browser',
  'src/main/permissions.ts': 'opens the System Settings privacy panes',
  'src/main/user-guide.ts': 'opens only a clicked, listed provider reference from the bundled offline PDF in the default browser',
};

/** Every file that starts another program, and which. */
const PROGRAMS_ALLOWED: Record<string, string> = {
  'src/core/llm/proc.ts': 'the claude / codex CLIs you chose as the engine (read-only, answers only)',
  'src/core/llm/discover.ts': '`claude --version` / `codex --version`, to find the CLIs',
  'src/core/media/ffmpeg.ts': 'the bundled ffmpeg',
  'src/main/processing.ts': "Lrny's own CLI, for processing in a utility process",
  'src/main/engines.ts': "a terminal running the CLI's own sign-in, when you click Sign in",
};

async function sources(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sources(p)));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

async function filesMatching(re: RegExp): Promise<string[]> {
  const hits: string[] = [];
  for (const file of await sources(join(ROOT, 'src'))) {
    const rel = relative(ROOT, file).split('\\').join('/');
    if (DEV_ONLY.some((d) => d.test(rel))) continue;
    if (re.test(await readFile(file, 'utf8'))) hits.push(rel);
  }
  return hits.sort();
}

test('only the reviewed files can reach the network', async () => {
  const hits = await filesMatching(NETWORK);
  const unexpected = hits.filter((f) => !(f in NETWORK_ALLOWED));
  assert.deepEqual(unexpected, [], `new network access — review it, add it here and describe it in SECURITY.md: ${unexpected.join(', ')}`);
  const stale = Object.keys(NETWORK_ALLOWED).filter((f) => !hits.includes(f));
  assert.deepEqual(stale, [], 'allowed but no longer used — remove from the list');
});

test('only the reviewed files start other programs', async () => {
  const hits = await filesMatching(PROGRAMS);
  const unexpected = hits.filter((f) => !(f in PROGRAMS_ALLOWED));
  assert.deepEqual(unexpected, [], `new program started — review it, add it here and describe it in SECURITY.md: ${unexpected.join(', ')}`);
  const stale = Object.keys(PROGRAMS_ALLOWED).filter((f) => !hits.includes(f));
  assert.deepEqual(stale, [], 'allowed but no longer used — remove from the list');
});

test('the speech model downloads only from huggingface.co, over https, at a pinned revision with a known hash', () => {
  const files = SPEECH_MODELS.flatMap((m) => m.files);
  const urls = files.map((f) => f.url);
  assert.ok(urls.length > 0);
  for (const u of urls) assert.equal(new URL(u).origin, 'https://huggingface.co', u);
  for (const f of files) {
    assert.match(f.url, /\/resolve\/[0-9a-f]{40}\//, `${f.name} is pinned to a commit`);
    assert.ok(f.sha256 || f.gitSha1, `${f.name} is checked against a known hash`);
  }
});

test("the app's own pages can't reach the network: their Content-Security-Policy allows no remote origin", async () => {
  // http://localhost:* serves `npm run preview` in a plain browser; the packaged app loads its pages from files.
  const allowed = new Set(["'self'", "'none'", "'unsafe-inline'", 'data:', 'blob:', 'vl-file:', 'http://localhost:*']);
  for (const page of ['src/renderer/index.html', 'src/recorder/index.html', 'src/hud/index.html', 'src/renderer/teleprompter.html']) {
    const html = await readFile(join(ROOT, page), 'utf8');
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
    assert.ok(csp, `${page} has a Content-Security-Policy`);
    const directives: Record<string, string[]> = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]));
    assert.ok(directives['default-src'], `${page} sets default-src`);
    for (const [name, values] of Object.entries(directives)) {
      for (const v of values) assert.ok(allowed.has(v), `${page}: ${name} allows ${v}`);
    }
    assert.ok(!(directives['connect-src'] ?? directives['default-src']).includes('http://localhost:*'), `${page}: scripts can't connect anywhere but the page itself`);
  }
});

test('every request to an engine goes through the gate that masks and logs it (core/llm/audit.ts)', async () => {
  // Providers are created in a few places; only these may call generate(), and only wrapped in withAudit. The rest
  // ask for status or send the fixed test prompt.
  for (const file of await sources(join(ROOT, 'src'))) {
    const rel = relative(ROOT, file).split('\\').join('/');
    if (DEV_ONLY.some((d) => d.test(rel)) || rel === 'src/core/llm/index.ts') continue;
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (!/createProvider\(/.test(line) || /export function createProvider/.test(line)) continue;
      assert.ok(/withAudit\(|\.status\(\)|runTest\(/.test(line), `${rel}: a provider made outside the gate: ${line.trim()}`);
    }
  }
});

test('no source file names the places where Claude Code and Codex keep their sign-ins', async () => {
  // SECURITY.md: Claude.ai and ChatGPT sign-ins are never read, stored or proxied. The CLIs keep them; Lrny only
  // runs the CLIs. Anthropic bars another application from collecting or storing them; OpenAI tells account holders
  // never to share them. This catches the known file names only: it is a tripwire, not proof of behaviour.
  const STORES = /auth\.json|\.credentials\.json|Claude Code-credentials/;
  for (const file of await sources(join(ROOT, 'src'))) {
    const rel = relative(ROOT, file).split('\\').join('/');
    const hit = STORES.exec(await readFile(file, 'utf8'));
    assert.ok(!hit, `${rel} names a provider sign-in store (${hit?.[0]})`);
  }
  for (const sample of ["join(codexHome(env), 'auth.json')", "join(home, '.claude', '.credentials.json')", "'Claude Code-credentials'"]) assert.ok(STORES.test(sample), sample);
});

test('the network check itself catches the usual spellings', () => {
  for (const sample of ["import https from 'node:https';", 'import http from "http";', "const net = require('node:net');", "await import('undici')", 'electron.net.request(url)', "import Anthropic from '@anthropic-ai/sdk';"]) {
    assert.ok(NETWORK.test(sample), sample);
  }
  for (const sample of ['import { spawn } from "node:child_process";', "const cp = require('child_process');"]) assert.ok(PROGRAMS.test(sample), sample);
  assert.ok(!NETWORK.test("import { join } from 'node:path';"));
});
