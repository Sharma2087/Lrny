// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Modal dialog and lightbox. Escape or the backdrop closes them; focus moves in on open and back out on close.
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Button, cx } from './ui.tsx';
import { IconChevronLeft, IconChevronRight, IconX } from './icons.tsx';

const modalSelector = '[role="dialog"][aria-modal="true"]';
const dismiss = new WeakMap<HTMLElement, () => void>();

/** Committing a search result closes any dialogs it covered, even when the destination is on the same page. */
export function closeCoveredDialogs(panel: HTMLElement | null): void {
  if (!panel) return;
  const stack = [...document.querySelectorAll<HTMLElement>(modalSelector)];
  const top = stack.indexOf(panel);
  for (let i = top - 1; i >= 0; i--) dismiss.get(stack[i]!)?.();
}

export function isTopDialog(panel: HTMLElement | null): boolean {
  const dialogs = document.querySelectorAll(modalSelector);
  return panel !== null && dialogs[dialogs.length - 1] === panel;
}

function tabStops(panel: HTMLElement) {
  const candidates = panel.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, summary, [tabindex]');
  return [...candidates].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
    el.closest(modalSelector) === panel && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
}

export function useModal(onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  const ref = useRef<HTMLDivElement>(null);
  // Read while rendering: by the time this effect runs, an autofocused button inside has already taken focus.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (panel) dismiss.set(panel, () => close.current());
    if (panel && !panel.contains(document.activeElement)) {
      const items = tabStops(panel);
      (items.find(el => el.hasAttribute('data-autofocus')) ?? items[0] ?? panel).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      if (!isTopDialog(panel)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close.current();
      } else if (e.key === 'Tab' && panel) {
        // Keep focus inside the dialog.
        const items = tabStops(panel);
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) { e.preventDefault(); panel.focus(); return; }
        if (!items.some(el => el === document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      if (panel) dismiss.delete(panel);
      document.removeEventListener('keydown', onKey, true);
      const target = before?.isConnected && before !== document.body ? before : document.querySelector<HTMLElement>('main[tabindex]');
      target?.focus({ preventScroll: true });
    };
  }, []);
  // A conditional control can disappear after an async update. Restore a neutral
  // focus target, without pulling focus out of a stacked dialog or scrolling.
  useLayoutEffect(() => {
    if (document.activeElement === document.body && isTopDialog(ref.current)) ref.current?.focus({ preventScroll: true });
  });
  return ref;
}

export function Dialog({
  title,
  children,
  actions,
  onClose,
  tone,
  wide,
  next,
}: {
  title: ComponentChildren;
  children?: ComponentChildren;
  actions: ComponentChildren;
  onClose: () => void;
  tone?: 'danger' | 'warning';
  wide?: boolean;
  /** Swap to a follow-up task without exposing the original form or losing its scroll and input state. */
  next?: ComponentChildren;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const paused = !!next;
  const resume = useRef<HTMLElement | null>(null);
  if (paused && !resume.current && ref.current?.contains(document.activeElement)) {
    resume.current = document.activeElement as HTMLElement;
  }
  useLayoutEffect(() => {
    if (paused || !resume.current) return;
    const target = resume.current;
    resume.current = null;
    (target.isConnected && !target.matches(':disabled') ? target : ref.current)?.focus({ preventScroll: true });
  }, [paused]);
  return <>
    <div class="overlay" inert={paused} style={paused ? { display: 'none' } : undefined} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} class={cx('dialog', tone && `dialog-${tone}`, wide && 'is-wide')} role={paused ? undefined : 'dialog'} aria-modal={paused ? undefined : 'true'} aria-labelledby={id} tabIndex={-1}>
        <h2 id={id} class="dialog-title">
          {title}
        </h2>
        {children ? <div class="dialog-body">{children}</div> : null}
        <div class="dialog-actions">{actions}</div>
      </div>
    </div>
    {next}
  </>;
}

export interface LightboxItem {
  src: string;
  label: string;
  caption?: string;
}

export function Lightbox({ items, start, onClose, title }: { items: LightboxItem[]; start: number; onClose: () => void; title: string }) {
  const [i, setI] = useState(Math.min(Math.max(0, start), items.length - 1));
  const ref = useModal(onClose);
  const item = items[i];
  const go = (d: number) => setI((x) => (x + d + items.length) % items.length);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isTopDialog(ref.current)) return;
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [items.length]);
  if (!item) return null;
  return (
    <div class="overlay overlay-dark" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} class="lightbox" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header class="lightbox-head">
          <div>
            <div class="lightbox-title">{title}</div>
            <div class="lightbox-sub">
              {item.label}
              {item.caption ? ` · ${item.caption}` : ''}
              <span class="lightbox-count">
                {i + 1} of {items.length}
              </span>
            </div>
          </div>
          <Button variant="ghost" icon={<IconX size={18} />} label="Close" onClick={onClose} />
        </header>
        <div class="lightbox-stage">
          {items.length > 1 ? <Button class="lightbox-nav is-prev" variant="secondary" icon={<IconChevronLeft size={18} />} label="Previous frame" onClick={() => go(-1)} /> : null}
          <img src={item.src} alt={`${title}: ${item.label}`} />
          {items.length > 1 ? <Button class="lightbox-nav is-next" variant="secondary" icon={<IconChevronRight size={18} />} label="Next frame" onClick={() => go(1)} /> : null}
        </div>
        {items.length > 1 ? (
          <div class="lightbox-strip">
            {items.map((it, k) => (
              <button key={k} type="button" class={cx('lightbox-thumb', k === i && 'is-active')} onClick={() => setI(k)} aria-label={it.label} aria-current={k === i}>
                <img src={it.src} alt="" />
                <span>{it.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
