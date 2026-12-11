// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { readProject, projectRecordingIds } from './projects.ts';
import { listWorkflows } from './library.ts';
import { getProjectHandoff, listHandoffs } from './meeting-store.ts';
import { knowledgePackFileName, compileKnowledgePack } from './export/knowledge-pack.ts';
import { hashValue } from './util/fs.ts';
import type { ProjectKnowledgeFile } from '../shared/api.ts';

/** Build a transportable snapshot from approved material in one project. */
export async function projectKnowledgeFile(library: string, slug: string, includeSources = false, includeOwners = false): Promise<ProjectKnowledgeFile> {
  const names = await listHandoffs(library, slug);
  const [project, recordingIds, workflows, handoffs] = await Promise.all([
    readProject(library, slug), projectRecordingIds(library, slug), listWorkflows(library),
    Promise.all(names.map(row => getProjectHandoff(library, slug, row.name))),
  ]);
  const now = new Date();
  const name = knowledgePackFileName(project, now);
  const { text, counts } = compileKnowledgePack(project, workflows.map(w => w.workflow), { includeSources, includeOwners, recordingIds, handoffs, now });
  return { name, text, counts, token: hashValue([project.createdAt, slug, includeSources, includeOwners, name, text]) };
}

export function assertKnowledgeFileCurrent(file: ProjectKnowledgeFile, token: string): void {
  if (file.token !== token) throw new Error('The approved project file changed. Refresh the preview before saving.');
}
