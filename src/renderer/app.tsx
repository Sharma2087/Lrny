// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The app shell: sidebar, hash routing, live state from window.vl events, and toasts.
// main.tsx renders it against the preload bridge; preview.tsx renders it against the mock API.
import { render, type ComponentChild } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { LibrarySnapshot, ProcessingState, RecordingState, VLApi, VLEvents } from '../shared/api.ts';
import { DEFAULT_TRANSPARENCY, glassCaption, glassTransparency, type WindowMaterial } from '../shared/glass.ts';
import { inboxTotal } from '../core/inbox.ts';
import { BrandMark, IconGlass, IconFolder, IconAlert, IconCheckCircle, IconInfo, IconPrompter, IconUsers, IconSearch, IconMonitor, IconLight, IconDark, IconNight, IconChevronDown, IconImport, IconLibrary, IconRecord, IconSettings, IconX } from './components/icons.tsx';
import { SearchPalette } from './components/search-palette.tsx';
import { Button, cx, Kbd, Spinner } from './components/ui.tsx';
import { duration } from './format.ts';
import { followRoute, setupScope, type Navigation } from '../shared/navigation.ts';
import type { SetupDrafts } from './setup-draft.ts';
import { navItemOf, parseHash, routeHash, type NavItem, type Route } from '../shared/routes.ts';
import { classifyDropped, setDropped } from './dropped.ts';
import { AppContext, explainError, platformLabels, useApp, type AppCtx, type Problem, type Toast, type ToastInput } from './state.tsx';
import { TeleprompterView } from './views/teleprompter.tsx';
import { MeetingsView } from './views/meetings.tsx';
import { ImportView } from './views/import.tsx';
import { LibraryView } from './views/library.tsx';
import { ProjectView } from './views/project.tsx';
import { RecordView } from './views/record.tsx';
import { UserGuideButton } from './views/policy-notice.tsx';
import { RecordingView } from './views/recording.tsx';
import { SettingsView } from './views/settings.tsx';
import { WorkflowView } from './views/workflow.tsx';
import { jobProgress } from './views/stages.ts';

/** Maps main's 'navigate' event onto a route: id "workflow:<slug>" opens a workflow, "project:<slug>" a project, any other id a recording. */
export function routeFromNavigate(e: VLEvents['navigate']): Route {
  if ('route' in e) return e.route;
  if (e.id) {
    if (e.id.startsWith('workflow:')) return { view: 'workflow', slug: e.id.slice('workflow:'.length), tab: 'steps' };
    if (e.id.startsWith('project:')) return { view: 'project', slug: e.id.slice('project:'.length), tab: 'knowledge' };
    return { view: 'recording', id: e.id };
  }
  if (e.view === 'settings') return { view: 'settings', section: 'engines' };
  return { view: e.view };
}

function App({ api }: { api: VLApi }) {
  const [nav, setNav] = useState<Navigation>(() => ({ route: parseHash(location.hash), parents: [] }));
  const { route } = nav;
  const setRoute = useCallback((next: Route) => setNav(prev => followRoute(prev, next)), []);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (route.view !== 'library' && !nav.parents.some(r => r.view === 'library')) setFilter('');
  }, [nav]);
  const saveBeforeExit = useRef<(() => Promise<boolean>) | null>(null);
  const transition = useRef(0);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [libraryProblem, setLibraryProblem] = useState<Problem | null>(null);
  const [recording, setRecording] = useState<RecordingState | null>(null);
  const [processing, setProcessing] = useState<Record<string, ProcessingState>>({});
  const [searchOpen, setSearchOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(1);
  const mainRef = useRef<HTMLElement>(null);
  const routeRef = useRef(route);
  const recordingRef = useRef<RecordingState | null>(null);
  routeRef.current = route;
  const labels = useMemo(() => platformLabels(api.platform), [api.platform]);

  const leavingEditor = (next: Route) => {
    const here = routeRef.current;
    if (here.view === 'settings' && next.view === 'settings') return null;
    if (here.view === 'workflow' && next.view === 'workflow' && here.slug === next.slug) return null;
    return saveBeforeExit.current;
  };
  const switchPage = useCallback((r: Route, opts?: { replace?: boolean }) => {
    const hash = routeHash(r);
    if (location.hash === hash) setRoute({ ...r });
    else if (opts?.replace) {
      history.replaceState(null, '', hash);
      setRoute(r);
    } else {
      history.pushState(null, '', hash);
      setRoute(r);
    }
  }, []);

  const navigate = useCallback((r: Route, opts?: { replace?: boolean }, onReady?: () => void) => {
    const request = ++transition.current;
    const proceed = () => {
      if (request !== transition.current) return;
      onReady?.();
      switchPage(r, opts);
    };
    const save = leavingEditor(r);
    if (save) void save().then(ok => { if (ok) proceed(); });
    else proceed();
  }, []);

  const notify = useCallback((t: ToastInput) => {
    const id = toastId.current++;
    setToasts((list) => [...list.slice(-3), { ...t, id }]);
    const dismiss = () => setToasts((list) => list.filter((x) => x.id !== id));
    if (t.kind !== 'error') setTimeout(dismiss, t.action ? 10000 : 3500);
    return dismiss;
  }, []);

  const attempt = useCallback(
    async <T,>(fn: () => Promise<T>, fix: string): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        const p = explainError(err, fix);
        notify({ kind: 'error', message: p.message, fix: p.fix });
        return undefined;
      }
    },
    [notify],
  );

  const libraryRequest = useRef(0);
  const reloadLibrary = useCallback(async () => {
    const request = ++libraryRequest.current;
    try {
      const result = await api.listLibrary();
      if (request !== libraryRequest.current) return;
      setLibrary(result);
      // Live events may have advanced or finished the job during the snapshot.
      if (result.activeJobs?.length) setProcessing(current => {
        const next = { ...current };
        for (const p of result.activeJobs ?? []) next[p.recordingId] ??= p;
        return next;
      });
      setLibraryProblem(null);
    } catch (err) {
      if (request !== libraryRequest.current) return;
      setLibraryProblem(explainError(err, 'Check that the library folder exists and is readable (Settings → Library & storage shows where it is), then press Try again.'));
    }
  }, [api]);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash(location.hash);
      const request = ++transition.current;
      const save = leavingEditor(next);
      if (save) {
        void save().then(ok => {
          if (request !== transition.current) return;
          if (ok) setRoute(next);
          else history.replaceState(null, '', routeHash(routeRef.current));
        });
      } else setRoute(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const searchKey = (event: KeyboardEvent) => {
      if ((!event.metaKey && !event.ctrlKey) || event.shiftKey || event.altKey || event.isComposing || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (!event.repeat && !document.querySelector('[role="dialog"][aria-modal="true"]')) setSearchOpen(true);
    };
    window.addEventListener('keydown', searchKey, true);
    return () => window.removeEventListener('keydown', searchKey, true);
  }, []);

  // Live state from main.
  useEffect(() => {
    void reloadLibrary();
    const refocus = () => { void reloadLibrary(); };
    window.addEventListener('focus', refocus);
    api.getRecordingState().then(
      (s) => {
        recordingRef.current = s;
        setRecording(s);
      },
      () => undefined,
    );
    const openFinishedReview = async (p: ProcessingState) => {
      const watching = () => routeRef.current.view === 'recording' && routeRef.current.id === p.recordingId;
      if (p.running || !p.summary || p.error || !watching()) return;
      const snapshot = await api.listLibrary();
      if (!watching()) return;
      const draft = p.workflows.find((slug) => snapshot.workflows.some((w) => w.slug === slug && w.status === 'draft'));
      if (draft) return navigate({ view: 'workflow', slug: draft, tab: 'steps', flow: 'review' });
      const project = snapshot.recordings.find((r) => r.id === p.recordingId)?.project;
      const facts = snapshot.projects.find((x) => x.slug === project)?.facts;
      if (project && facts && (facts.needsReview || facts.flagged)) navigate({ view: 'project', slug: project, tab: 'knowledge', flow: 'review' });
    };
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const offs = [
      api.on('library-changed', () => {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => void reloadLibrary(), 120);
      }),
      api.on('process-progress', (p) => {
        setProcessing((m) => ({ ...m, [p.recordingId]: p }));
        void openFinishedReview(p).catch(() => undefined);
      }),
      api.on('recording-state', (s) => {
        const prev = recordingRef.current;
        recordingRef.current = s;
        setRecording(s);
        // Stopped from the tray or a shortcut while the Record view is open: show the new recording.
        if (prev?.active && !s.active && prev.id && routeRef.current.view === 'record') navigate({ view: 'recording', id: prev.id });
      }),
      api.on('navigate', (e) => navigate(routeFromNavigate(e))),
    ];
    return () => {
      window.removeEventListener('focus', refocus);
      for (const off of offs) off();
      if (reloadTimer) clearTimeout(reloadTimer);
    };
  }, [api]);

  // Move focus to the new page for keyboard and screen-reader users; scroll back to the top.
  const firstRoute = useRef(true);
  useEffect(() => {
    const titles: Record<Route['view'], string> = { teleprompter: 'Teleprompter', meetings: 'Meeting review', library: 'Library', recording: 'Recording', workflow: 'Workflow', project: 'Project', record: 'Record', import: 'Import', settings: 'Settings' };
    document.title = `${titles[route.view]} — Lrny`;
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    mainRef.current?.scrollTo({ top: 0 });
    mainRef.current?.focus({ preventScroll: true });
  }, [route.view, route.view === 'recording' || route.view === 'meetings' ? route.id : route.view === 'workflow' || route.view === 'project' ? route.slug : '']);

  // A video (and its transcript) dropped anywhere on the window goes to Import, filled in.
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDropping(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      const files = [...(e.dataTransfer?.files ?? [])].map((f) => ({ name: f.name, path: api.pathForFile(f), file: f })).filter((f) => f.path);
      const dropped = classifyDropped(files);
      if (!dropped) return notify({ kind: 'info', message: 'Drop a video (MP4, MOV, WebM, MKV) and, if you have one, its .vtt or .srt transcript.' });
      if (!dropped.video && dropped.transcript) dropped.file = files.find(f => f.path === dropped.transcript)?.file;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        notify({ kind: 'info', message: 'Close the dialog and drop your files again.' });
        return;
      }
      navigate({ view: 'import' }, undefined, () => setDropped(dropped));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [api]);

  const scope = setupScope(nav, !!recording?.active);
  const drafts = useMemo<SetupDrafts>(() => ({ screen: {}, link: {}, import: {}, ask: {} }), [scope]);
  const ctx: AppCtx = { api, route, parent: nav.parents.at(-1), drafts, navigate, library, libraryProblem, reloadLibrary, recording, processing, notify, attempt, labels };

  let view;
  switch (route.view) {
    case 'library':
      view = <LibraryView query={filter} setQuery={setFilter} />;
      break;
    case 'recording':
      view = <RecordingView key={route.id} id={route.id} noteId={route.noteId} />;
      break;
    case 'workflow':
      view = <WorkflowView saveBeforeExit={saveBeforeExit} nodeId={route.nodeId} questionId={route.questionId} key={route.slug} slug={route.slug} tab={route.tab} flow={route.flow} scope={route.scope} />;
      break;
    case 'project':
      view = <ProjectView skill={route.skill} factId={route.factId} askId={route.askId} key={route.slug} slug={route.slug} tab={route.tab} flow={route.flow} scope={route.scope} />;
      break;
    case 'record':
      view = <RecordView key={route.project} requestedMode={route.mode} />;
      break;
    case 'teleprompter':
      view = <TeleprompterView />;
      break;
    case 'meetings':
      view = <MeetingsView key={route.id ?? 'meetings'} id={route.id} />;
      break;
    case 'import':
      view = <ImportView key={route.project} />;
      break;
    case 'settings':
      view = <SettingsView section={route.section} saveBeforeExit={saveBeforeExit} />;
      break;
  }

  return (
    <AppContext.Provider value={ctx}>
      <div class={cx('app', `platform-${api.platform}`)}>
        <Sidebar onSearch={() => setSearchOpen(true)} />
        <main class={cx('main', route.view === 'workflow' && 'is-workspace')} ref={mainRef} tabIndex={-1}>
          {view}
        </main>
        {searchOpen && <SearchPalette onClose={() => setSearchOpen(false)} />}
        <Toasts toasts={toasts} onDismiss={(id) => setToasts((l) => l.filter((t) => t.id !== id))} />
        {dropping ? (
          <div class="drop-veil" aria-hidden="true">
            <div class="drop-card">
              <IconImport size={26} />
              <strong>Drop to import</strong>
              <span>A video, and its transcript if you have one. You confirm before anything is copied.</span>
            </div>
          </div>
        ) : null}
      </div>
    </AppContext.Provider>
  );
}

const reducedGlass = '(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)';

function readGlass(): boolean {
  try { return localStorage.getItem('vl.glass') === 'on'; } catch { return false; }
}

function readTransparency(): number {
  try { return glassTransparency(localStorage.getItem('vl.glassLevel')); } catch { return DEFAULT_TRANSPARENCY; }
}

function GlassMode({ api, appearance }: { api: VLApi; appearance: keyof typeof appearances }) {
  const [enabled, setEnabled] = useState(readGlass);
  const [level, setLevel] = useState(readTransparency);
  const adjust = (value: number) => {
    // Keep dragging entirely in the renderer, without reconfiguring the native window.
    document.documentElement.style.setProperty('--glass-level', value + '%');
    setLevel(value);
    try { localStorage.setItem('vl.glassLevel', String(value)); } catch { /* Session only. */ }
  };
  const [effect, setEffect] = useState<WindowMaterial>('solid');
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const mismatch = appearance !== 'system' && (appearance !== 'light') !== dark;
  const caption = enabled ? glassCaption(effect, level, mismatch) : '';
  const reduced = effect === 'reduced';
  const hint = reduced ? (api.platform === 'darwin'
    ? 'Check Reduce transparency and Increase contrast in System Settings → Accessibility → Display.'
    : 'Glass is paused by your display accessibility settings.')
    : effect === 'frosted' ? 'This window uses a sample tint. The desktop is unavailable.'
    : mismatch && enabled ? 'Choose System theme to reveal more of the desktop while keeping text readable.'
    : 'Glass mode · Move Lrny over a colorful window to see the system blur.';
  useEffect(() => {
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const changed = () => setDark(scheme.matches);
    scheme.addEventListener('change', changed);
    return () => scheme.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    const media = matchMedia(reducedGlass);
    const root = document.documentElement;
    // A late response must never restore transparency after a rapid toggle or an OS change.
    let revision = 0;
    const update = async () => {
      const request = ++revision;
      const blocked = media.matches;
      if (!enabled || blocked) root.removeAttribute('data-glass');
      const material = await api.setWindowGlass(enabled && !blocked).catch(() => 'frosted' as const);
      if (request !== revision) return;
      setEffect(!enabled ? 'solid' : blocked ? 'reduced' : material);
      if (enabled && !blocked && (material === 'native' || material === 'frosted')) root.dataset.glass = material;
      else root.removeAttribute('data-glass');
    };
    void update();
    const unsubscribe = api.on('system-appearance', update);
    media.addEventListener('change', update);
    return () => {
      revision++;
      unsubscribe();
      media.removeEventListener('change', update);
    };
  }, [api, enabled]);

  const toggle = () => {
    try { localStorage.setItem('vl.glass', enabled ? 'off' : 'on'); } catch { /* Session only. */ }
    setEnabled(!enabled);
  };
  return (
    <>
      <button type="button" class="glass-mode" role="switch" aria-label="Glass mode" aria-checked={enabled}
        aria-describedby={caption ? 'glass-status' : undefined}
        title={hint}
        onClick={toggle}>
        <IconGlass size={16} />
        <span class="glass-caption">Glass mode{caption && <small id="glass-status">{caption}</small>}</span>
        <span aria-hidden="true" class={cx('switch', enabled && 'is-on')}><span class="switch-thumb" /></span>
      </button>
      {enabled && !reduced && (
        <label class="glass-level" title="Move right to show more of the backdrop">
          <span>Transparency</span>
          <input type="range" min="0" max="100" step="1" value={level}
            aria-label="Glass transparency" onInput={e => adjust(e.currentTarget.valueAsNumber)} />
          <output>{level}%</output>
        </label>
      )}
    </>
  );
}

function Sidebar({ onSearch }: { onSearch: () => void }) {
  const { api, route, navigate, recording, processing, labels, library } = useApp();
  const projects = useMemo(() => library?.projects.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4) ?? [], [library?.projects]);
  const active = navItemOf(route);
  const selectedProject = route.view === 'project' ? projects.find(p => p.slug === route.slug) : null;
  const waiting = library ? inboxTotal(library.inbox) : 0;
  const [appearance, setAppearance] = useState(readAppearance);
  const AppearanceIcon = appearances[appearance].icon;
  const chooseAppearance = (choice: string) => {
    if (!isAppearance(choice)) return;
    const value = choice;
    document.documentElement.dataset.appearance = value;
    // Theme changes repaint text and backgrounds together. A crossfade can briefly put
    // light labels on a light surface, especially in a throttled background window.
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition && animation.transitionProperty.endsWith('color')) animation.finish();
    }
    setAppearance(value);
    try { localStorage.setItem('vl.appearance', value); } catch { /* Applies to this session. */ }
  };
  const running = Object.values(processing).filter((p) => p.running);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!recording?.active) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [recording?.active]);
  const elapsed = recording?.active && recording.startedAt ? (now - recording.startedAt) / 1000 : (recording?.elapsedSec ?? 0);
  const items: { id: NavItem; label: string; icon: ComponentChild; go: Route }[] = [
    { id: 'library', label: 'Library', icon: <IconLibrary size={17} />, go: { view: 'library' } },
    { id: 'record', label: 'Record', icon: <IconRecord size={17} />, go: { view: 'record' } },
    { id: 'import', label: 'Import', icon: <IconImport size={17} />, go: { view: 'import' } },
    { id: 'meetings', label: 'Meetings', icon: <IconUsers size={17} />, go: { view: 'meetings' } },
    { id: 'teleprompter', label: 'Teleprompter', icon: <IconPrompter size={17} />, go: { view: 'teleprompter' } },
  ];
  return (
    <nav class="sidebar" aria-label="Main">
      <div class="sidebar-brand" role="img" aria-label="Lrny">
        <BrandMark key={appearance} />
        <span class="brand-name">Lrny</span>
      </div>
      <button type="button" class="search-trigger" aria-label="Search library" title={api.platform === 'darwin' ? 'Search (⌘K)' : 'Search (Ctrl+K)'} onClick={onSearch}>
        <IconSearch size={15} /><span>Search</span><Kbd>{api.platform === 'darwin' ? '⌘K' : 'Ctrl K'}</Kbd>
      </button>
      <ul class="nav">
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={routeHash(it.go)}
              class={cx('nav-item', active === it.id && 'is-active')}
              aria-current={active === it.id && !selectedProject ? 'page' : undefined}
              aria-label={it.id === 'library' && waiting ? 'Library, ' + waiting + ' waiting for you' : it.id === 'record' && recording?.active ? 'Record (recording)' : it.label}
              title={it.label}
              onClick={(e) => {
                e.preventDefault();
                navigate(it.go);
              }}
            >
              {it.icon}
              <span>{it.label}</span>
              {it.id === 'library' && waiting > 0 && <span class="nav-count" aria-hidden="true">{waiting}</span>}
              {it.id === 'record' && recording?.active ? <span class="nav-live" aria-label="Recording" /> : null}
            </a>
          </li>
        ))}
      </ul>
      {projects.length > 0 && <div class="side-projects">
        <a class="project-index" href={routeHash({ view: 'library', collection: 'projects' })} onClick={e => {
          e.preventDefault();
          navigate({ view: 'library', collection: 'projects' });
        }}>Projects <span>View all</span></a>
        {projects.map(p => {
          const go = { view: 'project', slug: p.slug, tab: 'knowledge' } as const;
          const current = selectedProject === p;
          return <a key={p.slug} class={cx('nav-item', current && 'is-active')} aria-current={current ? 'page' : undefined}
            href={routeHash(go)} title={p.title} onClick={e => { e.preventDefault(); navigate(go); }}>
            <IconFolder size={16} /><span>{p.title}</span>
          </a>;
        })}
      </div>}
      <div class="sidebar-foot">
        {recording?.active ? (
          <button type="button" class="side-status is-recording" onClick={() => navigate({ view: 'record' })} title={`Stop with ${labels.shortcut('R')}`}>
            <span class="rec-dot" aria-hidden="true" />
            <span>{recording.idle ? recording.idle.stopIn === null ? 'Still recording' : 'Stopping in' : 'Recording'}</span>
            <span class="side-status-time">{duration(recording.idle?.stopIn ?? elapsed)}</span>
          </button>
        ) : null}
        {running.map((p) => {
          const job = jobProgress(p);
          const title = library?.recordings.find(r => r.id === p.recordingId)?.title ?? 'Processing';
          const description = [title, job.label, job.work, job.summary].filter(Boolean).join(' · ');
          return (
            <button
              type="button"
              key={p.recordingId}
              class="side-status"
              title={description}
              aria-label={description}
              onClick={() => navigate({ view: 'recording', id: p.recordingId })}
            >
              <Spinner size={12} />
              <span class="side-job">
                <span class="side-status-name">{p.queued || running.length > 1 ? title : job.label}</span>
                <span class="side-job-meta">{p.queued ? 'Queued' : job.count}</span>
              </span>
            </button>
          );
        })}
        <a class={cx('nav-item', active === 'settings' && 'is-active')} title="Settings" aria-label="Settings"
          aria-current={active === 'settings' ? 'page' : undefined} href={routeHash({ view: 'settings', section: 'engines' })}
          onClick={e => { e.preventDefault(); navigate({ view: 'settings', section: 'engines' }); }}>
          <IconSettings size={16} /><span>Settings</span>
        </a>
        <UserGuideButton sidebar />
        <label class="appearance" title={appearances[appearance].hint}>
          <AppearanceIcon size={15} />
          <select aria-label="Appearance" value={appearance} onChange={(e) => chooseAppearance(e.currentTarget.value)}>
            {Object.entries(appearances).map(([id, a]) => <option value={id} key={id}>{a.label}</option>)}
          </select>
          <IconChevronDown size={12} />
        </label>
        <GlassMode api={api} appearance={appearance} />
      </div>
    </nav>
  );
}

function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={cx('toast', `toast-${t.kind}`)}>
          <span class="toast-symbol" aria-hidden="true">{t.kind === 'success' ? <IconCheckCircle size={16} /> : t.kind === 'error' ? <IconAlert size={16} /> : <IconInfo size={16} />}</span>
          <div class="toast-body">
            <div class="toast-message">{t.message}</div>
            {t.fix ? <div class="toast-fix">{t.fix}</div> : null}
          </div>
          {t.action ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                t.action?.run();
                onDismiss(t.id);
              }}
            >
              {t.action.label}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" icon={<IconX size={14} />} label="Dismiss" onClick={() => onDismiss(t.id)} />
        </div>
      ))}
    </div>
  );
}

const appearances = {
  system: { label: 'System theme', icon: IconMonitor, hint: 'Follow the system appearance' },
  light: { label: 'Light theme', icon: IconLight, hint: 'Light background with dark text' },
  dark: { label: 'Dark theme', icon: IconDark, hint: 'Pure black with crisp white controls' },
  night: { label: 'Night theme', icon: IconNight, hint: 'Warm charcoal with softer text' },
};

function isAppearance(value: string | null): value is keyof typeof appearances {
  return value !== null && Object.hasOwn(appearances, value);
}

function readAppearance(): keyof typeof appearances {
  try {
    const value = localStorage.getItem('vl.appearance');
    if (isAppearance(value)) return value;
  } catch { /* Use the default when storage is unavailable. */ }
  return 'dark';
}

export function mountApp(root: HTMLElement, api: VLApi = window.vl) {
  document.documentElement.dataset.appearance = readAppearance();
  document.documentElement.style.setProperty('--glass-level', readTransparency() + '%');
  if (readGlass() && !matchMedia(reducedGlass).matches) document.documentElement.dataset.glass = 'frosted';
  render(<App api={api} />, root);
}
