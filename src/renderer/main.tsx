// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Renderer entry for the Electron app: renders the UI against the preload bridge (window.vl).
import { mountApp } from './app.tsx';

const root = document.getElementById('app');
if (root) {
  if (window.vl) mountApp(root, window.vl);
  else root.textContent = 'Lrny could not connect to its main process. Quit and reopen the app; if this keeps happening, reinstall it.';
}
