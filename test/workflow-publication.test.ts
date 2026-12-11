// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishAutomation, publishProcessedPack } from '../src/core/pipeline/publish.ts';
import { readWorkflow, writeWorkflowJson } from '../src/core/library.ts';
import { withWorkflowWrite } from '../src/core/workflow-write.ts';
import { readAutomation } from '../src/core/export/automation.ts';
import { writePack } from '../src/core/export/pack.ts';
import { briefFor } from './brief-fixture.ts';
import { tempDir, triageWorkflow } from './export-fixture.test.ts';

test('a queued merge rechecks the committed revision inside the workflow lock', async () => {
  const library = await tempDir();
  const previous = triageWorkflow();
  await writePack(library, previous, { recordings: [] });
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const edit = withWorkflowWrite(library, previous.slug, async () => {
    entered.resolve();
    await finish.promise;
    await writeWorkflowJson(library, { ...previous, title: 'Reviewed by the owner', version: previous.version + 1 });
  });
  await entered.promise;
  const stale = publishProcessedPack(library, { ...previous, title: 'Generated replacement', version: previous.version + 1 }, previous, { recordings: [] });
  finish.resolve();
  await edit;
  assert.equal((await stale).saved, false);
  assert.equal((await readWorkflow(library, previous.slug)).title, 'Reviewed by the owner');
});

test('a late automation result preserves a newer approval and cannot put obsolete draft text back in the pack', async () => {
  const library = await tempDir();
  const before = triageWorkflow();
  const approved = { ...before, status: 'approved' as const, approvedAt: before.updatedAt, version: before.version + 1 };
  await writePack(library, approved, { recordings: [] });
  const fromDraft = briefFor(before);
  assert.equal(await publishAutomation(library, before, fromDraft), 0);
  assert.equal((await readWorkflow(library, before.slug)).status, 'approved');
  assert.equal((await readAutomation(library, before.slug))?.workflowVersion, approved.version);
  const edited = { ...approved, title: 'The owner changed this task', version: approved.version + 1 };
  await writeWorkflowJson(library, edited);
  assert.equal(await publishAutomation(library, before, briefFor(before, 'Obsolete input')), null);
  assert.deepEqual(await readWorkflow(library, before.slug), edited);
  assert.equal((await readAutomation(library, before.slug))?.brief.summary, fromDraft.brief.summary);
  assert.equal(existsSync(join(library, 'workflows', before.slug, 'questions.jsonl')), false);
});
