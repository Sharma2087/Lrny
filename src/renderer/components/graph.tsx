// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Dagre owns layout. The map and the inspector share a selection, never an execution context.
import { Graph, layout } from '@dagrejs/dagre';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { LOW_CONFIDENCE } from '../../core/graph.ts';
import type { Workflow, WorkflowNode } from '../../core/schemas.ts';
import type { Readiness } from '../../core/understanding.ts';
import { percent, plainTitle } from '../format.ts';
import type { WorkflowPreview } from '../../shared/workflow-preview.ts';
import { nodeKind, tracePath } from '../../shared/workflow-trace.ts';
import { IconArrowRight, IconBranch, IconCheckCircle, IconChevronLeft, IconClock, IconEye, IconFit, IconFlag, IconKeyboard, IconMinus, IconPlus, IconPointer, IconRefresh, IconShield, IconWindow, IconX } from './icons.tsx';
import { Button, cx } from './ui.tsx';

interface Pt {
  x: number;
  y: number;
}

interface LaidNode {
  node: WorkflowNode;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
}

interface LaidEdge {
  id: string;
  from: string;
  d: string;
  label: string | null;
  lx: number;
  ly: number;
  lw: number;
}

interface Laid {
  nodes: LaidNode[];
  edges: LaidEdge[];
  width: number;
  height: number;
}

function measure(n: WorkflowNode) {
  const terminal = n.type === 'start' || n.type === 'end';
  const title = plainTitle(n.type === 'decision' ? n.question || n.title : n.title);
  if (terminal) {
    const label = n.type === 'start' ? 'Start' : !title || /^end$/i.test(title) ? 'Done' : title;
    return { w: Math.min(228, Math.max(106, label.length * 8 + 58)), h: 34, title: label };
  }
  // Reserve a second line for long and wide-glyph text. HTML inside each SVG node clamps overflow.
  const wide = title.length > 23 || /[^\u0000-\u00ff]/u.test(title) || /[A-Z]{6}/.test(title);
  return { w: 228, h: wide ? 88 : 69, title };
}

function pathThrough(pts: Pt[]): string {
  const first = pts[0];
  if (!first) return '';
  let d = `M${first.x.toFixed(1)},${first.y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i] as Pt;
    const n = pts[i + 1] as Pt;
    d += ` Q${p.x.toFixed(1)},${p.y.toFixed(1)} ${((p.x + n.x) / 2).toFixed(1)},${((p.y + n.y) / 2).toFixed(1)}`;
  }
  const last = pts[pts.length - 1] as Pt;
  if (pts.length > 1) d += ` L${last.x.toFixed(1)},${last.y.toFixed(1)}`;
  return d;
}

export function layoutWorkflow(wf: Pick<Workflow, 'nodes' | 'edges'>): Laid {
  const g = new Graph<Record<string, unknown>, { width: number; height: number; x?: number; y?: number }, Record<string, unknown>>({ multigraph: true });
  g.setGraph({ rankdir: 'TB', nodesep: 24, ranksep: 32, edgesep: 12, marginx: 14, marginy: 14 });
  g.setDefaultEdgeLabel(() => ({}));
  const sized = new Map<string, ReturnType<typeof measure>>();
  for (const n of wf.nodes) {
    const m = measure(n);
    sized.set(n.id, m);
    g.setNode(n.id, { width: m.w, height: m.h });
  }
  const ids = new Set(wf.nodes.map((n) => n.id));
  const edges = wf.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  for (const e of edges) {
    const label = e.label?.trim() || null;
    g.setEdge(e.from, e.to, label ? { width: Math.min(192, label.length * 7.6 + 32), height: 26, labelpos: 'c' } : {}, e.id);
  }
  layout(g);
  // Dagre can put the first outcome on the right. Reflect the entire drawing together
  // (including bends and label anchors) so changing reading direction never crosses wires.
  const gl = g.graph() as { width?: number; height?: number };
  const firstX = new Map<string, number>();
  let mirror = false;
  for (const { from, to } of edges) {
    const x = g.node(to)?.x;
    if (x === undefined) continue;
    const first = firstX.get(from);
    if (first !== undefined && x !== first) { mirror = x < first; break; }
    firstX.set(from, x);
  }
  const orient = (x: number) => mirror ? (gl.width ?? 0) - x : x;
  const laid = new Map<string, LaidNode>();
  for (const n of wf.nodes) {
    const p = g.node(n.id);
    const m = sized.get(n.id);
    if (!p || !m) continue;
    laid.set(n.id, { node: n, x: orient(p.x ?? 0), y: p.y ?? 0, w: m.w, h: m.h, title: m.title });
  }
  const outEdges: LaidEdge[] = [];
  for (const e of edges) {
    const data = g.edge({ v: e.from, w: e.to, name: e.id }) as { points?: Pt[]; x?: number; y?: number; width?: number } | undefined;
    const pts = (data?.points ?? []).map(p => ({ x: orient(p.x), y: p.y }));
    const label = e.label?.trim() || null;
    outEdges.push({ id: e.id, from: e.from, d: pathThrough(pts), label, lx: orient(data?.x ?? 0), ly: data?.y ?? 0, lw: data?.width ?? 0 });
  }
  return { nodes: [...laid.values()], edges: outEdges, width: Math.max(120, gl.width ?? 0), height: Math.max(80, gl.height ?? 0) };
}

// Defer layout for offscreen cards. A map is a read-only illustration inside the card button.
export function WorkflowThumbnail({ preview }: { preview: WorkflowPreview }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: '120px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <span class="wf-thumbnail" ref={ref} aria-hidden="true">
    {visible && <Miniature preview={preview} />}
  </span>;
}

function Miniature({ preview }: { preview: WorkflowPreview }) {
  return useMemo(() => {
    const g = new Graph<Record<string, number | string>, { width: number; height: number; x?: number; y?: number }, { points?: Pt[] }>({ multigraph: true });
    g.setGraph({ rankdir: 'LR', nodesep: 13, ranksep: 22, edgesep: 8, marginx: 3, marginy: 3 });
    preview.kinds.forEach((kind, i) => {
      const terminal = kind === 'start' || kind === 'end';
      g.setNode(String(i), { width: terminal ? 12 : 18, height: terminal ? 12 : kind === 'decision' ? 18 : 14 });
    });
    preview.edges.forEach(([a, b], i) => g.setEdge(String(a), String(b), {}, String(i)));
    layout(g);
    const { width, height } = g.graph();
    return <svg viewBox={`0 0 ${width} ${height}`} width={Number(width) * 1.25} height={Number(height) * 1.25} focusable="false">
      {g.edges().map(edge => {
        // Run each line under the shape so the diagonal sides of diamonds also meet the path.
        const start = g.node(edge.v);
        const end = g.node(edge.w);
        const points = [{ x: start.x!, y: start.y! }, ...(g.edge(edge)?.points ?? []), { x: end.x!, y: end.y! }];
        return <path key={edge.name} class="mini-edge" d={pathThrough(points)} />;
      })}
      {preview.kinds.map((kind, i) => {
        const pt = g.node(String(i));
        return <g key={i} class={`kind-${kind}`} transform={`translate(${pt.x} ${pt.y})`}>
          {kind === 'decision' ? <path d="M0 -9 9 0 0 9 -9 0Z" /> :
           kind === 'start' || kind === 'end' ? <circle r="6" /> : <rect x="-9" y="-7" width="18" height="14" rx="3.5" />}
          {kind === 'end' ? <path d="M-2 3v-6h4l-1 1.5L2 0h-4" /> :
           kind === 'check' ? <path d="m-3 0 2 2 4-4" /> :
           kind === 'start' ? <path class="mini-play" d="M-1.5 -2.5 2.5 0 -1.5 2.5Z" /> :
           kind !== 'decision' && <path d="M-4 -1.5H4M-4 1.5H1" />}
        </g>;
      })}
    </svg>;
  }, [preview]);
}

export function WorkflowGraph({
  wf,
  selected,
  onSelect,
  problems,
  numbers,
  readiness,
  expanded,
  onExpand,
  history,
  setHistory,
  path,
}: {
  wf: Workflow;
  selected: string | null;
  onSelect: (id: string | null) => void;
  expanded: boolean;
  history: string[] | null;
  setHistory: (next: string[] | null) => void;
  path: ReturnType<typeof tracePath>;
  onExpand: () => void;
  problems: Set<string>;
  numbers: Map<string, string>;
  /** Where each step stands for an agent (from the dry run and the open questions); shown as a badge on its corner. */
  readiness?: Record<string, Readiness>;
}) {
  const laid = useMemo(() => layoutWorkflow(wf), [wf.nodes, wf.edges]);
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(400);
  const framed = useRef<{ width: number; slug: string } | null>(null);
  const [zoom, setZoom] = useState<number | 'fit' | 'auto'>('auto');
  const arrowId = `arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Fitting the SVG can add/remove a scrollbar. Never resize it during the observer's own delivery.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setAvail(el.clientWidth));
    });
    ro.observe(el);
    setAvail(el.clientWidth);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); };
  }, []);

  const fit = Math.min(1.1, Math.max(1, avail - 24) / laid.width);
  const scale = zoom === 'auto' ? Math.max(0.85, fit) : zoom === 'fit' ? fit : zoom;
  const setScale = (s: number) => setZoom(Math.max(0.3, Math.min(2, Math.round(s * 100) / 100)));

  const trace = history && path;
  const active = trace?.current.id ?? selected;
  const toolbar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const targets = useMemo(() => new Map(laid.nodes.map(n => [n.node.id, n])), [laid]);
  const current = active ? targets.get(active) : null;
  const tracing = Boolean(trace);
  const choices = trace?.choices ?? [];
  const simple = choices.length === 1 && !choices[0]?.label && current?.node.type !== 'decision' ? choices[0] : null;
  const move = (next: string[] | null) => {
    setHistory(next);
    if (!next && current) onSelect(current.node.type === 'end' || current.node.type === 'start' ? null : current.node.id);
    // Keep keyboard navigation in the preview when its action buttons change.
    if (toolbar.current?.contains(document.activeElement)) toolbar.current.focus({ preventScroll: true });
  };
  const begin = () => {
    const first = tracePath(wf, [])?.choices;
    move(first?.length === 1 && first[0] ? [first[0].id] : []);
  };
  const follow = (id: string) => {
    const edge = wf.edges.find(e => e.id === id);
    if (!edge) return;
    if (!trace || !history) { onSelect(edge.to); return; }
    if (choices.some(e => e.id === id)) move([...history, id]);
    else if (trace.visited.has(edge.from)) {
      const prior = history.slice(0, [...trace.visited].indexOf(edge.from));
      const next = [...prior, id];
      if (tracePath(wf, next)) move(next);
    }
  };
  const inspect = (id: string) => {
    const outgoing = choices.filter(e => e.to === id);
    if (outgoing.length === 1) return follow(outgoing[0]!.id);
    if (trace && history) {
      const at = [...trace.visited].indexOf(id);
      if (at >= 0) move(history.slice(0, at));
      return;
    }
    onSelect(id === selected ? null : id);
  };

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const node = targets.get(active ?? '') ?? laid.nodes.find(n => n.node.type === 'start');
    if (!node) return;
    // When a decision and its immediate alternatives fit, frame them together.
    // With a wider fork keep the selected step visible and use the inspector for the full labels.
    const children = choices.flatMap(e => targets.get(e.to) ?? []);
    const focus = [node, ...children];
    const left = Math.min(...focus.map(n => n.x - n.w / 2));
    const right = Math.max(...focus.map(n => n.x + n.w / 2));
    const frameFork = children.length > 1 && (right - left) * scale + 16 <= el.clientWidth;
    const center = frameFork ? (left + right) / 2 : node.x;
    const mid = (el.scrollWidth - laid.width * scale) / 2 + center * scale;
    const y = node.y * scale + 12;
    const offX = Math.abs(mid - el.scrollLeft - el.clientWidth / 2) + node.w * scale / 2 + 8 > el.clientWidth / 2;
    const offY = Math.abs(y - el.scrollTop - el.clientHeight / 2) + node.h * scale / 2 + 12 > el.clientHeight / 2;
    // The small start node can fit at the edge while half the first action is cut off.
    // Center the entry path on open and resize, but keep a manual pan across unrelated updates.
    const entering = framed.current?.slug !== wf.slug || framed.current.width !== el.clientWidth;
    framed.current = { width: el.clientWidth, slug: wf.slug };
    if (!active && !offX && !entering) return;
    el.scrollTo({
      left: entering || offX || frameFork ? mid - el.clientWidth / 2 : el.scrollLeft,
      top: active && (offY || tracing) ? y - el.clientHeight * (trace?.complete ? 0.7 : 0.34) : el.scrollTop,
      behavior: !active || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [active, scale, avail, wf.slug, tracing, trace?.complete, laid, trace?.choices, targets]);

  const traced = (e: LaidEdge) => trace ? trace.taken.has(e.id) : e.from === selected;
  const adjacent = new Set(choices.map(e => e.to));
  // Parallel branches with the same target must be chosen by their labels.
  if (adjacent.size !== choices.length) {
    for (const e of choices) if (choices.filter(c => c.to === e.to).length > 1) adjacent.delete(e.to);
  }
  return (
    <div class="graph" onKeyDown={e => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
      if (e.key === 'Escape' && trace) move(null);
      else if (e.key === 'Escape' && expanded) onExpand();
      else if (e.key === 'ArrowLeft' && history?.length) move(history.slice(0, -1));
      else if (e.key === 'ArrowRight' && simple) follow(simple.id);
      else return;
      e.preventDefault();
    }}>
      <div class="map-bar" ref={toolbar} tabIndex={-1} aria-label="Workflow map controls" role="group">
        {trace ? <>
          <Button variant="ghost" size="sm" icon={<IconChevronLeft size={15}/>} disabled={!history?.length}
            label="Previous step" title="Previous step (←)" class="trace-back" onClick={() => history && move(history.slice(0,-1))} />
          <span class="trace-state" role="status">{trace.complete ? 'End of path' : !choices.length ? 'No onward path' :
            current?.node.type === 'start' ? 'Start' : 'Step ' + (numbers.get(trace.current.id) ?? '–')}<small>{!simple && choices.length ? 'Choose a branch' : 'Preview only'}</small></span>
          <span class="spacer" />
          {simple ? <Button class="trace-next" size="sm" onClick={() => follow(simple.id)} title="Next step (→)">Next <IconArrowRight size={13}/></Button>
            : !choices.length ? <Button size="sm" icon={<IconRefresh size={13}/>} onClick={begin}>Restart</Button> : null}
          <Button size="sm" variant="ghost" label="Exit preview" title="Exit preview (Esc)" class="trace-exit" icon={<IconX size={15}/>} onClick={() => move(null)}/>
        </> : <>
          <strong><IconBranch size={16}/> Workflow map</strong>
          <span class="spacer"/>
          <Button size="sm" class="trace-start" disabled={!path?.choices.length} title="Follow the steps without running any actions" onClick={begin}
            icon={<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 2.5 13 8l-9 5.5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>}>Trace path</Button>
          <Button size="sm" variant="ghost" class="map-expand" pressed={expanded} label={expanded ? 'Show step details' : 'Expand map'} title={expanded ? 'Show step details' : 'Expand map'} onClick={onExpand}
            icon={<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={expanded ? 'M7 3v4H3m14 0h-4V3M3 13h4v4m6 0v-4h4' : 'M3 7V3h4m6 0h4v4M3 13v4h4m6 0h4v-4'}/></svg>}/>
        </>}
      </div>
      {trace && expanded && choices.length > 0 && !simple && <div class="trace-choices" role="group" aria-label="Choose a branch">
        <strong>{current?.title || 'Choose a branch'}</strong>
        {choices.map(e => <button type="button" key={e.id} onClick={() => follow(e.id)} title={targets.get(e.to)?.title}>{e.label?.trim() || targets.get(e.to)?.title || 'Continue'} <IconArrowRight size={13}/></button>)}
      </div>}
      <div class="graph-scroll" ref={box}
        onPointerDown={e => {
          if (e.button !== 0 || e.pointerType === 'touch' || (e.target as Element).closest('[role=button]')) return;
          const el = e.currentTarget;
          if (e.clientX >= el.getBoundingClientRect().left + el.clientWidth || e.clientY >= el.getBoundingClientRect().top + el.clientHeight) return;
          drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
          el.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          const start = drag.current;
          if (start) e.currentTarget.scrollTo(start.left + start.x - e.clientX, start.top + start.y - e.clientY);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
      >
        <svg class="graph-svg" width={Math.round(laid.width * scale)} height={Math.round(laid.height * scale)}
          viewBox={`0 0 ${laid.width} ${laid.height}`} role="group" aria-label="Workflow graph">
          <defs>
            {['', '-selected'].map(suffix => <marker id={arrowId + suffix} key={suffix} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={suffix ? 5 : 7} markerHeight={suffix ? 5 : 7} orient="auto-start-reverse">
              <path d="M0,1 L9,5 L0,9 z" class={cx('g-arrow', suffix && 'is-traced')} />
            </marker>)}
          </defs>
          {laid.edges.map(e => <path key={e.id} d={e.d} class={cx('g-edge', traced(e) && 'is-traced', trace && !traced(e) && e.from !== active && 'is-muted')}
            marker-end={`url(#${arrowId}${traced(e) ? '-selected' : ''})`}/>)}
          {laid.edges.filter(e => e.label).map(e => (
            <g key={e.id} class={cx('g-edge-label', traced(e) && 'is-traced', trace && e.from === active && 'is-choice')}
              role="button" tabindex={!trace || trace.visited.has(e.from) ? 0 : -1} aria-disabled={trace && !trace.visited.has(e.from) ? true : undefined} aria-label={'Follow branch ' + e.label} onClick={() => follow(e.id)}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); follow(e.id); } }}
              transform={`translate(${e.lx},${e.ly})`}>
              <title>{e.label}</title>
              <rect x={-e.lw / 2} y={-13} width={e.lw} height={26} rx={13}/>
              <foreignObject x={-e.lw / 2} y={-13} width={e.lw} height={26}><div class="g-branch">{e.label}</div></foreignObject>
            </g>
          ))}
          {laid.nodes.map(n => <GraphNode key={n.node.id} n={n} number={numbers.get(n.node.id) ?? null}
            selected={active === n.node.id} problem={problems.has(n.node.id)} ready={readiness?.[n.node.id] ?? 'unknown'}
            muted={!!trace && !trace.visited.has(n.node.id) && !adjacent.has(n.node.id)} onSelect={inspect}/>)}
        </svg>
      </div>
      <div class="graph-tools">
        <details class="graph-key" onKeyDown={e => {
          if (e.key === 'Escape' && e.currentTarget.open) { e.preventDefault(); e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus(); }
        }} onFocusOut={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.open = false; }}>
          <summary>Graph key</summary>
          <div class="graph-legend">
            {[...new Set(wf.nodes.map(nodeKind))].filter(k => k !== 'start' && k !== 'end').map(k => {
              const { icon: Icon, label } = KINDS[k];
              return <span key={k} class={'kind-' + k}><Icon size={15}/>{label}</span>;
            })}
            <span><i class="lg-low"/>Needs a look</span>
            {problems.size > 0 && <span><i class="lg-issue" aria-hidden="true">!</i>Issue</span>}
            {readiness && Object.values(readiness).some(r => r !== 'unknown') ? <>
              <span><i class="lg-dot is-ready" aria-hidden="true">✓</i>Clear to an agent</span>
              <span><i class="lg-dot is-assumed" aria-hidden="true">≈</i>Assumed</span>
              <span><i class="lg-dot is-needs-you" aria-hidden="true">?</i>Needs you</span>
            </> : null}
          </div>
        </details>
        <div class="graph-zoom">
          <Button variant="ghost" size="sm" icon={<IconMinus size={14} />} label="Zoom out" disabled={scale <= 0.3} onClick={() => setScale(scale - 0.15)} />
          <button type="button" class="graph-zoom-value" title="Reset zoom" onClick={() => setZoom('auto')}>{percent(scale)}</button>
          <Button variant="ghost" size="sm" icon={<IconPlus size={14} />} label="Zoom in" disabled={scale >= 2} onClick={() => setScale(scale + 0.15)} />
          <Button variant="ghost" size="sm" icon={<IconFit size={14} />} label="Fit to width" title="Fit to width" pressed={zoom === 'fit'} onClick={() => setZoom('fit')} />
        </div>
      </div>
    </div>
  );
}

const KINDS = {
  action: { label: 'Action', icon: IconPointer },
  read: { label: 'Read', icon: IconEye },
  write: { label: 'Write', icon: IconShield },
  send: { label: 'Send', icon: IconShield },
  execute: { label: 'Run', icon: IconShield },
  open: { label: 'Open', icon: IconWindow },
  wait: { label: 'Wait', icon: IconClock },
  input: { label: 'Input', icon: IconKeyboard },
  decision: { label: 'Decision', icon: IconBranch },
  check: { label: 'Check', icon: IconCheckCircle },
  start: { label: 'Start', icon: IconArrowRight },
  end: { label: 'End', icon: IconFlag },
};

const READY_TIP: Record<Readiness, string> = { ready: 'Clear to an agent', assumed: 'An agent relies on an assumption here', 'needs-you': 'Waits for your answer', unknown: '' };

function GraphNode({ n, number, selected, problem, ready, muted, onSelect }: {
  n: LaidNode; number: string | null; selected: boolean; problem: boolean; ready: Readiness; muted: boolean; onSelect: (id: string) => void;
}) {
  const node = n.node;
  const kind = nodeKind(node);
  const { icon: Icon, label } = KINDS[kind];
  const terminal = kind === 'start' || kind === 'end';
  const low = !terminal && !node.confirmed && node.confidence < LOW_CONFIDENCE;
  const cls = cx('g-node', 'is-' + node.type, 'kind-' + kind, selected && 'is-selected', low && 'is-low', problem && 'is-problem', muted && 'is-muted');
  const context = node.serviceUse?.service || node.app || node.screen;
  const left = n.x - n.w / 2;
  const top = n.y - n.h / 2;
  const select = () => onSelect(node.id);
  const accessibleLabel = [number, label, n.title, context, !terminal && (node.confirmed ? 'Checked by you' : percent(node.confidence) + ' confidence'),
    READY_TIP[ready], low && 'Needs a look', problem && 'Issue'].filter(Boolean).join(' · ');
  const radius = terminal ? n.h / 2 : 11;
  return (
    <g class={cls} data-node={node.id} transform={`translate(${left},${top})`}
      tabindex={terminal || muted ? undefined : 0} aria-disabled={muted || undefined} role={terminal ? undefined : 'button'} aria-pressed={terminal ? undefined : selected}
      aria-label={accessibleLabel} onClick={terminal ? undefined : select}
      onKeyDown={e => { if (!terminal && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(); } }}>
      <title>{accessibleLabel}</title>
      <rect class="g-halo" x={-4} y={-4} width={n.w+8} height={n.h+8} rx={radius+4}/>
      <rect class="g-shape" width={n.w} height={n.h} rx={radius}/>
      <foreignObject width={n.w} height={n.h}>
        {terminal ? <div class="g-terminal"><Icon size={15}/><span>{n.title}</span></div> :
          <div class="g-content">
            <div class="g-context"><Icon size={15}/><strong>{label}</strong>{context && <span>{context}</span>}<b>{number}</b></div>
            <div class="g-title">{n.title}</div>
          </div>}
      </foreignObject>
      {problem ? <g class="g-issue" aria-hidden="true" transform={`translate(${n.w-2},2)`}>
        <circle r={8.5} /><text text-anchor="middle" y={4}>!</text>
      </g> : low ? <circle class="g-low-dot" cx={n.w-2} cy={2} r={5}/> : null}
      {ready !== 'unknown' && !terminal ? <g class={`g-ready is-${ready}`} transform="translate(2,2)">
        <circle r={8.5} />
        {ready === 'ready' ? <path d="M-3.6,0.3 l2.5,2.5 l4.7,-5.2" /> : <text y={4} text-anchor="middle">{ready === 'assumed' ? '≈' : '?'}</text>}
      </g> : null}
    </g>
  );
}
