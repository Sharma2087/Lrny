// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { AUTOMATION_SCHEMA, type Automation, type Workflow } from '../src/core/schemas.ts';

export function briefFor(wf: Workflow, summary = 'Review the build result'): Automation {
  return {
    schema: AUTOMATION_SCHEMA, slug: wf.slug, workflowVersion: wf.version, createdAt: wf.updatedAt, engine: 'fake',
    brief: { summary, trigger: { kind: 'event', description: 'The build finishes', signals: [] },
      inputs: [], outputs: [], systems: [], steps: [], rules: [], exceptions: [], askHuman: [], gaps: [] },
    dryRun: null,
  };
}
