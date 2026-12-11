// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { policySources } from '../../shared/policy-sources.ts';
import { Card } from '../components/ui.tsx';
import { IconFile } from '../components/icons.tsx';
import { useApp } from '../state.tsx';

export function UserGuideButton({ sidebar = false }: { sidebar?: boolean }) {
  const { api, attempt } = useApp();
  return <button type="button" class={sidebar ? 'sidebar-guide' : 'btn btn-secondary btn-sm'} title="Open the illustrated PDF guide"
    onClick={() => void attempt(() => api.openUserGuide(), 'Reopen Lrny and try User guide again.')}>
    <IconFile size={15} /> {sidebar ? 'User guide' : 'Open user guide (PDF)'}
  </button>;
}

function Source({ href, children }: { href: string; children: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

export function PolicyNotice() {
  return <div class="policy-notice">
    <Card title="Using your accounts" actions={<span class="small muted">Reviewed 9 December 2026</span>}>
      <section><h3>Claude and Claude Code</h3>
        <p>For app processing, choose the Anthropic API with your own Console key, or configure the official Claude Code CLI for a supported cloud account. Lrny requires a cloud route for CLI processing. Use your subscription in Claude Code itself to open approved skills. Products that run Claude Code are also subject to Anthropic’s commercial licensing conditions.</p>
        <p class="policy-sources"><Source href={policySources.claudeRules}>Claude credential and licensing rules</Source><Source href={policySources.claudeHeadless}>Programmatic use</Source><Source href={policySources.claudeUsage}>Usage policy</Source></p>
      </section>
      <section><h3>Codex CLI and ChatGPT</h3>
        <p>Lrny runs the installed Codex CLI in read-only, ephemeral mode. The CLI handles authentication. An eligible ChatGPT account uses its plan allowance. API authentication uses API billing. OpenAI recommends API-key sign-in for programmatic use. Follow your workspace’s sign-in, data and usage rules.</p>
        <p>For commercial or hosted integrations, use an authorized API or verify eligibility for OpenAI’s separate Sign in with ChatGPT program. This desktop app uses local CLI execution.</p>
        <p class="policy-sources"><Source href={policySources.codexExec}>Codex automation</Source><Source href={policySources.chatgptIntegration}>App sign-in requirements</Source><Source href={policySources.openaiUsage}>Usage policies</Source></p>
      </section>
      <p class="policy-independent">Lrny is an independent open-source project. It is not affiliated with or endorsed by Anthropic or OpenAI, and it gives no assurance on their behalf. This notice describes how the app works and is not legal advice. Your agreement with each provider applies to your use. If you are unsure, check with that provider.</p>
    </Card>
    <Card title="At work"><p>Before recording, obtain permission for the meeting, screen and intended use. Before processing, check the recipient shown for each engine and your organization’s provider, retention and sharing rules. A successful test confirms connectivity.</p>
      <p>Use your own authorized account and observe its limits. Review the exact files and destination before sharing. Opening an approved skill in an agent can send its contents to that agent’s provider. The receiving agent still needs permission for the target service and action.</p>
      <p>In Claude or ChatGPT Projects, upload the reviewed Markdown to the intended project yourself. Its account terms and sharing settings apply.</p>
      <p class="policy-sources"><Source href={policySources.claudeIndividual}>Anthropic individual terms</Source><Source href={policySources.claudeTerms}>Anthropic commercial terms</Source><Source href={policySources.openaiTerms}>OpenAI individual terms</Source><Source href={policySources.openaiBusiness}>OpenAI business agreement</Source></p>
    </Card>
    <Card title="User guide" actions={<UserGuideButton />}><p>Illustrated steps for choosing an engine, recording a task, reviewing the evidence and sharing approved work.</p></Card>
  </div>;
}
