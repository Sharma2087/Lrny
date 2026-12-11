#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stand-in for the `claude` CLI in tests. Logs each call (argv, stdin, env markers) as a JSON line to $FAKE_LOG and
// prints canned stream-json chosen by $FAKE_MODE: ok | text | bad-then-good | auth | hang.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? 'ok';

if (args[0] === '--version') {
  console.log(`${process.env.FAKE_VERSION ?? '2.1.300'} (Claude Code)`);
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  const loggedIn = process.env.FAKE_AUTH !== 'out';
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none', apiProvider: 'firstParty' }, null, 2));
  process.exit(loggedIn ? 0 : 1);
}

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const log = process.env.FAKE_LOG;
  const previous = log && existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
  if (log) {
    const markers = Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].includes(k));
    appendFileSync(log, JSON.stringify({ args, stdin, cwd: process.cwd(), markers }) + '\n');
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'system', subtype: 'init', model: 'claude-test-model', tools: ['StructuredOutput'] });
  const usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 85, output_tokens: 20 };
  const good = { frames: [{ frameId: 'f1', app: 'Teamspace', screen: null, target: null, changed: null, texts: ['Hello'], alerts: [], summary: 'A chat window.' }] };
  if (mode === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'auth') {
    out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, error: 'authentication_failed' });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', usage: { input_tokens: 0, output_tokens: 0 } });
    process.exit(1);
  }
  if (mode === 'text') {
    out({ type: 'assistant', message: { model: 'claude-test-model', role: 'assistant', content: [{ type: 'text', text: 'Here you go' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Sure:\n```json\n' + JSON.stringify(good) + '\n```', usage, modelUsage: { 'claude-test-model': {} } });
    process.exit(0);
  }
  const value = mode === 'bad-then-good' && previous === 0 ? { frames: [{ frameId: 7 }] } : good;
  out({ type: 'assistant', message: { model: 'claude-test-model', role: 'assistant', content: [{ type: 'tool_use', name: 'StructuredOutput', id: 't1', input: value }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: value, usage, modelUsage: { 'claude-test-model': {} } });
  process.exit(0);
});
