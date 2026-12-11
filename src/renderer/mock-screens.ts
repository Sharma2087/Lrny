// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Generated SVG "screenshots" for the browser preview: the Teamspace chat app and the BuildBoard CI dashboard
// (the same mock apps the fixture records), a terminal, plus before-frame click boxes and zoom crops.

const W = 1280;
const H = 800;
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, Menlo, Consolas, monospace";

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface TextOpts {
  size?: number;
  fill?: string;
  weight?: number;
  mono?: boolean;
  anchor?: 'start' | 'middle' | 'end';
}

function text(x: number, y: number, s: string, o: TextOpts = {}): string {
  return `<text x="${x}" y="${y}" font-family="${o.mono ? MONO : FONT}" font-size="${o.size ?? 14}" font-weight="${o.weight ?? 400}" fill="${o.fill ?? '#1f2328'}" text-anchor="${o.anchor ?? 'start'}">${esc(s)}</text>`;
}

function rect(x: number, y: number, w: number, h: number, fill: string, extra = ''): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;
}

function button(x: number, y: number, w: number, label: string, kind: 'primary' | 'plain' | 'danger' = 'plain'): string {
  const fill = kind === 'primary' ? '#2f6feb' : kind === 'danger' ? '#d1242f' : '#f6f8fa';
  const stroke = kind === 'plain' ? 'stroke="#d0d7de"' : '';
  const color = kind === 'plain' ? '#1f2328' : '#ffffff';
  return rect(x, y, w, 34, fill, `rx="6" ${stroke}`) + text(x + w / 2, y + 22, label, { size: 14, weight: 600, fill: color, anchor: 'middle' });
}

function chrome(app: string, title: string, body: string, dark = false): string {
  return (
    rect(0, 0, W, H, dark ? '#0d1117' : '#ffffff') +
    rect(0, 0, W, 34, dark ? '#161b22' : '#ececec') +
    `<circle cx="20" cy="17" r="6" fill="#ff5f57"/><circle cx="40" cy="17" r="6" fill="#febc2e"/><circle cx="60" cy="17" r="6" fill="#28c840"/>` +
    text(W / 2, 22, `${app} — ${title}`, { size: 13, fill: dark ? '#8b949e' : '#6e7781', anchor: 'middle' }) +
    body
  );
}

// ---------------------------------------------------------------------------
// Teamspace (chat)
// ---------------------------------------------------------------------------

export interface TeamspaceOpts {
  channel?: string;
  composer?: string;
  replied?: boolean;
  focusComposer?: boolean;
}

export function teamspace(o: TeamspaceOpts = {}): string {
  const channel = o.channel ?? 'builds';
  const channels = ['general', 'builds', 'deploys', 'payments-team', 'random'];
  let side = rect(0, 34, 250, H - 34, '#1e2a3a') + text(24, 74, 'Acme', { size: 18, weight: 700, fill: '#ffffff' }) + text(24, 96, '● Maya Chen', { size: 13, fill: '#7ee2a8' });
  side += text(24, 136, 'Channels', { size: 12, weight: 600, fill: '#9fb0c6' });
  channels.forEach((c, i) => {
    const y = 152 + i * 32;
    if (c === channel) side += rect(10, y, 230, 28, '#3b5bdb', 'rx="6"');
    side += text(26, y + 19, `# ${c}`, { size: 14, fill: c === channel ? '#ffffff' : '#c9d4e3', weight: c === channel ? 600 : 400 });
  });
  side += text(24, 340, 'Direct messages', { size: 12, weight: 600, fill: '#9fb0c6' });
  ['Alex Rivera', 'Priya Natarajan', 'Sam Okafor'].forEach((n, i) => {
    side += text(26, 372 + i * 30, `○ ${n}`, { size: 14, fill: '#c9d4e3' });
  });

  let main = rect(250, 34, W - 250, 58, '#ffffff') + rect(250, 91, W - 250, 1, '#e5e7eb');
  main += text(276, 70, `# ${channel}`, { size: 18, weight: 700 }) + text(W - 30, 70, '12 members', { size: 13, fill: '#6e7781', anchor: 'end' });

  const msg = (y: number, who: string, time: string, color: string) =>
    rect(276, y, 36, 36, color, 'rx="8"') + text(294, y + 24, who.charAt(0), { size: 16, weight: 700, fill: '#fff', anchor: 'middle' }) + text(326, y + 14, who, { size: 15, weight: 700 }) + text(326 + who.length * 8.6 + 10, y + 14, time, { size: 12, fill: '#6e7781' });

  main += msg(118, 'Priya Natarajan', '10:31', '#c2255c') + text(326, 156, 'Deploy of checkout-web is out on staging.', { size: 15 });
  main += msg(186, 'BuildBoard', '10:42 · APP', '#2f6feb');
  main += rect(326, 212, 560, 118, '#fff8f8', 'rx="8" stroke="#f1c0c0"') + rect(326, 212, 5, 118, '#d1242f', 'rx="2"');
  main += text(346, 240, 'Build #482 failed · payments-service · main', { size: 15, weight: 700, fill: '#a40e26' });
  main += text(346, 264, 'integration-tests exited with code 137 after 6m 12s', { size: 14, fill: '#57606a' });
  main += button(346, 282, 168, 'Open in BuildBoard', 'plain') + button(526, 282, 110, 'Mute alerts', 'plain');
  main += msg(350, 'Maya Chen', '10:43', '#0b7285') + text(326, 388, 'On it — looking at the logs now.', { size: 15 });
  if (o.replied) {
    main += msg(418, 'Maya Chen', '10:49', '#0b7285') + text(326, 456, 'Raised the memory limit to 4096 MB and re-ran #482. It’s green now.', { size: 15 });
  }
  const composerY = 706;
  main += rect(276, composerY, W - 306, 64, '#ffffff', `rx="10" stroke="${o.focusComposer ? '#3b5bdb' : '#d0d7de'}" stroke-width="${o.focusComposer ? 2 : 1}"`);
  main += o.composer ? text(296, composerY + 38, o.composer, { size: 15 }) : text(296, composerY + 38, `Message #${channel}`, { size: 15, fill: '#8c959f' });
  return chrome('Teamspace', `#${channel}`, side + main);
}

// ---------------------------------------------------------------------------
// BuildBoard (CI dashboard)
// ---------------------------------------------------------------------------

export type BuildTab = 'Summary' | 'Logs' | 'Tests' | 'Settings';

export interface BuildBoardOpts {
  tab: BuildTab;
  memory?: string;
  focusMemory?: boolean;
  saved?: boolean;
  running?: boolean;
}

export const TAB_X: Record<BuildTab, number> = { Summary: 40, Logs: 150, Tests: 236, Settings: 326 };

export function buildboard(o: BuildBoardOpts): string {
  let b = rect(0, 34, W, 54, '#0f1b2d') + text(28, 68, '◆ BuildBoard', { size: 18, weight: 700, fill: '#ffffff' });
  b += text(200, 67, 'payments-service ▾', { size: 14, fill: '#b6c2d6' }) + text(W - 28, 67, 'Maya Chen', { size: 13, fill: '#b6c2d6', anchor: 'end' });
  b += text(40, 128, 'Run #482', { size: 26, weight: 700 });
  const status = o.running ? ['Running', '#9a6700', '#fff8c5'] : ['Failed', '#a40e26', '#ffebe9'];
  b += rect(168, 106, 86, 28, status[2] as string, 'rx="14"') + text(211, 125, status[0] as string, { size: 13, weight: 700, fill: status[1] as string, anchor: 'middle' });
  b += text(40, 154, 'main · 3f9c2e1 “Bump payments SDK to 4.2” · started 10:35', { size: 14, fill: '#57606a' });
  b += button(W - 150, 108, 110, 'Re-run', 'primary') + button(W - 272, 108, 110, 'Cancel', 'plain');
  // Tabs
  b += rect(0, 176, W, 1, '#d8dee4');
  (Object.keys(TAB_X) as BuildTab[]).forEach((t) => {
    const x = TAB_X[t];
    const active = t === o.tab;
    b += text(x, 202, t, { size: 15, weight: active ? 700 : 500, fill: active ? '#1f2328' : '#57606a' });
    if (active) b += rect(x - 4, 214, t.length * 9 + 8, 3, '#fd8c73', 'rx="1.5"');
  });
  b += rect(0, 217, W, 1, '#d8dee4');

  if (o.tab === 'Summary') {
    const jobs: [string, string, string][] = [
      ['checkout', '✓', '0m 08s'],
      ['build', '✓', '1m 42s'],
      ['unit-tests', '✓', '2m 03s'],
      ['integration-tests', o.running ? '◌' : '✕', o.running ? 'running' : '6m 12s'],
      ['deploy-staging', '–', 'skipped'],
    ];
    b += text(40, 262, 'Jobs', { size: 16, weight: 700 });
    jobs.forEach(([name, mark, t], i) => {
      const y = 282 + i * 56;
      const bad = mark === '✕';
      b += rect(40, y, 760, 46, bad ? '#fff8f8' : '#f6f8fa', `rx="8" stroke="${bad ? '#f1c0c0' : '#d8dee4'}"`);
      b += text(62, y + 29, mark, { size: 16, weight: 700, fill: mark === '✓' ? '#1a7f37' : bad ? '#d1242f' : mark === '◌' ? '#9a6700' : '#8c959f' });
      b += text(92, y + 29, name, { size: 15, weight: 600 }) + text(780, y + 29, t, { size: 14, fill: '#57606a', anchor: 'end' });
    });
    b += rect(840, 240, 400, 200, '#f6f8fa', 'rx="10" stroke="#d8dee4"') + text(862, 272, 'Resources', { size: 15, weight: 700 });
    b += text(862, 304, `Memory limit: ${o.memory ?? '2048'} MB`, { size: 14, fill: '#57606a' }) + text(862, 330, 'Timeout: 30 minutes', { size: 14, fill: '#57606a' });
    b += text(862, 356, 'Runner: linux-8gb', { size: 14, fill: '#57606a' });
  }

  if (o.tab === 'Logs') {
    b += rect(40, 240, W - 80, 500, '#0d1117', 'rx="10"');
    const lines: [string, string][] = [
      ['$ run integration-tests', '#8b949e'],
      ['Step 4/7 : npm run test:integration', '#c9d1d9'],
      ['> payments-service@4.2.0 test:integration', '#c9d1d9'],
      ['PASS  test/refunds.int.test.ts (41 s)', '#3fb950'],
      ['PASS  test/ledger.int.test.ts (58 s)', '#3fb950'],
      ['RUNS  test/checkout_flow.int.test.ts', '#d29922'],
      ['<--- Last few GCs --->', '#8b949e'],
      ['[412:0x7f8] 371802 ms: Mark-Compact 2039.6 (2083.1) -> 2031.2 (2084.8) MB', '#8b949e'],
      ['FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', '#ff7b72'],
      ['integration-tests: Killed', '#ff7b72'],
      ['Container exited: OOMKilled (exit code 137)', '#ff7b72'],
      ['Job failed after 6m 12s', '#ff7b72'],
    ];
    lines.forEach(([l, c], i) => {
      b += text(64, 280 + i * 34, l, { size: 15, mono: true, fill: c, weight: c === '#ff7b72' ? 700 : 400 });
    });
    b += rect(52, 280 + 9 * 34 - 24, W - 104, 34 * 2 + 8, 'none', 'rx="6" stroke="#ff7b72" stroke-opacity="0.55" stroke-dasharray="4 4"');
  }

  if (o.tab === 'Tests') {
    b += text(40, 262, 'Tests in run #482', { size: 16, weight: 700 }) + text(W - 40, 262, '214 passed · 1 failed', { size: 14, fill: '#57606a', anchor: 'end' });
    const rows: [string, string, string][] = [
      ['checkout_flow.int.test.ts › completes a 3-D Secure payment', 'Failed · failed 3 of the last 10 runs', 'flaky'],
      ['refunds.int.test.ts › partial refund updates the ledger', 'Passed', 'ok'],
      ['ledger.int.test.ts › nightly reconciliation balances', 'Passed', 'ok'],
      ['webhooks.int.test.ts › retries a failed delivery', 'Passed', 'ok'],
    ];
    rows.forEach(([name, st, kind], i) => {
      const y = 284 + i * 74;
      const bad = kind === 'flaky';
      b += rect(40, y, W - 80, 62, bad ? '#fff8f8' : '#ffffff', `rx="8" stroke="${bad ? '#f1c0c0' : '#d8dee4'}"`);
      b += text(64, y + 26, name, { size: 15, weight: 600 }) + text(64, y + 47, st, { size: 13, fill: bad ? '#a40e26' : '#1a7f37' });
      if (bad) {
        b += rect(700, y + 17, 64, 24, '#fff8c5', 'rx="12"') + text(732, y + 34, 'Flaky', { size: 12, weight: 700, fill: '#9a6700', anchor: 'middle' });
        b += button(W - 290, y + 14, 120, 'Quarantine', 'plain') + button(W - 160, y + 14, 110, 'Assign ▾', 'plain');
      }
    });
  }

  if (o.tab === 'Settings') {
    b += text(40, 262, 'Resources', { size: 18, weight: 700 }) + text(40, 286, 'Applies to every job in this pipeline.', { size: 14, fill: '#57606a' });
    b += text(40, 326, 'Memory limit (MB)', { size: 14, weight: 600 });
    b += rect(40, 336, 360, 40, '#ffffff', `rx="6" stroke="${o.focusMemory ? '#2f6feb' : '#d0d7de'}" stroke-width="${o.focusMemory ? 2 : 1}"`);
    b += text(54, 362, o.memory ?? '2048', { size: 15 });
    b += text(40, 408, 'Timeout (minutes)', { size: 14, weight: 600 }) + rect(40, 418, 360, 40, '#ffffff', 'rx="6" stroke="#d0d7de"') + text(54, 444, '30', { size: 15 });
    b += text(40, 490, 'Runner', { size: 14, weight: 600 }) + rect(40, 500, 360, 40, '#f6f8fa', 'rx="6" stroke="#d0d7de"') + text(54, 526, 'linux-8gb ▾', { size: 15 });
    b += button(40, 570, 96, 'Save', 'primary') + button(148, 570, 96, 'Discard', 'plain');
    if (o.saved) {
      b += rect(W - 300, 240, 260, 48, '#dafbe1', 'rx="10" stroke="#4ac26b"') + text(W - 276, 270, '✓  Saved', { size: 15, weight: 700, fill: '#1a7f37' });
    }
  }
  return chrome('BuildBoard', `payments-service #482 · ${o.tab}`, b);
}

export function terminal(): string {
  let b = '';
  const lines = ['~/src/payments-service  main', '$ npm test', '  214 passing (38s)', '$ git status', 'On branch main', 'nothing to commit, working tree clean', '$ _'];
  lines.forEach((l, i) => {
    b += text(30, 80 + i * 30, l, { size: 16, mono: true, fill: i === 0 ? '#7ee787' : '#c9d1d9' });
  });
  return chrome('Terminal', 'zsh', b, true);
}

export function desktop(inner: string): string {
  return rect(0, 0, W, H, '#5f6f8f') + `<g transform="translate(90,60) scale(0.86)">${inner}</g>` + rect(0, 0, W, 24, 'rgba(255,255,255,0.65)') + text(W - 20, 17, 'Tue 10:42', { size: 13, anchor: 'end', fill: '#1f2328' });
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

export interface Click {
  x: number;
  y: number;
}

function clickBox(c: Click): string {
  return `<rect x="${c.x - 26}" y="${c.y - 22}" width="52" height="44" rx="6" fill="none" stroke="#ff2d2d" stroke-width="4"/><circle cx="${c.x}" cy="${c.y}" r="4" fill="#ff2d2d"/>`;
}

function wrapSvg(body: string, view = `0 0 ${W} ${H}`, width = W, height = H): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${view}">${body}</svg>`;
}

export function toDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** A full frame; before frames carry the red click box. */
export function frame(screen: string, click?: Click): string {
  return toDataUrl(wrapSvg(screen + (click ? clickBox(click) : '')));
}

/** The 768×480 zoom crop around a click (2× magnification). */
export function zoom(screen: string, click: Click): string {
  const w = 384;
  const h = 240;
  const x = Math.min(Math.max(0, click.x - w / 2), W - w);
  const y = Math.min(Math.max(0, click.y - h / 2), H - h);
  return toDataUrl(wrapSvg(screen + clickBox(click), `${x} ${y} ${w} ${h}`, 768, 480));
}

export function thumbnail(screen: string): string {
  return toDataUrl(wrapSvg(screen, `0 0 ${W} ${H}`, 320, 200));
}
