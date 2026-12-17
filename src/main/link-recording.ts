// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A link recording: the player's page is the source. Its picture and sound come straight from the page (not a screen
// capture, so no Screen Recording permission), and unless the person asks to hear it, the sound stays off the
// speakers: anything else can play meanwhile, and none of it gets into the recording. Silence is the player's own
// switch (see link-player.ts), not a side effect of capturing, so it holds before, during and after the recording
// and can be flipped while it runs.
import { assertConfirmedPage, linkHost, mediaFinished } from '../core/link.ts';
import type { StartLinkRecordingOptions } from '../shared/api.ts';
import type { LinkPlayer } from './link-player.ts';
import type { CapturePlan } from './recording.ts';

const STALLED_SEC = 30;
const PAUSED_SEC = 60;

export function linkCapturePlan(player: LinkPlayer, o: StartLinkRecordingOptions): CapturePlan {
  if (!o.meetingConsent) throw new Error('Confirm that everyone in the recording agreed to be recorded, then start again.');
  const page = player.page();
  const url = assertConfirmedPage(page, o.confirmedUrl);
  const hadVideo = Boolean(page.media);
  // Auto-stop waits until the video has played in this recording: a video left at its end must not stop it at once.
  let played = false;
  let lastPosition = -1;
  let stalled = 0;
  let paused = 0;

  return {
    kind: 'link',
    surface: 'page',
    stopWhenIdle: o.stopWhenIdle === true && page.media?.durationSec == null,
    title: o.title.trim() || page.title || linkHost(url) || 'Link recording',
    notes: o.notes,
    session: { source: 'link', link: { url, pageTitle: page.title }, display: null, audioLayout: 'mixed', participants: [], capture: null, meetingConsent: true, project: o.project },
    // The capture leaves the page's speakers alone (local echo on); the player's switch decides what is heard.
    streams: async () => {
      assertConfirmedPage(player.page(), url);
      const frame = player.frame();
      return { video: frame, audio: frame, enableLocalEcho: true };
    },
    recorder: { watchActivity: page.media?.durationSec == null, microphone: false, sourceAudio: true, layout: 'source', watchForDeadAudio: false, captureFix: 'Show the player, check that the page still shows the video, and record again.' },
    input: null,
    noVideoFix: 'No video was recorded from the page. Show the player, check that it shows the video, and record again.',
    hooks: {
      started: async () => {
        assertConfirmedPage(player.page(), url);
        player.keepOpen = true;
        player.setSilent(!o.hear);
        if (o.hidePlayer) player.hide();
        // Silent: the page may play at full volume, which only the recording hears.
        return hadVideo ? player.play({ fromStart: o.fromStart, loud: !o.hear }) : null;
      },
      tick: async () => {
        try { assertConfirmedPage(player.page(), url); }
        catch { return { stop: true, warning: 'The page changed. Recording stopped. Check the new page before starting again.' }; }
        const media = await player.refresh();
        if (!media) return { media };
        if (!media.paused && !media.ended) played = true;
        if (o.stopAtEnd && played && media.durationSec !== null && mediaFinished(media)) return { media, stop: true };
        const moved = Math.abs(media.positionSec - lastPosition) > 0.05;
        lastPosition = media.positionSec;
        paused = media.paused && !media.ended ? paused + 1 : 0;
        stalled = !media.paused && !moved ? stalled + 1 : 0;
        const warning =
          paused === PAUSED_SEC
            ? 'The video has been paused for a minute. Show the player and press play, or stop the recording.'
            : stalled === STALLED_SEC
              ? 'The video hasn’t moved for 30 seconds: it may be buffering or waiting for you. Show the player to check.'
              : null;
        return { media, warning };
      },
      finished: () => { player.keepOpen = false; player.setSilent(true); },
      stopping: async () => {
        player.keepOpen = false;
        await player.pause();
      },
    },
  };
}
