// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkCapturePlan } from '../src/main/link-recording.ts';
import type { LinkPlayer } from '../src/main/link-player.ts';
import { assertConfirmedPage, isAccountSite, isWebUrl, linkHost, mediaFinished, normalizeLink, pickMainMedia, type FrameMedia } from '../src/core/link.ts';
import { silentChannelWarnings } from '../src/core/media/silence.ts';

test('normalizeLink accepts web links and adds https to a bare address', () => {
  assert.equal(normalizeLink('  https://contoso.sharepoint.com/:v:/g/abc?e=1 '), 'https://contoso.sharepoint.com/:v:/g/abc?e=1');
  assert.equal(normalizeLink('zoom.us/rec/share/xyz'), 'https://zoom.us/rec/share/xyz');
  assert.equal(normalizeLink('http://localhost:8080/v'), 'http://localhost:8080/v');
});

test('normalizeLink refuses what the player must not open, with a next step', () => {
  assert.throws(() => normalizeLink(''), /Paste a link/);
  assert.throws(() => normalizeLink('file:///Users/me/a.mp4'), /Import a video/);
  assert.throws(() => normalizeLink('javascript:alert(1)'), /web links only/);
  assert.throws(() => normalizeLink('msteams://teams.microsoft.com/l/meetup'), /web links only/);
  assert.throws(() => normalizeLink('https://'), /isn’t a link|no site/);
});

test('isWebUrl and linkHost', () => {
  assert.ok(isWebUrl('https://a.b/c'));
  assert.ok(isWebUrl('about:blank'));
  assert.ok(!isWebUrl('zoommtg://zoom.us/join'));
  assert.ok(!isWebUrl('file:///etc/hosts'));
  assert.equal(linkHost('https://www.youtube.com/watch?v=1'), 'youtube.com');
  assert.equal(linkHost('not a url'), null);
});

const media = (o: Partial<FrameMedia>): FrameMedia => ({ area: 100, durationSec: 60, positionSec: 0, paused: false, ended: false, muted: false, ...o });

test('pickMainMedia takes the largest video across frames', () => {
  const frames = [{ name: 'top', media: null }, { name: 'ad', media: media({ area: 50 }) }, { name: 'player', media: media({ area: 900 }) }];
  assert.equal(pickMainMedia(frames)?.name, 'player');
  assert.equal(pickMainMedia([{ media: null }]), null);
});

test('mediaFinished covers players that pause just before the end', () => {
  assert.ok(mediaFinished(media({ ended: true })));
  assert.ok(mediaFinished(media({ paused: true, positionSec: 59.8 })));
  assert.ok(!mediaFinished(media({ paused: true, positionSec: 30 })));
  assert.ok(!mediaFinished(media({ paused: false, positionSec: 59.8 })));
  assert.ok(!mediaFinished(media({ durationSec: null, paused: true, positionSec: 3600 })), 'a live stream never finishes by position');
});

test('silentChannelWarnings names each expected channel that came out silent', () => {
  const levels = [
    { channel: 1, rmsDb: -24, peakDb: -3 },
    { channel: 2, rmsDb: null, peakDb: null },
  ];
  assert.deepEqual(silentChannelWarnings(levels, [{ channel: 1, role: 'microphone' }]), []);
  const w = silentChannelWarnings(levels, [
    { channel: 1, role: 'microphone' },
    { channel: 2, role: 'others' },
  ]);
  assert.equal(w.length, 1);
  assert.match(w[0] as string, /meeting/);
  assert.match(silentChannelWarnings([{ channel: 1, rmsDb: -91, peakDb: -80 }], [{ channel: 1, role: 'page' }])[0] as string, /page made no sound/);
  assert.equal(silentChannelWarnings([], [{ channel: 1, role: 'page' }]).length, 1, 'no audio track at all counts as silent');
});

test('the player refuses Claude and ChatGPT account pages on any subdomain, and leaves other sites alone', () => {
  for (const u of ['https://claude.ai/login', 'https://chatgpt.com/', 'https://auth.openai.com/authorize?x=1', 'https://CHAT.openai.com', 'https://team.chatgpt.com/x', 'https://platform.claude.com/', 'https://console.anthropic.com/', 'https://claude.ai./chat']) {
    assert.ok(isAccountSite(u), u);
  }
  for (const u of ['https://zoom.us/rec/share/x', 'https://notclaude.ai/', 'https://claude.ai.example.com/', 'https://openai.com/blog', 'https://www.anthropic.com/news', 'about:blank', 'not a url']) {
    assert.ok(!isAccountSite(u), u);
  }
  assert.throws(() => normalizeLink('claude.ai/chat/1'), /own browser/);
  assert.throws(() => normalizeLink('https://chatgpt.com/share/abc'), /own browser/);
  assert.equal(normalizeLink('https://openai.com/blog'), 'https://openai.com/blog');
});

test('link consent applies only to the exact open, loaded, working page', () => {
  const url = 'https://meet.example/recording?id=1';
  const page = { open: true, loading: false, problem: null, url };
  assert.equal(assertConfirmedPage(page, url), url);
  for (const change of [{ open: false }, { url: null }, { url: url + '2' }, { loading: true }, { problem: 'Sign in' }]) {
    assert.throws(() => assertConfirmedPage({ ...page, ...change }, url));
  }
  assert.throws(() => assertConfirmedPage(page, ''));
});

test('a navigation after Start but before stream acquisition never grants the new page', async () => {
  const page = { open: true, loading: false, problem: null, url: 'https://meet.example/first', title: 'First' };
  let grants = 0;
  const player = { page: () => page, frame: () => { grants++; return {}; } } as unknown as LinkPlayer;
  const options = { title: '', notes: '', meetingConsent: true, confirmedUrl: page.url, project: null, hear: false, hidePlayer: true, fromStart: true, stopAtEnd: true };
  assert.throws(() => linkCapturePlan(player, { ...options, meetingConsent: false }), /Confirm/);
  const plan = linkCapturePlan(player, options);
  page.url = 'https://meet.example/second';
  assert.throws(() => linkCapturePlan(player, options), /changed/);
  await assert.rejects(plan.streams(), /changed/);
  await assert.rejects(plan.hooks!.started!(), /changed/);
  assert.equal((await plan.hooks!.tick!()).stop, true, 'navigation also stops a recording already in progress');
  assert.equal(grants, 0);
  await linkCapturePlan(player, { ...options, confirmedUrl: page.url }).streams();
  assert.equal(grants, 1);
});

test('live pages can opt in to the local idle check, known playback keeps its own end signal', async () => {
  const page = { open: true, loading: false, problem: null, url: 'https://meet.example/live', title: 'Demo',
    media: { paused: false, ended: false, positionSec: 0, durationSec: null as number | null } };
  const player = { page: () => page, refresh: async () => page.media } as unknown as LinkPlayer;
  const opts = { title: '', notes: '', meetingConsent: true, confirmedUrl: page.url, project: null,
    hear: false, hidePlayer: true, fromStart: true, stopAtEnd: true };
  assert.equal(linkCapturePlan(player, opts).stopWhenIdle, false);
  const live = linkCapturePlan(player, { ...opts, stopWhenIdle: true });
  assert.ok(live.stopWhenIdle && live.recorder.watchActivity);
  page.media.durationSec = 60;
  const known = linkCapturePlan(player, { ...opts, stopWhenIdle:true });
  assert.ok(!known.stopWhenIdle && !known.recorder.watchActivity);
  assert.ok(!(await known.hooks!.tick!()).stop);
  page.media.ended = true;
  assert.ok((await known.hooks!.tick!()).stop);
});
