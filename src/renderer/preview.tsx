// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Browser preview entry (`npm run preview`): installs the in-memory mock API when no bridge exists, then renders the
// same app. Reloads when esbuild rebuilds.
import { mountApp } from './app.tsx';
import { createMockApi } from './mock-api.ts';

// ?empty=1 shows the first-run state; ?platform=win32 shows Windows labels.
if (!('vl' in window) || !window.vl) window.vl = createMockApi({ empty: new URLSearchParams(location.search).has('empty') });

const root = document.getElementById('app');
if (root) mountApp(root, window.vl);

try {
  new EventSource('/esbuild').addEventListener('change', () => location.reload());
} catch {
  // Not served by esbuild: no live reload.
}
