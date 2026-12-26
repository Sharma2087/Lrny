// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { SettingsSection } from './routes.ts';

/** Each section: its name in the navigation, and the one line under its heading. */
export const SECTION: Record<SettingsSection, { label: string; intro: string; keywords?: string }> = {
  engines: { label: 'Engines', intro: 'For a local or self-hosted model, choose Custom endpoint.', keywords: 'cloud endpoint local model Claude Code Codex vision reasoning OpenAI-compatible Ollama LM Studio' },
  privacy: { label: 'Privacy & data', intro: 'Where screenshots and transcripts go when a recording is processed, and what never leaves this computer.' },
  recording: { label: 'Recording', intro: 'What a new recording captures, and how speech is turned into a transcript on this computer.' },
  agents: { label: 'Agents & integrations', intro: 'How approved workflows reach Claude Code, Codex and other agents.' },
  library: { label: 'Library & storage', intro: 'Where recordings, workflows and projects are kept: plain folders you can open.' },
  diagnostics: { label: 'Diagnostics', intro: 'Review a local report to find out where recording or processing stopped.' },
  policy: { label: 'Policy notice', intro: 'Account requirements, data destinations and permissions for using Lrny at work.' },
  advanced: { label: 'Advanced', intro: 'Settings most people never need to change.' },
};
