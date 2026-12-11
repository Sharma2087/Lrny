// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useLayoutEffect } from 'preact/hooks';
import { useApp } from '../state.tsx';

/** Move keyboard focus to a local search result once its containing view is ready. */
export function useSearchTarget(id: string | undefined, ready = true) {
  const { route } = useApp();
  useLayoutEffect(() => {
    if (!id || !ready) return;
    let target: HTMLElement | null = null;
    const frame = requestAnimationFrame(() => {
      target = document.getElementById(id);
      if (!target) return;
      for (let el: HTMLElement | null = target; el; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true;
      }
      target.classList.add('is-search-target');
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    return () => {
      cancelAnimationFrame(frame);
      target?.classList.remove('is-search-target');
    };
  }, [id, ready, route]);
}
