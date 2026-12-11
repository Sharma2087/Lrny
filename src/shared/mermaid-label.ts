// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { oneLine } from '../core/export/sanitize.ts';

/** Outline only so the receiving Markdown viewer controls the text and background. */
export const decisionClass = '  classDef decisionNode stroke:#627fa8,stroke-width:2px';

const LABEL_MAX = 80;

const ENTITIES: Record<string, string> = {
  '#': '#35;',
  '"': '#quot;',
  '&': '#amp;',
  '<': '#lt;',
  '>': '#gt;',
  '[': '#91;',
  ']': '#93;',
  '{': '#123;',
  '}': '#125;',
  '(': '#40;',
  ')': '#41;',
  '|': '#124;',
  '`': '#96;',
  ';': '#59;',
  '\\': '#92;',
  '$': '#36;',
  '!': '#33;',
  '%': '#37;',
};

/** A label safe inside Mermaid double quotes: one line, shortened, unsafe characters as entity codes. */
export function mermaidText(text: string | null | undefined, max = LABEL_MAX): string {
  let s = oneLine(text);
  if (s.length > max) s = s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').replace(/\s+\S*$/, '') + '…';
  return s.replace(/[#"&<>[\]{}()|`;\\$!%]/g, (c) => ENTITIES[c] ?? c);
}

