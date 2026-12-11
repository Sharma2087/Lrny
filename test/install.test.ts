// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Installing packs into agent skill folders under a temp HOME and CODEX_HOME — never the real ones.
import { briefFor } from './brief-fixture.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExportError } from '../src/core/export/errors.ts';
import { ROUTER_SLUG, writeLibraryIndex } from '../src/core/export/index-files.ts';
import {
  MARKER_FILE,
  autoInstallApproved,
  installRouterSkill,
  installWorkflow,
  installedTargets,
  readMarker,
  refreshInstalled,
  refreshInstalledRouter,
  uninstallRouterSkill,
  uninstallWorkflow,
} from '../src/core/export/install.ts';
import { readReviewChanges, refreshPack, saveReviewBaseline, writePack } from '../src/core/export/pack.ts';
import { syncWorkflow } from '../src/core/export/index.ts';
import { readWorkflow } from '../src/core/library.ts';
import type { Workflow } from '../src/core/schemas.ts';
import { fakeRecording, tempDir, triageWorkflow } from './export-fixture.test.ts';

const SLUG = 'triage-a-failed-build';

async function setup(wf: Workflow = triageWorkflow()) {
  const library = await tempDir('vl-lib-');
  const home = await tempDir('vl-home-');
  const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, 'codex-home') };
  await writePack(library, wf, { recordings: [await fakeRecording(library)] });
  const dirs = {
    claude: join(home, '.claude', 'skills', SLUG),
    codex: join(home, 'codex-home', 'skills', SLUG),
    agents: join(home, '.agents', 'skills', SLUG),
  };
  return { library, home, env, dirs };
}

const approved = () => triageWorkflow({ status: 'approved', approvedAt: '2026-10-02T00:00:00.000Z' });

test('installs an approved pack into all three targets with a marker (Codex honours CODEX_HOME)', async () => {
  const { library, env, dirs } = await setup(approved());
  const result = await installWorkflow(library, SLUG, ['claude', 'codex', 'agents'], { env });
  assert.deepEqual(result.map((r) => r.target), ['claude', 'codex', 'agents']);
  for (const dir of Object.values(dirs)) {
    assert.ok(existsSync(join(dir, 'SKILL.md')), dir);
    assert.ok(existsSync(join(dir, 'workflow.json')));
    assert.ok(existsSync(join(dir, 'references', 'steps.md')));
    assert.ok(!existsSync(join(dir, 'frames')));
    assert.ok(!existsSync(join(dir, 'references', 'transcript.md')));
    const marker = JSON.parse(await readFile(join(dir, MARKER_FILE), 'utf8'));
    assert.equal(marker.tool, 'visuallearner');
    assert.equal(marker.slug, SLUG);
    assert.equal(marker.version, 1);
    assert.equal(marker.status, 'approved');
    assert.equal(marker.library, library);
    assert.equal(marker.source, join(library, 'workflows', SLUG));
    assert.ok(!Number.isNaN(Date.parse(marker.installedAt)));
    assert.ok(!(await readdir(dir)).some((f) => f.includes('vl-part')));
    assert.ok(!(await readdir(join(dir, '..'))).some((f) => f.startsWith('.')), 'no temp folders left behind');
  }
  assert.deepEqual(await installedTargets(SLUG, env), ['claude', 'codex', 'agents']);
});

test('a draft remains local, even from a caller using the old confirmation option', async () => {
  const { library, env, dirs } = await setup();
  await assert.rejects(installWorkflow(library, SLUG, ['claude'], { env }), (e: unknown) => {
    assert.ok(e instanceof ExportError);
    assert.equal(e.code, 'draft');
    assert.match(e.message, /Approve it/);
    assert.match(e.message, /approv/i);
    return true;
  });
  assert.ok(!existsSync(dirs.claude));
  const oldOptions = { env, confirmDraft: true };
  await assert.rejects(installWorkflow(library, SLUG, ['claude'], oldOptions), /Approve/);
  assert.ok(!existsSync(dirs.claude));
});

test('a hand-written skill folder of the same name is never overwritten or removed', async () => {
  const { library, env, dirs } = await setup(approved());
  await mkdir(dirs.claude, { recursive: true });
  await writeFile(join(dirs.claude, 'SKILL.md'), 'hand-written');
  await assert.rejects(installWorkflow(library, SLUG, ['codex', 'claude'], { env }), (e: unknown) => e instanceof ExportError && e.code === 'conflict' && e.message.includes(dirs.claude) && /rename/.test(e.message));
  assert.equal(await readFile(join(dirs.claude, 'SKILL.md'), 'utf8'), 'hand-written');
  assert.ok(!existsSync(dirs.codex), 'conflicts are checked before anything is copied');
  await assert.rejects(uninstallWorkflow(SLUG, ['claude'], env), (e: unknown) => e instanceof ExportError && e.code === 'conflict');
  assert.equal(await readFile(join(dirs.claude, 'SKILL.md'), 'utf8'), 'hand-written');
  assert.deepEqual(await installedTargets(SLUG, env), []);
  // A marker for another slug does not make the folder ours either.
  await writeFile(join(dirs.claude, MARKER_FILE), JSON.stringify({ tool: 'visuallearner', slug: 'other' }));
  await assert.rejects(installWorkflow(library, SLUG, ['claude'], { env }), (e: unknown) => e instanceof ExportError && e.code === 'conflict');
});

test('uninstall removes only marked folders and reports where it removed from', async () => {
  const { library, env, dirs } = await setup(approved());
  await installWorkflow(library, SLUG, ['claude', 'agents'], { env });
  assert.deepEqual(await uninstallWorkflow(SLUG, ['claude', 'codex', 'agents'], env), ['claude', 'agents']);
  assert.ok(!existsSync(dirs.claude));
  assert.ok(!existsSync(dirs.agents));
  assert.ok(existsSync(join(dirs.claude, '..')), 'the skills folder itself stays');
  assert.deepEqual(await installedTargets(SLUG, env), []);
});

test('editing a workflow refreshes its installed copies', async () => {
  const { library, env, dirs } = await setup(approved());
  await installWorkflow(library, SLUG, ['claude', 'codex'], { env });
  const wf = await readWorkflow(library, SLUG);
  await refreshPack(library, { ...wf, title: 'Triage a red build', version: 2 });
  const r = await refreshInstalled(library, SLUG, env);
  assert.deepEqual(r.refreshed, ['claude', 'codex']);
  assert.match(await readFile(join(dirs.claude, 'SKILL.md'), 'utf8'), /^# Triage a red build$/m);
  assert.equal((await readMarker(dirs.codex))?.version, 2);
  assert.ok(!existsSync(dirs.agents), 'targets where it was not installed stay untouched');
});

test('an installed approved copy is not replaced by a draft', async () => {
  const { library, env, dirs } = await setup(approved());
  await installWorkflow(library, SLUG, ['claude'], { env });
  const wf = await readWorkflow(library, SLUG);
  await refreshPack(library, { ...wf, status: 'draft', approvedAt: null, title: 'Merged draft', version: 3 });
  const r = await refreshInstalled(library, SLUG, env);
  assert.deepEqual(r.refreshed, []);
  assert.equal(r.skipped[0]?.target, 'claude');
  assert.match(r.skipped[0]?.reason ?? '', /Approve it again/);
  assert.ok(!(await readFile(join(dirs.claude, 'SKILL.md'), 'utf8')).includes('Merged draft'));
});

test('auto-install: drafts wait, approved workflows install with the router skill, conflicts are skipped', async () => {
  const draft = await setup();
  const skipped = await autoInstallApproved(draft.library, SLUG, ['claude'], draft.env);
  assert.deepEqual(skipped.installed, []);
  assert.match(skipped.skipped[0]?.reason ?? '', /once it is approved/);
  assert.ok(!existsSync(draft.dirs.claude));

  const { library, env, dirs, home } = await setup(approved());
  await writeLibraryIndex(library);
  await mkdir(dirs.agents, { recursive: true });
  await writeFile(join(dirs.agents, 'SKILL.md'), 'mine');
  const r = await autoInstallApproved(library, SLUG, ['claude', 'agents'], env);
  assert.deepEqual(r.installed, ['claude']);
  assert.equal(r.skipped[0]?.target, 'agents');
  assert.deepEqual(r.router, ['claude']);
  assert.ok(existsSync(join(home, '.claude', 'skills', ROUTER_SLUG, 'SKILL.md')));
  assert.equal(await readFile(join(dirs.agents, 'SKILL.md'), 'utf8'), 'mine');
});

test('router skill installs, refreshes and uninstalls with a marker', async () => {
  const { library, env, home } = await setup(approved());
  await installRouterSkill(library, ['codex'], env);
  const dir = join(home, 'codex-home', 'skills', ROUTER_SLUG);
  assert.match(await readFile(join(dir, 'SKILL.md'), 'utf8'), /^---\nname: using-recorded-workflows\n/);
  assert.equal((await readMarker(dir))?.kind, 'router');
  await writeLibraryIndex(library);
  assert.deepEqual(await refreshInstalledRouter(library, env), ['codex']);
  assert.match(await readFile(join(dir, 'SKILL.md'), 'utf8'), /Triage a failed build \(approved\)/);
  assert.deepEqual(await uninstallRouterSkill(['codex', 'claude'], env), ['codex']);
  assert.ok(!existsSync(dir));
});

test('syncWorkflow rewrites the pack and index, then refreshes and auto-installs', async () => {
  const { library, env, dirs } = await setup(approved());
  await installWorkflow(library, SLUG, ['claude'], { env });
  const wf = await readWorkflow(library, SLUG);
  const r = await syncWorkflow(library, { ...wf, title: 'Synced title', version: 4 }, { env, autoInstall: ['agents'] });
  assert.deepEqual(r.refreshed.refreshed, ['claude']);
  assert.deepEqual(r.autoInstalled?.installed, ['agents']);
  assert.match(await readFile(join(library, 'INDEX.md'), 'utf8'), /### Synced title/);
  assert.match(await readFile(join(dirs.agents, 'SKILL.md'), 'utf8'), /^# Synced title$/m);
  assert.equal((await readMarker(dirs.claude))?.version, 4);
});

test('bad targets and slugs are refused with a fix', async () => {
  const { library, env } = await setup(approved());
  await assert.rejects(installWorkflow(library, SLUG, ['cursor'], { env }), (e: unknown) => e instanceof ExportError && e.code === 'invalid-target' && /claude, codex or agents/.test(e.message));
  await assert.rejects(installWorkflow(library, '../../etc', ['claude'], { env }), (e: unknown) => e instanceof ExportError && e.code === 'invalid-slug');
  await assert.rejects(installWorkflow(library, 'missing', ['claude'], { env }), (e: unknown) => e instanceof ExportError && e.code === 'no-workflow');
  await assert.rejects(uninstallWorkflow('..', ['claude'], env), (e: unknown) => e instanceof ExportError && e.code === 'invalid-slug');
});

test('the previous approved text can be reviewed after a merge and never travels with an installed skill', async () => {
  const wf = approved();
  const { library, env, dirs } = await setup(wf);
  await saveReviewBaseline(library, wf);
  const next = { ...wf, status: 'draft' as const, approvedAt: null, title: 'New title', version: wf.version + 1 };
  await refreshPack(library, next);
  const d = await readReviewChanges(library, next);
  assert.deepEqual(d?.workflow, [{ label: 'Title', before: wf.title, after: 'New title' }]);
  const approvedAgain = { ...next, status: 'approved' as const };
  await refreshPack(library, approvedAgain);
  assert.equal(await readReviewChanges(library, next), null, 'reapproval clears the old history');
  await saveReviewBaseline(library, approvedAgain);
  await installWorkflow(library, SLUG, ['claude'], { env });
  assert.ok(!existsSync(join(dirs.claude, 'review-baseline.json')));
});

test('legacy drafts without saved approval history have no inferred comparison', async () => {
  const wf = triageWorkflow();
  const { library } = await setup(wf);
  assert.equal(await readReviewChanges(library, wf), null);
});

test('a stale draft brief stays out of the installed skill and a current brief is rebuilt from its reviewed workflow', async () => {
  const wf = { ...approved(), version: 3 };
  const { library, env, dirs } = await setup(wf);
  const dir = join(library, 'workflows', wf.slug);
  await writeFile(join(dir, 'AUTOMATION.md'), 'Unreviewed old step');
  await writeFile(join(dir, 'automation.json'), JSON.stringify(briefFor({ ...wf, version: 2 }, 'Unreviewed old step')));
  await installWorkflow(library, wf.slug, ['claude'], { env });
  for (const name of ['AUTOMATION.md', 'automation.json']) assert.equal(existsSync(join(dirs.claude, name)), false);
  assert.doesNotMatch(await readFile(join(dirs.claude, 'SKILL.md'), 'utf8'), /AUTOMATION\.md/);
  await writeFile(join(dir, 'automation.json'), JSON.stringify(briefFor(wf, 'Current reviewed task')));
  await refreshInstalled(library, wf.slug, env);
  assert.match(await readFile(join(dirs.claude, 'AUTOMATION.md'), 'utf8'), /Current reviewed task/);
  assert.doesNotMatch(await readFile(join(dirs.claude, 'AUTOMATION.md'), 'utf8'), /Unreviewed old step/);
});

test('personal agent bundles contain only reviewed resources and preserve later user edits during refresh and removal', async () => {
  const { library, env, dirs } = await setup(approved());
  const src = join(library, 'workflows', SLUG);
  await writeFile(join(src, 'team-notes.md'), 'private note');
  await mkdir(join(src, 'scripts'));
  await writeFile(join(src, 'scripts', 'example.txt'), 'private example');
  await installWorkflow(library, SLUG, ['agents'], { env });
  const folder = dirs.agents;
  for (const item of ['team-notes.md', 'scripts', 'frames', 'references/transcript.md', 'references/timeline.md']) {
    assert.equal(existsSync(join(folder, item)), false, item);
  }
  assert.doesNotMatch(await readFile(join(folder, 'SKILL.md'), 'utf8'), /references\/transcript\.md|\[frames\/\]/);
  await writeFile(join(folder, 'SKILL.md'), 'owner edit');
  const refreshed = await refreshInstalled(library, SLUG, env);
  assert.deepEqual(refreshed.refreshed, []);
  assert.match(refreshed.skipped[0]?.reason ?? '', /preserved/i);
  await assert.rejects(installWorkflow(library, SLUG, ['agents'], { env }), /preserved/i);
  await assert.rejects(uninstallWorkflow(SLUG, ['agents'], env), /preserved/i);
  assert.equal(await readFile(join(folder, 'SKILL.md'), 'utf8'), 'owner edit');
});
