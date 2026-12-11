// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { isTopDialog, useModal } from './dialog.tsx';
import { IconX } from './icons.tsx';
import { Button, cx } from './ui.tsx';

type Shortcuts = Record<string, (() => void) | undefined>;

/** One keyboard boundary for every card review. Input fields keep their normal editing shortcuts. */
export function CardFlow({ label, keys, index, outcomes, onClose, shortcuts = {}, hint, wide, children }: {
  label: string;
  keys: readonly string[];
  index: number;
  outcomes: Readonly<Record<string, string>>;
  onClose: () => void;
  shortcuts?: Shortcuts;
  hint?: ComponentChildren;
  wide?: boolean;
  children: ComponentChildren;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  const panel = useModal(() => close.current());
  const position = useRef<HTMLSpanElement>(null);
  const finished = index >= keys.length;
  const current = Math.min(index + 1, keys.length);
  // A keyed card can remove the focused button. Keep the next Tab inside the dialog.
  useLayoutEffect(() => {
    if (panel.current && isTopDialog(panel.current) && !panel.current.contains(document.activeElement)) position.current?.focus({ preventScroll: true });
  });

  const keyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (e.isComposing || !target) return;
    const key = e.key.toLowerCase();
    // Native button activation fires on keydown for Enter and keyup for Space.
    if ((key === 'enter' || key === ' ') && target.closest('.flow-commit')) {
      e.preventDefault();
      return;
    }
    if (e.defaultPrevented || e.altKey || e.shiftKey || e.repeat) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const action = shortcuts[mod ? 'mod+' + key : key];
    if (action) {
      e.preventDefault();
      action();
    }
  };

  return (
    <div class="overlay flow-overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div ref={panel} class={cx('dialog flow', wide && 'is-review')} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        onKeyDownCapture={keyDown} onKeyUpCapture={e => {
          if (e.key === ' ' && (e.target as HTMLElement)?.closest('.flow-commit')) e.preventDefault();
        }}>
        <div class="flow-top">
          <span class="flow-label">{label}</span>
          <div class="flow-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={Math.max(1, keys.length)} aria-valuenow={current}>
            {keys.length > 32 ? <span class="flow-fill" style={{ width: (current / keys.length * 100) + '%' }} />
              : keys.map((id, n) => <i key={id} class={cx(outcomes[id] && 'is-' + outcomes[id], n === index && 'is-current')} />)}
          </div>
          <span ref={position} tabIndex={-1} class="flow-count muted small" aria-live="polite">{finished ? 'Done' : current + ' of ' + keys.length}</span>
          <Button variant="ghost" size="sm" icon={<IconX size={14} />} label="Close" onClick={onClose} />
        </div>
        {children}
        {hint && !finished ? <p class="flow-keys muted small">{hint}</p> : null}
      </div>
    </div>
  );
}
