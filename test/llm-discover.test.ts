// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Finding the engine CLIs (newest working Codex, the desktop app's bundled Claude), the Codex default model, and the child env.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  childEnv,
  claudeCandidates,
  clearDiscoveryCache,
  codexCandidates,
  codexDefaultModel,
  codexModels,
  compareVersions,
  findClaudeBinaries,
  findClaudeBinary,
  findCodexBinaries,
  parseVersion,
  pickCodex,
} from '../src/core/llm/discover.ts';
import { accountNote, claudeCodeDisclosure, claudeCodeRouting, engineDestination } from '../src/core/llm/destination.ts';
import { installVersioned, tempDir, testEnv } from './fixtures/llm/helpers.ts';

test('childEnv strips the parent Claude Code session and its base URL only when host auth is on', () => {
  const env = {
    PATH: '/bin',
    HOME: '/h',
    CLAUDE_CODE_SESSION_ID: 'x',
    CLAUDE_CODE_ENTRYPOINT: 'desktop',
    CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1',
    CLAUDECODE: '1',
    ANTHROPIC_BASE_URL: 'http://proxy',
    ANTHROPIC_API_KEY: 'k',
    CODEX_ACCESS_TOKEN: 'synthetic-session',
    ANTHROPIC_AUTH_TOKEN: 'synthetic-session',
    CLAUDE_CONFIG_DIR: '/c',
  };
  const out = childEnv(env);
  assert.deepEqual(out, { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: '/c' });
  assert.equal(env.CLAUDE_CODE_SESSION_ID, 'x', 'the input is not modified');

  const noHost = childEnv({ CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_BASE_URL: 'http://mine' });
  assert.deepEqual(noHost, { ANTHROPIC_BASE_URL: 'http://mine' });

  assert.deepEqual(childEnv({ CLAUDE_CODE_USE_BEDROCK: 'yes', CLAUDE_CODE_USE_VERTEX: 'invalid', CLAUDE_CODE_USE_GATEWAY: '1' }), { CLAUDE_CODE_USE_BEDROCK: '1' });

  // Routing to Bedrock or Vertex is the user's choice of cloud: kept, and named as the destination.
  const bedrock = childEnv({ CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' });
  assert.deepEqual(bedrock, { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' });
  assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }, bedrock).where, /^Amazon Bedrock, on your own AWS account \(Claude Code is set to use it\)/);
  assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }, { CLAUDE_CODE_USE_VERTEX: '0' }).where, /once it is configured/);
  const foundry = childEnv({ CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_SKIP_FOUNDRY_AUTH: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'r', CLAUDE_CODE_ENTRYPOINT: 'desktop' });
  assert.deepEqual(foundry, { CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_SKIP_FOUNDRY_AUTH: '1', ANTHROPIC_FOUNDRY_RESOURCE: 'r' });
  assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }, foundry).where, /^Microsoft Foundry/);
  assert.deepEqual(claudeCodeRouting({ ...foundry, CLAUDE_CODE_USE_VERTEX: 'false', PATH: '/bin' }), { CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_SKIP_FOUNDRY_AUTH: '1' });

  // A route pointed at another endpoint (a company gateway) is named by that endpoint's host. The CLI keeps the
  // person's own value; the UI gets the origin only.
  const gateway = { CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://user:secret@gw.corp.example:8443/bedrock?token=abc' };
  assert.equal(childEnv(gateway).ANTHROPIC_BEDROCK_BASE_URL, gateway.ANTHROPIC_BEDROCK_BASE_URL);
  const shown = claudeCodeDisclosure(gateway);
  assert.deepEqual(shown, { CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BEDROCK_BASE_URL: 'https://gw.corp.example:8443' });
  for (const env of [gateway, shown]) {
    const where = engineDestination({ provider: 'claude-code', baseUrl: null }, env).where;
    assert.match(where, /^gw\.corp\.example:8443, the endpoint set for Amazon Bedrock \(Claude Code is set to use it\)/);
    assert.ok(!/secret|token|abc/.test(where), where);
  }
  const unreadable = { CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_BASE_URL: 'not a url' };
  assert.deepEqual(claudeCodeDisclosure(unreadable), { CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_BASE_URL: 'custom' });
  for (const env of [unreadable, claudeCodeDisclosure(unreadable)]) {
    assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }, env).where, /^a custom endpoint set for Google Vertex AI/);
  }
  // An endpoint set for a route that is not switched on changes nothing.
  assert.match(engineDestination({ provider: 'claude-code', baseUrl: null }, { CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_VERTEX_BASE_URL: 'https://x.example' }).where, /^Amazon Bedrock, on your own AWS account/);
});

test('versions parse from --version output and compare as semver (pre-releases sort before releases)', () => {
  assert.equal(parseVersion('codex-cli 0.163.0-alpha.10.2\n'), '0.163.0-alpha.10.2');
  assert.equal(parseVersion('2.1.299 (Claude Code)'), '2.1.299');
  assert.equal(parseVersion('v20.19.0'), '20.19.0');
  assert.equal(parseVersion('nothing'), null);
  const sorted = ['0.163.0-alpha.10.2', '0.9.0', '0.163.0', '0.163.0-alpha.2', '0.163.0-beta.1', '1.0.0', '0.163.1'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.9.0', '0.163.0-alpha.2', '0.163.0-alpha.10.2', '0.163.0-beta.1', '0.163.0', '0.163.1', '1.0.0']);
});

test('pickCodex picks the newest codex that runs, skipping broken and hanging ones', async () => {
  clearDiscoveryCache();
  const root = tempDir();
  const home = join(root, 'home');
  const pathA = join(root, 'pathA');
  const pathB = join(root, 'pathB');
  const pathHang = join(root, 'pathHang');
  installVersioned(pathA, 'codex', '0.163.0-alpha.10.2');
  const newest = installVersioned(pathB, 'codex', '0.163.0');
  installVersioned(pathHang, 'codex', 'hang');
  // The app-server copy and an nvm npm shim whose vendor binary is missing (as on this Mac).
  installVersioned(join(home, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'bin'), 'codex', '0.150.0');
  installVersioned(join(home, '.nvm', 'versions', 'node', 'v20.19.0', 'bin'), 'codex', 'broken');
  installVersioned(join(home, '.nvm', 'versions', 'node', 'v22.1.0', 'bin'), 'codex', 'broken');
  // Only this Node on PATH (the fakes need it), so a codex installed on the host can't win the pick.
  const env = testEnv({ HOME: home, PATH: [pathA, pathHang, pathB, dirname(process.execPath)].join(delimiter) });

  const candidates = codexCandidates(env, { system: false });
  assert.ok(candidates.indexOf(join(pathA, 'codex')) < candidates.indexOf(join(home, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'bin', 'codex')));
  assert.ok(candidates.indexOf(join(home, '.nvm', 'versions', 'node', 'v22.1.0', 'bin', 'codex')) < candidates.indexOf(join(home, '.nvm', 'versions', 'node', 'v20.19.0', 'bin', 'codex')));

  const started = Date.now();
  // The fakes are Node scripts, which can take seconds to start on a busy machine: the timeout leaves them room.
  // The hanging one never answers, so any finite bound shows it was cut off.
  const found = await findCodexBinaries(env, { system: false, probeTimeoutMs: 4000 });
  assert.ok(Date.now() - started < 15000, 'a hanging binary is cut off by the probe timeout');
  const mine = found.filter((f) => f.path.startsWith(root));
  assert.deepEqual(
    mine.map((f) => f.version),
    ['0.163.0', '0.163.0-alpha.10.2', '0.150.0'],
  );
  const pick = await pickCodex(env, { system: false, probeTimeoutMs: 4000 });
  assert.ok(pick);
  assert.equal(pick.version, '0.163.0');
  assert.equal(pick.path, newest);
  // Cached per process: the same promise result without probing again.
  assert.equal(await findCodexBinaries(env, { system: false, probeTimeoutMs: 1500 }), found);
});

test('codexDefaultModel takes the most prominent listed model that accepts images', () => {
  const codexHome = tempDir();
  assert.equal(codexDefaultModel({ CODEX_HOME: codexHome }), null, 'no cache file: let the CLI choose');
  writeFileSync(
    join(codexHome, 'models_cache.json'),
    JSON.stringify({
      client_version: '0.163.0',
      models: [
        { slug: 'internal-review', visibility: 'hide', priority: 0, input_modalities: ['text', 'image'] },
        { slug: 'older-sol', visibility: 'list', priority: 6, input_modalities: ['text', 'image'] },
        { slug: 'text-only', visibility: 'list', priority: 1, input_modalities: ['text'] },
        { slug: 'best-sol', display_name: 'Best Sol', visibility: 'list', priority: 2, input_modalities: ['text', 'image'] },
      ],
    }),
  );
  const env = { CODEX_HOME: codexHome };
  assert.deepEqual(
    codexModels(env).map((m) => m.slug),
    ['text-only', 'best-sol', 'older-sol'],
  );
  assert.equal(codexDefaultModel(env), 'best-sol');
  // CODEX_HOME defaults to ~/.codex.
  mkdirSync(join(codexHome, 'h', '.codex'), { recursive: true });
  writeFileSync(join(codexHome, 'h', '.codex', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'home-model', visibility: 'list', priority: 1 }] }));
  assert.equal(codexDefaultModel({ HOME: join(codexHome, 'h') }), 'home-model');
});

test('findClaudeBinary finds the desktop app bundle and prefers its newest version', { skip: process.platform !== 'darwin' }, async () => {
  clearDiscoveryCache();
  const home = tempDir();
  const bundles = join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  const older = join(bundles, '2.1.9', 'aaaa', 'claude.app', 'Contents', 'MacOS');
  const newer = join(bundles, '2.1.299', '4fa9694b7975', 'claude.app', 'Contents', 'MacOS');
  installVersioned(older, 'claude', '2.1.9');
  const want = installVersioned(newer, 'claude', '2.1.299');
  const env = testEnv({ HOME: home, PATH: process.env.PATH ?? '' });
  const candidates = claudeCandidates(env, { system: false }).filter((c) => c.startsWith(home));
  assert.ok(candidates.indexOf(join(newer, 'claude')) < candidates.indexOf(join(older, 'claude')), 'newest version first');
  const found = (await findClaudeBinaries(env, { system: false })).filter((f) => f.path.startsWith(home));
  assert.deepEqual(
    found.map((f) => [f.path, f.version]),
    [
      [want, '2.1.299'],
      [join(older, 'claude'), '2.1.9'],
    ],
  );
  const best = await findClaudeBinary(env, { system: false });
  assert.ok(best);
  if (best.path.startsWith(home)) assert.equal(best.path, want); // a real, newer claude on PATH may win elsewhere
});

test('Windows candidates use LOCALAPPDATA / APPDATA and .cmd shims', () => {
  const env = { USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', PATH: '' };
  const codex = codexCandidates(env, { platform: 'win32' });
  assert.ok(codex.some((c) => c.endsWith(join('npm', 'codex.cmd')) && c.includes('Roaming')));
  assert.ok(codex.some((c) => c.includes('Local') && c.endsWith('codex.exe')));
  const claude = claudeCandidates(env, { platform: 'win32' });
  assert.ok(claude.some((c) => c.endsWith(join('.local', 'bin', 'claude.exe'))));
  assert.ok(claude.some((c) => c.endsWith(join('npm', 'claude.cmd'))));
});

test('engines that run under a provider account say whose account, whose terms, and that Lrny gives no assurance', () => {
  for (const [provider, owner] of [['anthropic', 'Anthropic'], ['claude-code', 'Anthropic'], ['codex', 'OpenAI']] as const) {
    const note = accountNote(provider)!;
    assert.match(note, new RegExp(`independent of ${owner} and gives no assurance on its behalf`), provider);
    assert.match(note, new RegExp(`Your agreement with ${owner} applies\\. If you are unsure, check with ${owner}\\.$`), provider);
    assert.ok(!/\b(guarantee|approved by|endorsed by|certified|permitted by)\b/i.test(note), provider);
  }
  assert.match(accountNote('claude-code')!, /never uses a Claude subscription sign-in/);
  assert.match(accountNote('codex')!, /OpenAI recommends API-key sign-in/);
  for (const provider of ['openai', 'handoff', 'fake'] as const) assert.equal(accountNote(provider), null, provider);
});
