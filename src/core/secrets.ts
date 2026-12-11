// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Secrets that show up on screen or in speech (an API key in a terminal, a token in a URL) must not travel on into
// skills, knowledge files, MCP answers or prompts. Well-known credential shapes are masked; ordinary text is left
// alone. Screenshots themselves can't be masked: the UI says that they go to the chosen engine.

export const REDACTED = '[secret removed]';

const PATTERNS: RegExp[] = [
  // Private key blocks: up to the END line when there is one nearby. A key cut off on screen has no END line: then
  // the header and the key material after it go — runs of base64, an encrypted key's Proc-Type / DEK-Info lines, line
  // numbers, and line breaks written as real ones or as "\n" inside JSON — and the text after that stays.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:(?:\\[nr]|\s)*(?:\d{1,6}[ \t:|.)]+)?(?:[A-Za-z0-9+/=]{16,}|(?:Proc-Type|DEK-Info):[^\n\\]{0,80}))*)/g,
  // Anthropic, OpenAI (sk-, sk-proj-), Stripe live/test secret and restricted keys
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  // GitHub, GitLab, Slack, npm, Hugging Face
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  // AWS access key ids, Google API keys and OAuth access tokens, Slack incoming webhooks
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  /\bhttps:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g,
  // JSON Web Tokens
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

// Every quantifier that could run on is bounded or anchored, so masking stays fast on long transcripts (a private
// key header looks at most 16 KiB ahead for its END line).
// HTTP auth headers (capitalised as sent), or "token …" followed by something with a digit: not "basic training".
const AUTH_HEADER = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{16,})/g;
const TOKEN_WORD = /\b(bearer|token)\s+(?=[A-Za-z._~+/=-]{0,200}\d)([A-Za-z0-9._~+/=-]{16,})/gi;
// scheme://user:password@host — the scheme can't start inside a longer word, and every part is bounded.
const URL_PASSWORD = /((?<![\w+.-])[a-z][\w+.-]{0,30}:\/\/[^\s/:@]{1,256}:)([^\s/@]{1,256})@/gi;
// password=…, DB_PASSWORD: …, "apiKey": "…", AWS_SECRET_ACCESS_KEY=… (a value of six or more non-space characters).
const KEY_VALUE =
  /\b((?:[A-Za-z0-9]{1,20}[_-]){0,4}(?:password|passwd|pwd|secret(?:[_-]?access)?(?:[_-]?key)?|api[_-]?key|apikey|(?:access|refresh|auth|id)[_-]?token|client[_-]?secret|private[_-]?key)["']?\s*[:=]\s*)(["']?)(?!\[secret removed\])([^\s"']{6,})\2/gi;

/** Masks well-known credential shapes, bearer tokens, passwords in URLs and `password=` style values. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, REDACTED);
  return out
    .replace(AUTH_HEADER, (_m, kind: string) => `${kind} ${REDACTED}`)
    .replace(TOKEN_WORD, (_m, kind: string) => `${kind} ${REDACTED}`)
    .replace(URL_PASSWORD, `$1${REDACTED}@`)
    .replace(KEY_VALUE, `$1$2${REDACTED}$2`);
}

/** redactSecrets over every string inside a JSON-like value (a workflow, an automation brief) before it's written. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  return value;
}

/** True when the text holds something redactSecrets() would mask. */
export function hasSecret(text: string): boolean {
  return redactSecrets(text) !== text;
}
