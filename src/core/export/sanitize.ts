// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Untrusted text (screens, meetings) goes into skills that agents load. Neutralise the syntax agents execute or
// substitute, keep the text reading the same to a person, and keep every frontmatter value within the skill limits.
import { redactSecrets } from '../secrets.ts';
import { NAME_MAX, slugify } from '../../shared/slug.ts';

/** U+2060 WORD JOINER: invisible, not whitespace (JS \s does not match it), so it breaks a token without changing how it reads. */
export const ZW = '\u2060';

/**
 * Neutralises `!`cmd`` (shell injection), fences opened with three backticks and `!`, `$ARGUMENTS`, positional
 * `$0`…`$9` and `${`, and masks credentials (see secrets.ts). Idempotent: neutralised text contains none of the
 * patterns any more.
 */
export function neutralize(text: string): string {
  return redactSecrets(text)
    .replace(/(`{3,}|~{3,})([ \t]*)!/g, `$1$2${ZW}!`)
    .replace(/!(?=`)/g, `!${ZW}`)
    .replace(/\$(?=ARGUMENTS|[0-9]|\{)/g, `$${ZW}`);
}

/** True when text still contains a pattern an agent would execute or substitute. */
export function hasInjection(text: string): boolean {
  return /(`{3,}|~{3,})[ \t]*!/.test(text) || /!`/.test(text) || /\$(ARGUMENTS|[0-9]|\{)/.test(text);
}

/** One line: control characters and line breaks become spaces, runs of spaces collapse. */
export function oneLine(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** Multi-line text with control characters removed and line endings normalised. */
export function cleanText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
}

export { NAME_MAX };
export const DESCRIPTION_MAX = 1024;

/** Agent Skill name: lowercase letters, digits and single hyphens, ≤ 64 characters, no leading/trailing hyphen. */
export function skillName(text: string): string {
  return slugify(text, NAME_MAX);
}

/** Agent Skill description: one line, ≤ 1024 characters, no `<` or `>`, nothing an agent would execute. */
export function skillDescription(text: string): string {
  const s = neutralize(oneLine(text).replace(/</g, '‹').replace(/>/g, '›'));
  if (s.length <= DESCRIPTION_MAX) return s;
  let cut = s.slice(0, DESCRIPTION_MAX - 1).replace(/[\ud800-\udbff]$/, '');
  const space = cut.lastIndexOf(' ');
  if (space > DESCRIPTION_MAX - 80) cut = cut.slice(0, space);
  return cut.replace(/[\s\u2060]+$/, '') + '…';
}

/** A YAML scalar that always reads back as the same string: plain when unambiguous, otherwise double-quoted (JSON is valid YAML). */
export function yamlString(value: string): string {
  const plain = /^[a-z][a-z0-9-]*$/i.test(value) && !/^(true|false|yes|no|on|off|y|n|null)$/i.test(value);
  return plain ? value : JSON.stringify(value);
}

/** Frontmatter block with a valid name and description. */
export function frontmatter(name: string, description: string): string {
  return `---\nname: ${yamlString(skillName(name))}\ndescription: ${JSON.stringify(skillDescription(description))}\n---\n`;
}

/** Inline code span that survives backticks inside the text (CommonMark: a longer fence than any run inside). */
export function code(text: string): string {
  const s = oneLine(text);
  if (!s) return '``';
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** A fenced block whose fence is longer than any backtick run in the content. */
export function fenced(content: string, info = 'text'): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${info}\n${content.replace(/\n+$/, '')}\n${fence}`;
}

/** Text placed inside **bold**: one line, asterisks that would close the emphasis early are escaped. */
export function boldText(text: string): string {
  return `**${oneLine(text).replace(/\*/g, '\\*')}**`;
}
