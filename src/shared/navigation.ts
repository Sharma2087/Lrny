// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Route } from './routes.ts';

export interface Navigation {
  route: Route;
  parents: Route[];
}

function samePage(a: Route, b: Route): boolean {
  if (a.view !== b.view) return false;
  if ('slug' in a) return 'slug' in b && a.slug === b.slug;
  if ('id' in a || 'id' in b) return 'id' in a && 'id' in b && a.id === b.id;
  return true;
}

/** Preserve the actual entry point (including its tab), never reopen an approval flow on return. */
export function followRoute(prev: Navigation, route: Route): Navigation {
  const { route: from, parents } = prev;
  if (samePage(from, route)) return { route, parents };
  const back = parents.findIndex(p => samePage(p, route));
  if (back >= 0) return { route, parents: parents.slice(0, back) };
  const detail = route.view === 'workflow' || route.view === 'recording' || route.view === 'project';
  const origin = (from.view === 'meetings' && !!from.id) || from.view === 'library' || from.view === 'project' || from.view === 'recording' || from.view === 'workflow';
  if ((detail && origin) || (route.view === 'settings' && from.view !== 'library')) {
    const parent = (from.view === 'workflow' || from.view === 'project') && from.flow
      ? { ...from, flow: undefined, scope: undefined } : from;
    return { route, parents: [...parents.slice(-5), parent] };
  }
  return { route, parents: [] };
}

/** The active form may survive a trip to Settings, never a completed capture or an unrelated page. */
export function setupScope({ route, parents }: Navigation, recording: boolean) {
  const page = route.view === 'settings' ? parents.at(-1) : route;
  if (page?.view === 'project' && page.tab === 'ask') return 'ask:' + page.slug;
  if (page?.view === 'import') return 'import';
  if (page?.view === 'record' && !recording) return 'record';
  return null;
}
