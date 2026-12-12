// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Build precisely the files an approved workflow makes available to a consuming agent.
import { accessManifest, ACCESS_FILE } from './service-access.ts';
import { copyFile, lstat, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { redactDeep } from '../secrets.ts';
import type { Automation, Workflow } from '../schemas.ts';
import { writeFileAtomic, writeJson } from '../util/fs.ts';
import { assessRehearsal } from '../understanding.ts';
import { readAutomation, renderAutomationMd } from './automation.ts';
import { framePath, isSafeSegment } from './common.ts';
import { renderMermaid } from './mermaid.ts';
import { citedFrames, packDir, PACK_FILES } from './pack.ts';
import { renderKnowledgeMd, renderStepsMd } from './references.ts';
import { renderSkillMd } from './skill.ts';

export function currentBrief(wf: Workflow, brief: Automation | null): brief is Automation {
  return wf.status === 'approved' && brief !== null && brief.slug === wf.slug && brief.workflowVersion === wf.version;
}

/** Optional source material is named by the approved graph, with regular directories on the whole source path. */
async function copyRecordingFile(pack: string, dest: string, rel: string): Promise<boolean> {
  let parent = pack;
  const parts = rel.split('/');
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    if (!(await lstat(parent).catch(() => null))?.isDirectory()) return false;
  }
  if (!(await lstat(join(pack, rel)).catch(() => null))?.isFile()) return false;
  await mkdir(dirname(join(dest, rel)), { recursive: true });
  await copyFile(join(pack, rel), join(dest, rel));
  return true;
}

export async function writeApprovedInstructions(library: string, wf: Workflow, dest: string, skillFile: string, withJson: boolean, recordingMaterial = false, project: string | null = null, knowledgeSkill?: string): Promise<void> {
  if (wf.status !== 'approved') throw new Error('Only approved workflows can be published to agents.');
  const pack = packDir(library, wf.slug);
  if (!(await lstat(pack)).isDirectory()) throw new Error('The workflow source must be a regular folder.');
  const regular = async (file: string) => (await lstat(join(pack, file)).catch(() => null))?.isFile();
  const brief = await regular(PACK_FILES.automationJson) ? await readAutomation(library, wf.slug) : null;
  const current = currentBrief(wf, brief);
  const reviewed = redactDeep(wf);
  const frames = new Set<string>();
  const recordingFiles = new Set<string>();
  if (recordingMaterial) {
    for (const ref of [PACK_FILES.timeline, PACK_FILES.transcript]) {
      if (await copyRecordingFile(pack, dest, ref)) recordingFiles.add(ref);
    }
    for (const { recordingId, frameId } of citedFrames(reviewed)) {
      if (!isSafeSegment(recordingId) || !isSafeSegment(frameId)) continue;
      for (const rel of [framePath(recordingId, frameId), framePath(recordingId, frameId, true)]) {
        if (await copyRecordingFile(pack, dest, rel)) frames.add(rel);
      }
    }
    if (frames.size) recordingFiles.add('frames/');
  }

  await writeJson(join(dest, ACCESS_FILE), accessManifest(reviewed, project));
  await writeJson(join(dest, PACK_FILES.json), reviewed);
  await writeFileAtomic(join(dest, PACK_FILES.mermaid), renderMermaid(reviewed));
  await writeFileAtomic(join(dest, PACK_FILES.steps), renderStepsMd(reviewed, { frames }));
  await writeFileAtomic(join(dest, PACK_FILES.knowledge), renderKnowledgeMd(reviewed));
  await writeFileAtomic(join(dest, skillFile), renderSkillMd(reviewed, { automation: current, recordingFiles, accessFile: true, knowledgeSkill }));
  if (current) {
    await writeFileAtomic(join(dest, PACK_FILES.automation), renderAutomationMd(reviewed, redactDeep(brief)));
    if (withJson) {
      const dryRun = brief.dryRun ? assessRehearsal(wf, brief.dryRun).run : null;
      await writeJson(join(dest, PACK_FILES.automationJson), redactDeep({ ...brief, dryRun }));
    }
  }
}
