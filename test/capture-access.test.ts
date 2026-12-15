// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { canListSources, requiredCaptureAccess } from '../src/shared/capture-access.ts';
import type { PermissionState } from '../src/shared/api.ts';

const ready: PermissionState = { screen: 'granted', microphone: 'granted', accessibility: 'granted', relaunchNeeded: false };
const both = { microphone: true, clicks: true };

test('macOS source enumeration waits for affirmative screen access', () => {
  assert.equal(canListSources('darwin', ready), true);
  for (const screen of ['not-determined', 'denied', 'restricted', 'unknown'] as const) {
    assert.equal(canListSources('darwin', { ...ready, screen }), false);
  }
});

test('mic and click permissions apply only to the capture options selected at Start', () => {
  const denied: PermissionState = { ...ready, microphone: 'not-determined', accessibility: 'denied' };
  assert.equal(requiredCaptureAccess('darwin', both, denied), 'microphone');
  assert.equal(requiredCaptureAccess('darwin', { ...both, microphone: false }, denied), 'accessibility');
  assert.equal(requiredCaptureAccess('darwin', { microphone: false, clicks: false }, denied), null);
  assert.equal(requiredCaptureAccess('darwin', both, ready), null);
  const silent = {microphone:false,clicks:false};
  assert.equal(requiredCaptureAccess('darwin', silent, denied, true), 'microphone');
  assert.equal(requiredCaptureAccess('darwin', silent, ready, true), null);
});

test('Windows can enumerate sources without the macOS grants and respects an explicitly blocked microphone', () => {
  const unknown: PermissionState = { ...ready, screen: 'unknown', microphone: 'unknown', accessibility: 'unknown' };
  assert.equal(canListSources('win32', unknown), true);
  assert.equal(requiredCaptureAccess('win32', both, unknown), null);
  assert.equal(requiredCaptureAccess('win32', both, { ...unknown, microphone: 'denied' }), 'microphone');
});
