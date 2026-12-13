// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Route } from '../../shared/routes.ts';
import { useApp, type AppCtx } from '../state.tsx';
import { IconChevronLeft } from './icons.tsx';
import { LinkButton } from './ui.tsx';

function sourceLabel(r: Route, library: AppCtx['library']) {
  switch (r.view) {
    case 'project': {
      const title = library?.projects.find(p => p.slug === r.slug)?.title ?? 'Project';
      return title + ' · ' + r.tab[0]!.toUpperCase() + r.tab.slice(1);
    }
    case 'recording': return library?.recordings.find(x => x.id === r.id)?.title ?? 'Recording';
    case 'workflow': return library?.workflows.find(w => w.slug === r.slug)?.title ?? 'Workflow';
    case 'record': return r.mode === 'link' ? 'Link setup' : 'Recording setup';
    case 'import': return 'Video import';
    case 'meetings': return r.id ? 'Meeting review' : 'Meeting reviews';
    case 'teleprompter': return 'Teleprompter';
    case 'library': return r.collection === 'recordings' ? 'Recordings' : r.collection === 'projects' ? 'Projects' : 'Library';
    case 'settings': return 'Settings';
  }
}

export function ReturnLink() {
  const { parent, route, navigate, library } = useApp();
  if (!parent && route.view === 'settings') return null;
  const target: Route = parent ?? { view: 'library', collection: route.view === 'recording' ? 'recordings' : route.view === 'project' ? 'projects' : 'workflows' };
  const label = sourceLabel(target, library);
  return <div class="crumbs">
    <LinkButton onClick={() => navigate(target, { replace: true })} title={label}>
      <IconChevronLeft size={14} /><span>{label}</span>
    </LinkButton>
  </div>;
}
