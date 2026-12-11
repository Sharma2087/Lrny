// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small builders shared by tests.
import { blankNode } from '../src/core/graph.ts';
import { WORKFLOW_SCHEMA, type DraftNode, type NodeType, type Workflow, type WorkflowEdge, type WorkflowNode } from '../src/core/schemas.ts';

export function node(id: string, type: NodeType = 'action', title = id, extra: Partial<WorkflowNode> = {}): WorkflowNode {
  return { ...blankNode(id, type, title), ...extra };
}

export function edge(from: string, to: string, label: string | null = null, id = `${from}-${to}`): WorkflowEdge {
  return { id, from, to, label };
}

export function workflow(nodes: WorkflowNode[], edges: WorkflowEdge[], extra: Partial<Workflow> = {}): Workflow {
  return {
    schema: WORKFLOW_SCHEMA,
    slug: 'test-workflow',
    title: 'Test workflow',
    summary: 'A test.',
    goal: 'Test.',
    whenToUse: [],
    status: 'draft',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    approvedAt: null,
    apps: [],
    parameters: [],
    rules: [],
    nodes,
    edges,
    knowledge: [],
    sources: [],
    ...extra,
  };
}

export function draftNode(id: string, type: NodeType = 'action', title = id, extra: Partial<DraftNode> = {}): DraftNode {
  return {
    id,
    type,
    title,
    detail: null,
    app: null,
    screen: null,
    serviceUse: null,
    targetLabel: null,
    targetRole: null,
    action: null,
    value: null,
    example: null,
    why: null,
    expect: null,
    question: null,
    evidence: [],
    ...extra,
  };
}
