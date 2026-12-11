#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Stand-in for the `codex` CLI in tests. Logs each `exec` (argv, stdin, the schema file) as a JSON line to $FAKE_LOG,
// writes the -o file and prints --json events chosen by $FAKE_MODE: ok | fence | unauth | fail | hang.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? 'ok';

if (args[0] === '--version') {
  console.log(`codex-cli ${process.env.FAKE_VERSION ?? '0.200.0'}`);
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  if (process.env.FAKE_AUTH === 'out') {
    console.error('Not logged in');
    process.exit(1);
  }
  console.error(process.env.FAKE_AUTH === 'api' ? 'Logged in using an API key: synthetic-key-fragment' : 'Logged in using ChatGPT');
  process.exit(0);
}

const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i === -1 ? null : args[i + 1];
};

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const schemaFile = valueOf('--output-schema');
  const outFile = valueOf('-o');
  if (process.env.FAKE_LOG) {
    const markers = Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE');
    appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, stdin, cwd: process.cwd(), schema: schemaFile ? JSON.parse(readFileSync(schemaFile, 'utf8')) : null, markers }) + '\n');
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  out({ type: 'thread.started', thread_id: 't-1' });
  out({ type: 'turn.started' });
  if (mode === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'unauth') {
    out({ type: 'error', message: 'Reconnecting... 1/5 (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header)' });
    setInterval(() => {}, 1000); // a real signed-out CLI keeps retrying for ~25 s
    return;
  }
  if (mode === 'fail') {
    const msg = JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." } });
    out({ type: 'error', message: msg });
    out({ type: 'turn.failed', error: { message: msg } });
    process.exit(1);
  }
  const answer = JSON.stringify({ shows: 'a test pattern', colors: ['red', 'green'], text: null });
  const text = mode === 'fence' ? 'Here it is:\n```json\n' + answer + '\n```\n' : answer;
  if (outFile) writeFileSync(outFile, text);
  out({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } });
  out({ type: 'turn.completed', usage: { input_tokens: 1234, cached_input_tokens: 1000, output_tokens: 56, reasoning_output_tokens: 0 } });
  process.exit(0);
});
