// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Small building blocks: buttons, badges, toggles, fields, notices with fixes, progress, confidence, empty states.
import type { ComponentChildren, TargetedEvent } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { LOW_CONFIDENCE } from '../../core/graph.ts';
import { percent } from '../format.ts';
import { IconAlert, IconCheck, IconCheckCircle, IconInfo, IconDot, IconX } from './icons.tsx';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

export interface ButtonProps {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-quiet';
  size?: 'sm' | 'md' | 'lg';
  icon?: ComponentChildren;
  onClick?: (e: MouseEvent) => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  label?: string;
  type?: 'button' | 'submit';
  autoFocus?: boolean;
  pressed?: boolean;
  class?: string;
  children?: ComponentChildren;
}

export function Button({ variant = 'secondary', size = 'md', icon, onClick, disabled, busy, title, label, type = 'button', autoFocus, pressed, class: cls, children }: ButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <button
      ref={ref}
      type={type}
      class={cx('btn', `btn-${variant}`, `btn-${size}`, !children && 'btn-icon', busy && 'is-busy', busy && !icon && !!children && 'btn-busy-label', cls)}
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={busy || undefined}
    >
      {busy ? <Spinner /> : icon}
      {children ? <span class="btn-text">{children}</span> : null}
    </button>
  );
}

export function LinkButton({ onClick, children, title }: { onClick: () => void; children: ComponentChildren; title?: string }) {
  return (
    <button type="button" class="link" onClick={onClick} title={title}>
      {children}
    </button>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span class="spinner" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true" />;
}

export function Kbd({ children }: { children: ComponentChildren }) {
  return <kbd class="kbd">{children}</kbd>;
}

// ---------------------------------------------------------------------------
// Badges and status
// ---------------------------------------------------------------------------

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export function Badge({ tone = 'neutral', children, icon, title, class: cls }: { tone?: Tone; children: ComponentChildren; icon?: ComponentChildren; title?: string; class?: string }) {
  return (
    <span class={cx('badge', `tone-${tone}`, cls)} title={title}>
      {icon}
      {children}
    </span>
  );
}

/** Operational states carry a symbol and a short label. Plain Badge is also used for metadata. */
export function StateBadge({ tone = 'neutral', children, title, busy = false }: { tone?: Tone; children: ComponentChildren; title?: string; busy?: boolean }) {
  const Icon = { neutral: IconDot, accent: IconInfo, success: IconCheckCircle, warning: IconAlert, danger: IconX }[tone];
  return <Badge class="state-badge" tone={tone} title={title} icon={busy ? <Spinner size={11} /> : <Icon size={12} />}>{children}</Badge>;
}

export function StatusBadge({ status }: { status: 'draft' | 'approved' }) {
  return status === 'approved' ? <StateBadge tone="success">Approved</StateBadge> :
    <StateBadge tone="warning" title="Review this draft before agents can use it.">Draft</StateBadge>;
}

/** Subtle confidence: a short bar plus a percentage; amber below the low-confidence threshold. */
export function Confidence({ value, compact, confirmed }: { value: number; compact?: boolean; confirmed?: boolean }) {
  const low = value < LOW_CONFIDENCE;
  const label = confirmed ? 'Checked by you' : `${percent(value)} confidence`;
  return (
    <span class={cx('confidence', low && 'is-low', compact && 'is-compact', confirmed && 'is-confirmed')} title={label} aria-label={label}>
      <span class="confidence-bar" aria-hidden="true">
        <span style={{ width: percent(value) }} />
      </span>
      <span class="confidence-text">{confirmed ? (compact ? '✓' : 'Checked') : percent(value)}</span>
    </span>
  );
}

export function ProgressBar({ value, indeterminate, tone = 'accent', label }: { value: number; indeterminate?: boolean; tone?: Tone; label?: string }) {
  return (
    <div
      class={cx('progress', `tone-${tone}`, indeterminate && 'is-indeterminate')}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(value * 100)}
    >
      <span style={{ width: indeterminate ? undefined : percent(value) }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Fix text with `backticked` commands shown as code. */
export function FixText({ text }: { text: string }) {
  const parts = text.split(/`+([^`]+)`+/g);
  return <>{parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p))}</>;
}

// Notices: every problem says how to fix it
// ---------------------------------------------------------------------------

export function Notice({
  tone = 'info',
  title,
  fix,
  children,
  actions,
  onDismiss,
}: {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  title: ComponentChildren;
  fix?: string | null;
  children?: ComponentChildren;
  actions?: ComponentChildren;
  onDismiss?: () => void;
}) {
  const Icon = tone === 'success' ? IconCheckCircle : tone === 'info' ? IconInfo : IconAlert;
  return (
    <div class={cx('notice', `notice-${tone}`)} role={tone === 'danger' ? 'alert' : undefined}>
      <Icon class="notice-icon" size={16} />
      <div class="notice-body">
        <div class="notice-title">{title}</div>
        {children ? <div class="notice-text">{children}</div> : null}
        {fix ? (
          <div class="notice-fix">
            <span class="notice-fix-label">How to fix</span> <FixText text={fix} />
          </div>
        ) : null}
        {actions ? <div class="notice-actions">{actions}</div> : null}
      </div>
      {onDismiss ? <Button variant="ghost" size="sm" icon={<IconX size={14} />} label="Dismiss" onClick={onDismiss} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
  icon,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ComponentChildren;
  description?: ComponentChildren;
  disabled?: boolean;
  icon?: ComponentChildren;
}) {
  const id = useId();
  return (
    <div class={cx('toggle-row', disabled && 'is-disabled')}>
      {icon ? <span class="toggle-icon">{icon}</span> : null}
      <label class="toggle-text" for={id}>
        <span class="toggle-label">{label}</span>
        {description ? <span class="toggle-desc">{description}</span> : null}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        class={cx('switch', checked && 'is-on')}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span class="switch-thumb" />
      </button>
    </div>
  );
}

export function Checkbox({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ComponentChildren; disabled?: boolean }) {
  return (
    <label class={cx('checkbox', disabled && 'is-disabled')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span class="checkbox-box" aria-hidden="true">
        <IconCheck size={12} />
      </span>
      <span class="checkbox-text">{children}</span>
    </label>
  );
}

export function Field({ label, hint, children, htmlFor }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren; htmlFor?: string }) {
  return (
    <div class="field">
      <label class="field-label" for={htmlFor}>
        {label}
      </label>
      {children}
      {hint ? <div class="field-hint">{hint}</div> : null}
    </div>
  );
}

export function TextInput({
  id,
  value,
  onInput,
  placeholder,
  type = 'text',
  mono,
  list,
  disabled,
  onEnter,
  autoFocus,
  label,
}: {
  id?: string;
  value: string;
  onInput: (v: string) => void;
  placeholder?: string;
  type?: 'text' | 'password' | 'number' | 'url' | 'search';
  mono?: boolean;
  list?: string;
  disabled?: boolean;
  onEnter?: () => void;
  autoFocus?: boolean;
  label?: string;
}) {
  return (
    <input
      id={id}
      class={cx('input', mono && 'is-mono')}
      // The DOM typings model each input type separately; this component only passes text-like ones.
      type={type as 'text'}
      value={value}
      placeholder={placeholder}
      list={list}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-label={label}
      spellcheck={type === 'text' && !mono}
      autocomplete="off"
      onInput={(e) => onInput(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onEnter) onEnter();
      }}
    />
  );
}

export function TextArea({ id, value, onInput, placeholder, rows = 3, disabled, label }: { id?: string; disabled?: boolean; label?: string; value: string; onInput: (v: string) => void; placeholder?: string; rows?: number }) {
  return <textarea id={id} disabled={disabled} aria-label={label} class="input textarea" rows={rows} value={value} placeholder={placeholder} onInput={(e) => onInput(e.currentTarget.value)} />;
}

export function Select<T extends string>({
  id,
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  id?: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <select id={id} class="input select" value={value} aria-label={label} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * An input that looks like text until hovered or focused. Commits on blur or Enter; Escape restores the value.
 * Multiline grows with its content (Enter commits, Shift+Enter adds a line).
 */
export function QuietInput({
  value,
  onCommit,
  placeholder,
  multiline,
  mono,
  label,
  class: cls,
}: {
  value: string | null;
  onCommit: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  mono?: boolean;
  label: string;
  class?: string;
}) {
  const [draft, setDraft] = useState(value ?? '');
  const focused = useRef(false);
  const cancelled = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!focused.current) setDraft(value ?? '');
  }, [value]);
  // Older preview browsers without content-sized form controls need a measured height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (multiline && el && !CSS.supports('field-sizing', 'content')) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [draft, multiline]);
  const props = {
    ref,
    class: cx('quiet', mono && 'is-mono', cls),
    value: draft,
    placeholder,
    'aria-label': label,
    spellcheck: !mono,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      if (cancelled.current) {
        cancelled.current = false;
        setDraft(value ?? '');
        return;
      }
      const next = latest.current;
      // Show the saved value again; if the edit is accepted the new value arrives through props.
      setDraft(value ?? '');
      if (next !== (value ?? '')) onCommit(next);
    },
    onInput: (e: TargetedEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.currentTarget.value),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancelled.current = true;
        (e.currentTarget as HTMLElement).blur();
      } else if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
        e.preventDefault();
        (e.currentTarget as HTMLElement).blur();
      }
    },
  };
  return multiline ? <textarea rows={1} {...props} /> : <input type="text" {...props} />;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export function Card({ children, class: cls, title, actions, flush }: { children: ComponentChildren; class?: string; title?: ComponentChildren; actions?: ComponentChildren; flush?: boolean }) {
  return (
    <section class={cx('card', flush && 'is-flush', cls)}>
      {title || actions ? (
        <header class="card-head">
          {title ? <h2 class="card-title">{title}</h2> : <span />}
          {actions ? <div class="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function EmptyState({ art, title, children, actions }: { art?: ComponentChildren; title: ComponentChildren; children?: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <div class="empty">
      {art ? <div class="empty-art">{art}</div> : null}
      <h3 class="empty-title">{title}</h3>
      {children ? <div class="empty-text">{children}</div> : null}
      {actions ? <div class="empty-actions">{actions}</div> : null}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, label, panelId }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ComponentChildren; count?: number }[]; label: string; panelId?: string }) {
  const listRef = useRef<HTMLDivElement>(null);
  // When the tabs scroll sideways (a narrow pane), keep the selected one in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>('.tab.is-active');
    if (!list || !el || list.scrollWidth <= list.clientWidth) return;
    const box = list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < box.left) list.scrollLeft -= box.left - r.left;
    else if (r.right > box.right) list.scrollLeft += r.right - box.right;
  }, [value]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const focused = (e.target as HTMLElement).closest<HTMLElement>('[role=tab]')?.dataset.tab;
    const i = tabs.findIndex((t) => t.value === (focused ?? value));
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (next) {
      onChange(next.value);
      const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab="${next.value}"]`);
      el?.focus();
    }
  };
  return (
    <div class="tabs" role="tablist" aria-label={label} onKeyDown={onKey} ref={listRef}>
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          data-tab={t.value}
          id={panelId ? panelId + '-tab-' + t.value : undefined}
          aria-controls={value === t.value ? panelId : undefined}
          aria-selected={t.value === value}
          tabIndex={t.value === value ? 0 : -1}
          class={cx('tab', t.value === value && 'is-active')}
          onClick={() => onChange(t.value)}
        >
          {t.label}
          {t.count !== undefined ? <span class="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div class="loading" role="status">
      <Spinner size={18} />
      <span>{label}</span>
    </div>
  );
}

/** Renders "**bold**", "`code`" and "{{parameter}}" in step titles and text. */
export function Markup({ text }: { text: string }) {
  const out: ComponentChildren[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\{\{\s*([\w.-]+)\s*\}\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={k++}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<code key={k++}>{m[2]}</code>);
    else out.push(<span key={k++} class="param">{m[3]}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
