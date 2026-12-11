// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { rankSearch, searchActions, type SearchEntry } from '../../core/search.ts';
import { plainTitle } from '../format.ts';
import { useApp } from '../state.tsx';
import { closeCoveredDialogs, useModal } from './dialog.tsx';
import { IconArrowRight, IconBranch, IconChat, IconCheckCircle, IconFile, IconFilm, IconLibrary, IconLock, IconSearch, IconSettings } from './icons.tsx';
import { Badge, Button, Kbd, Spinner, cx } from './ui.tsx';

const KIND = { workflow: 'Workflow', step: 'Step', question: 'Question', fact: 'Fact', note: 'Note', recording: 'Recording', action: 'Action' };
const ICON = { workflow: IconLibrary, step: IconBranch, question: IconChat, fact: IconCheckCircle, note: IconFile, recording: IconFilm, action: IconSettings };

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const { api, navigate } = useApp();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SearchEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [position, setPosition] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const panel = useModal(onClose);
  const id = useId();
  const entries = useMemo(() => [...searchActions(), ...items], [items]);
  const results = useMemo(() => rankSearch(entries, query, 40), [entries, query]);
  const current = Math.min(position, Math.max(results.length - 1, 0));

  useEffect(() => {
    let active = true;
    let sequence = 0;
    const load = async () => {
      const request = ++sequence;
      try {
        const index = await api.getSearchIndex();
        if (active && sequence === request) { setItems(index); setFailed(false); }
      } catch {
        if (active && sequence === request) { setItems([]); setFailed(true); }
      } finally {
        if (active && sequence === request) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    const off = api.on('library-changed', () => { void load(); });
    return () => { active = false; off(); };
  }, [api, retry]);

  useLayoutEffect(() => {
    document.getElementById(id + '-' + current)?.scrollIntoView({ block: 'nearest' });
  }, [current, query]);

  const open = (entry: SearchEntry | undefined) => {
    if (!entry) return;
    closeCoveredDialogs(panel.current);
    onClose();
    navigate(entry.route);
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'Enter') { e.preventDefault(); open(results[current]); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) setPosition((current + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
    }
  };
  return (
    <div class="overlay palette-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="palette" ref={panel} role="dialog" aria-modal="true" aria-label="Search library" tabIndex={-1}>
        <div class="palette-field">
          <IconSearch size={20} />
          <input ref={input} data-autofocus role="combobox" aria-label="Search your library or run an action"
            aria-autocomplete="list" aria-expanded="true" aria-controls={id} aria-activedescendant={results.length ? id + '-' + current : undefined}
            placeholder="Search your library or run an action…" value={query} autoComplete="off" spellcheck={false}
            onInput={(e) => { setQuery(e.currentTarget.value); setPosition(0); }} onKeyDown={keyDown} />
          <button class="palette-esc" type="button" onClick={onClose} aria-label="Close search"><Kbd>Esc</Kbd></button>
        </div>
        {failed && <div class="palette-error" role="alert"><span>Couldn’t read the library.</span><Button size="sm" onClick={() => { setRetry(n => n + 1); input.current?.focus(); }}>Try again</Button></div>}
        <div class="palette-list" id={id} role="listbox" aria-label="Search results">
          {results.map((entry, i) => {
            const Icon = ICON[entry.kind];
            return <div key={entry.id} id={id + '-' + i} class={cx('palette-row', i === current && 'is-current')}
              role="option" aria-selected={i === current} onMouseDown={(e) => e.preventDefault()} onClick={() => open(entry)}>
              <Icon size={17} />
              <span class="palette-result"><strong>{plainTitle(entry.title)}</strong>
                <small>{KIND[entry.kind]}{entry.kind !== 'action' && <> · {entry.project ?? 'No project'}</>}
                  {entry.detail && <> · {plainTitle(entry.detail)}</>}
                </small>
              </span>
              {entry.draft && <Badge tone="warning">Draft</Badge>}
              {i === current && <IconArrowRight size={14} />}
            </div>;
          })}
        </div>
        {!results.length && <div class="palette-empty" role="status">{loading ? <><Spinner size={15} /> Reading the library…</> :
          failed ? 'Actions are still available.' : <>No matches for “{query}”. Try a title, app, or a few words from a recording’s notes.</>}</div>}
        <div class="palette-foot"><span><IconLock size={12} /> Local search</span>
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> move <Kbd>Enter</Kbd> open</span></div>
      </div>
    </div>
  );
}
