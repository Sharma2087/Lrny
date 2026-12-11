// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_SCRIPT, SCRIPT_LIMIT, scriptSections, sectionDurationMs, validScript } from '../src/shared/teleprompter.ts';
import { parseHash, routeHash } from '../src/shared/routes.ts';

test('a blank line separates sections in pasted notes, while intentional line breaks remain', () => {
  assert.deepEqual(scriptSections(' \r\nHello\r\nteam.\r\n \t\r\n\r\nNext.  \n\n'), ['Hello\nteam.', 'Next.']);
  assert.deepEqual(scriptSections(' \n\t '), []);
});
test('the reader accepts bounded scripts and speeds, preserving literal text', () => {
  const script = { ...INITIAL_SCRIPT, text: '<demo> & notes' };
  assert.ok(validScript(script));
  for (const value of [null, INITIAL_SCRIPT, { ...script, mode: 'auto' }, { ...script, wpm: NaN }, { ...script, wpm: 0 },
    { ...script, wpm: 301 }, { ...script, meetingShortcut: 'yes' }, { ...script, text: 'a'.repeat(SCRIPT_LIMIT + 1) }]) {
    assert.equal(validScript(value), false);
  }
});
test('pace follows spoken word count and always gives a nonempty cue reading time', () => {
  assert.equal(sectionDurationMs('Read these four words.', 120), 2000);
  assert.equal(sectionDurationMs('Read these four words.', 240), 1000);
  assert.ok(sectionDurationMs('…', 140) > 0);
  assert.ok(sectionDurationMs('明日は会議です。', 60) > 1000);
});
test('the teleprompter is reachable directly', () => {
  assert.deepEqual(parseHash(routeHash({ view: 'teleprompter' })), { view: 'teleprompter' });
});
