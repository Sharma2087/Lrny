// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

export type LaunchMode = { kind: 'cli'; args: string[] } | { kind: 'app' | 'mcp' | 'self-check' | 'live-check' };

/** A mode switch belongs to the app only at its entry point. Everything after --cli is the caller's CLI argv. */
export function launchMode(argv: readonly string[], defaultApp: boolean, development: boolean): LaunchMode {
  const input = argv.slice(defaultApp ? 2 : 1);
  switch (input[0]) {
    case '--cli': return { kind: 'cli', args: input.slice(1) };
    case '--mcp-stdio': return { kind: 'mcp' };
    case '--self-check': return { kind: 'self-check' };
    case '--live-check': return { kind: development ? 'live-check' : 'app' };
    default: return { kind: 'app' };
  }
}
