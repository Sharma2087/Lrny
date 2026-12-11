// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { win32, posix } from 'node:path';

/** A launcher for the installed application or an Electron development checkout. */
export function cliLauncher(platform: NodeJS.Platform, executable: string, devApp?: string) {
  const windows = platform === 'win32';
  const paths = devApp ? [executable, devApp] : [executable];
  const isAbsolute = windows ? win32.isAbsolute : posix.isAbsolute;
  if (paths.some(path => !isAbsolute(path) || /[\r\n\0]/.test(path) || (windows && path.includes('"')))) {
    throw new Error('The app path cannot be used in a terminal launcher.');
  }
  if (windows) {
    const command = paths.map(path => '"' + path.replaceAll('%', '%%') + '"').join(' ');
    return { name: 'visuallearner.cmd', text: '@echo off\r\nsetlocal DisableDelayedExpansion\r\n' + command + ' --cli %*\r\nexit /b %errorlevel%\r\n' };
  }
  const command = paths.map(path => "'" + path.replaceAll("'", "'\\''") + "'").join(' ');
  return { name: 'visuallearner', text: '#!/bin/sh\nexec ' + command + ' --cli "$@"\n' };
}
