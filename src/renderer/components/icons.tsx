// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-FileCopyrightText: 2013-2023 Cole Bemis
// SPDX-License-Identifier: MIT

// Includes Feather icon artwork, adapted to Preact and the current text color. See build/licenses/feather.txt.
import type { ComponentChildren } from 'preact';

interface IconProps {
  size?: number;
  class?: string;
  title?: string;
}

function svg(children: ComponentChildren, { size = 16, class: cls, title }: IconProps, fill = false) {
  return (
    <svg
      class={`icon${cls ? ` ${cls}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

export const IconTiles = (p: IconProps) => svg(<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />, p);
export const IconRows = (p: IconProps) => svg(<path d="M3 5h18M3 12h18M3 19h18" />, p);
// Two offset panes and a clipped reflection, drawn on the same grid as the navigation icons.
export const IconGlass = (p: IconProps) =>
  svg(
    <>
      <rect x="3" y="7" width="14" height="14" rx="3" />
      <path d="M7 7V6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-1M7 14l3-3" />
    </>,
    p,
  );

export const IconLibrary = (p: IconProps) =>
  svg(
    <>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </>,
    p,
  );
export const IconRecord = (p: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />
    </>,
    p,
  );
export const IconDot = (p: IconProps) => svg(<circle cx="12" cy="12" r="7" />, p, true);
export const IconStop = (p: IconProps) => svg(<rect x="6" y="6" width="12" height="12" rx="2.5" />, p, true);
export const IconImport = (p: IconProps) =>
  svg(
    <>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </>,
    p,
  );
export const IconDownload = IconImport;
export const IconSettings = (p: IconProps) =>
  svg(
    <>
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
    </>,
    p,
  );
export const IconCheck = (p: IconProps) => svg(<polyline points="20 6 9 17 4 12" />, p);
export const IconCheckCircle = (p: IconProps) =>
  svg(
    <>
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <polyline points="22 4 12 14.01 9 11.01" />
    </>,
    p,
  );
export const IconX = (p: IconProps) =>
  svg(
    <>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </>,
    p,
  );
export const IconAlert = (p: IconProps) =>
  svg(
    <>
      <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </>,
    p,
  );
export const IconInfo = (p: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </>,
    p,
  );
export const IconChevronLeft = (p: IconProps) => svg(<polyline points="15 18 9 12 15 6" />, p);
export const IconChevronRight = (p: IconProps) => svg(<polyline points="9 18 15 12 9 6" />, p);
export const IconChevronDown = (p: IconProps) => svg(<polyline points="6 9 12 15 18 9" />, p);
export const IconFolder = (p: IconProps) => svg(<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />, p);
export const IconFile = (p: IconProps) =>
  svg(
    <>
      <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <polyline points="13 2 13 9 20 9" />
    </>,
    p,
  );
export const IconCopy = (p: IconProps) =>
  svg(
    <>
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>,
    p,
  );
export const IconTrash = (p: IconProps) =>
  svg(
    <>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </>,
    p,
  );
export const IconRefresh = (p: IconProps) =>
  svg(
    <>
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </>,
    p,
  );
export const IconUndo = (p: IconProps) =>
  svg(
    <>
      <polyline points="1 4 1 10 7 10" />
      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </>,
    p,
  );
export const IconMic = (p: IconProps) =>
  svg(
    <>
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
      <line x1="8" y1="23" x2="16" y2="23" />
    </>,
    p,
  );
export const IconSpeaker = (p: IconProps) =>
  svg(
    <>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
    </>,
    p,
  );
export const IconPointer = (p: IconProps) =>
  svg(
    <>
      <path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z" />
      <path d="M13 13l6 6" />
    </>,
    p,
  );
export const IconFlag = (p: IconProps) =>
  svg(
    <>
      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
      <line x1="4" y1="22" x2="4" y2="15" />
    </>,
    p,
  );
export const IconTerminal = (p: IconProps) =>
  svg(
    <>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </>,
    p,
  );
export const IconKey = (p: IconProps) =>
  svg(<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />, p);
export const IconShield = (p: IconProps) => svg(<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />, p);
export const IconZap = (p: IconProps) => svg(<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />, p);
export const IconLink = (p: IconProps) =>
  svg(
    <>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </>,
    p,
  );
export const IconWave = (p: IconProps) => svg(<polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />, p);
export const IconPlus = (p: IconProps) =>
  svg(
    <>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </>,
    p,
  );
export const IconMinus = (p: IconProps) => svg(<line x1="5" y1="12" x2="19" y2="12" />, p);
export const IconFit = (p: IconProps) =>
  svg(<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />, p);
export const IconClock = (p: IconProps) =>
  svg(
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>,
    p,
  );
export const IconChat = (p: IconProps) =>
  svg(
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />,
    p,
  );
export const IconBulb = (p: IconProps) => svg(<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" />, p);
export const IconNight = (p: IconProps) =>
  svg(<path d="M20.8 13.5A9 9 0 0 1 10.5 3.2a9 9 0 1 0 10.3 10.3Z" />, p);

export const IconDark = (p: IconProps) =>
  svg(<><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" /></>, p);

export const IconLight = (p: IconProps) =>
  svg(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5" /></>, p);

export const IconMonitor = (p: IconProps) =>
  svg(
    <>
      <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </>,
    p,
  );
export const IconWindow = (p: IconProps) =>
  svg(
    <>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <line x1="2" y1="9" x2="22" y2="9" />
    </>,
    p,
  );
export const IconBranch = (p: IconProps) =>
  svg(
    <>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </>,
    p,
  );
export const IconUsers = (p: IconProps) =>
  svg(
    <>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>,
    p,
  );
export const IconArrowRight = (p: IconProps) =>
  svg(
    <>
      <line x1="5" y1="12" x2="19" y2="12" />
      <polyline points="12 5 19 12 12 19" />
    </>,
    p,
  );
export const IconSearch = (p: IconProps) =>
  svg(
    <>
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </>,
    p,
  );
export const IconFilm = (p: IconProps) =>
  svg(
    <>
      <rect x="2" y="2" width="20" height="20" rx="2.18" />
      <line x1="7" y1="2" x2="7" y2="22" />
      <line x1="17" y1="2" x2="17" y2="22" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <line x1="2" y1="7" x2="7" y2="7" />
      <line x1="2" y1="17" x2="7" y2="17" />
      <line x1="17" y1="17" x2="22" y2="17" />
      <line x1="17" y1="7" x2="22" y2="7" />
    </>,
    p,
  );
export const IconLock = (p: IconProps) =>
  svg(
    <>
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>,
    p,
  );
export const IconPrompter = (p: IconProps) => svg(<><rect x="3" y="3" width="18" height="14" rx="2"/><path d="M7 8h10M7 12h6m-1 5v4m-4 0h8"/></>, p);
export const IconKeyboard = (p: IconProps) =>
  svg(
    <>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </>,
    p,
  );
export const IconEye = (p: IconProps) =>
  svg(
    <>
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </>,
    p,
  );
export const IconExternal = (p: IconProps) =>
  svg(
    <>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </>,
    p,
  );

// Keep the open-book silhouette in assets/lrny.svg. Only the turning page moves.
export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg class="brand-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path fill="currentColor" d="M4 12C14 13 22 17 29 24V55C22 48 13 44 4 43Z" />
      <path class="brand-page" fill="var(--accent)" d="M34 22L51 5V28L34 45Z" />
      <path fill="var(--accent)" d="M34 51C42 43 51 37 60 34V43C50 46 42 51 34 57Z" />
    </svg>
  );
}
