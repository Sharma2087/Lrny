// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { flowItems } from './answer-items.ts';
import { awaitsFactReview } from './guided-review.ts';
import type { Automation, OwnerQuestion, Project, Workflow } from './schemas.ts';
import { understand } from './understanding.ts';
import type { Route } from '../shared/routes.ts';

export type InboxKind = 'workflow' | 'questions' | 'assumptions' | 'flagged' | 'facts';

export interface InboxItem {
  kind: InboxKind;
  count: number;
  /** The title of the workflow or project that owns these items. */
  title: string;
  route: Extract<Route, { view: 'project' | 'workflow' }>;
}

export interface InboxWorkflow {
  workflow: Workflow;
  questions: readonly OwnerQuestion[];
  automation: Automation | null;
}

const ACTION = {
  workflow: 'Review workflow', questions: 'Answer questions', assumptions: 'Confirm assumptions',
  flagged: 'Review flagged facts', facts: 'Review facts',
} satisfies Record<InboxKind, string>;

export function inboxAction(item: InboxItem): string {
  return ACTION[item.kind];
}

export function inboxTotal(items: readonly InboxItem[]): number {
  return items.reduce((total, item) => total + item.count, 0);
}

export function inboxMessage(items: readonly InboxItem[]): string {
  const n = inboxTotal(items);
  return n ? `${n} ${n === 1 ? 'item is' : 'items are'} waiting in your Library.` : 'Nothing is waiting for review.';
}

/** Each workflow owns its answer cards, even when its recordings belong to several projects. */
export function listInbox(workflows: readonly InboxWorkflow[], projects: readonly Pick<Project, 'slug' | 'title' | 'facts'>[]): InboxItem[] {
  const result: InboxItem[] = [];
  for (const { workflow, questions, automation } of workflows) {
    const { slug, title } = workflow;
    if (workflow.status === 'draft') result.push({ kind: 'workflow', title, count: 1, route: { view: 'workflow', slug, tab: 'steps', flow: 'review' } });
    const u = understand(workflow, automation, questions, automation?.workflowVersion === workflow.version);
    const cards = flowItems(u, slug, () => null);
    const assumptions = cards.filter((card) => card.assumption !== null).length;
    for (const [kind, count] of [['questions', cards.length - assumptions], ['assumptions', assumptions]] as const) {
      if (count) result.push({ kind, count, title, route: { view: 'workflow', slug, tab: 'automation', flow: 'answer', scope: kind } });
    }
  }
  for (const { slug, title, facts } of projects) {
    const pending = facts.filter(awaitsFactReview);
    const flagged = pending.filter((fact) => fact.flags.length > 0).length;
    if (flagged) result.push({ kind: 'flagged', title, count: flagged, route: { view: 'project', slug, tab: 'knowledge', flow: 'review', scope: 'flagged' } });
    const drafts = pending.length - flagged;
    if (drafts) result.push({ kind: 'facts', title, count: drafts, route: { view: 'project', slug, tab: 'knowledge', flow: 'review', scope: 'drafts' } });
  }
  const priority: InboxKind[] = ['flagged', 'workflow', 'questions', 'assumptions', 'facts'];
  return result.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind) || a.title.localeCompare(b.title) || a.route.slug.localeCompare(b.route.slug));
}
