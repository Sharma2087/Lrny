// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

export const NAME_MAX = 64;

export function knowledgeSkillName(projectSlug: string): string {
  const suffix = '-knowledge';
  return slugify(projectSlug, NAME_MAX - suffix.length) + suffix;
}

/** Lowercase, hyphen-separated, ≤ max characters — valid as an Agent Skill name. */
export function slugify(text: string, max = NAME_MAX): string {
  const s = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = s.slice(0, max).replace(/-+$/g, '');
  return cut || 'workflow';
}

