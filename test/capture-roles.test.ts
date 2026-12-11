// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Element chains from the AX / UIA workers → one Control, with the field-text privacy rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip, controlFromAxChain, controlFromUiaChain, UIA, type AxElementInfo, type UiaElementInfo } from '../src/main/capture/roles.ts';

const ax = (o: Partial<AxElementInfo>): AxElementInfo => ({
  role: null, subrole: null, roleDescription: null, title: null, description: null, placeholder: null, label: null, value: null, secure: false, ...o,
});
const uia = (o: Partial<UiaElementInfo>): UiaElementInfo => ({ controlType: UIA.Pane, localizedType: null, name: null, value: null, password: false, ...o });

test('AX: walks up from static text to the link and names it by the text', () => {
  const chain = [ax({ role: 'AXStaticText', value: 'Tests' }), ax({ role: 'AXLink' }), ax({ role: 'AXGroup', title: 'Tabs' })];
  assert.deepEqual(controlFromAxChain(chain, false), { role: 'link', name: 'Tests', value: null });
});

test('AX: a button is named by its title, then its description', () => {
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXButton', title: 'Save' })], false), { role: 'button', name: 'Save', value: null });
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXImage' }), ax({ role: 'AXButton', description: 'Re-run   build\n' })], false), {
    role: 'button', name: 'Re-run build', value: null,
  });
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXButton', subrole: 'AXCloseButton' })], false), { role: 'close button', name: null, value: null });
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXRadioButton', subrole: 'AXTabButton', title: 'Logs' })], false), { role: 'tab', name: 'Logs', value: null });
});

test('AX: field text only when enabled, clipped to 200 characters', () => {
  const field = ax({ role: 'AXTextField', label: 'Memory limit', value: '4096' });
  assert.deepEqual(controlFromAxChain([field], false), { role: 'text field', name: 'Memory limit', value: null });
  assert.deepEqual(controlFromAxChain([field], true), { role: 'text field', name: 'Memory limit', value: '4096' });
  const long = ax({ role: 'AXTextArea', placeholder: 'Reply…', value: 'x'.repeat(500) });
  assert.equal(controlFromAxChain([long], true)?.value?.length, 200);
  assert.equal(controlFromAxChain([long], true)?.name, 'Reply…');
});

test('AX: never field text from password fields', () => {
  const secure = ax({ role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', value: 'hunter2', secure: true });
  assert.deepEqual(controlFromAxChain([secure], true), { role: 'password field', name: 'Password', value: null });
  // a password field below the chosen element also blocks it
  const chain = [ax({ role: 'AXStaticText', secure: true, value: 'hunter2' }), ax({ role: 'AXTextField', value: 'hunter2' })];
  const c = controlFromAxChain(chain, true);
  assert.equal(c?.value, null);
  assert.ok(!JSON.stringify(c).includes('hunter2'));
});

test('AX: without a control, the nearest named element; empty chains give null', () => {
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXImage' }), ax({ role: 'AXGroup', description: 'Avatar of Maya' }), ax({ role: 'AXWindow', title: 'Teamspace' })], false), {
    role: 'group', name: 'Avatar of Maya', value: null,
  });
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXWebArea', title: 'Page' })], false), { role: 'web area', name: 'Page', value: null });
  assert.equal(controlFromAxChain([], true), null);
  assert.equal(controlFromAxChain([ax({})], true), null);
  assert.deepEqual(controlFromAxChain([ax({ role: 'AXFancyWidget', roleDescription: 'fancy widget' })], false), { role: 'fancy widget', name: null, value: null });
});

test('UIA: control types, names from children, and no value from password fields', () => {
  assert.deepEqual(controlFromUiaChain([uia({ controlType: UIA.Text, name: 'Save' }), uia({ controlType: UIA.Button })], false), { role: 'button', name: 'Save', value: null });
  assert.deepEqual(controlFromUiaChain([uia({ controlType: UIA.Hyperlink, name: 'Tests' })], false), { role: 'link', name: 'Tests', value: null });
  assert.deepEqual(controlFromUiaChain([uia({ controlType: UIA.Edit, name: 'Memory limit', value: '4096' })], false), { role: 'text field', name: 'Memory limit', value: null });
  assert.deepEqual(controlFromUiaChain([uia({ controlType: UIA.Edit, name: 'Memory limit', value: '4096' })], true), { role: 'text field', name: 'Memory limit', value: '4096' });
  assert.deepEqual(controlFromUiaChain([uia({ controlType: UIA.Edit, name: 'Password', value: 'hunter2', password: true })], true), { role: 'password field', name: 'Password', value: null });
  assert.deepEqual(controlFromUiaChain([uia({ controlType: 50999, localizedType: 'gizmo', name: 'G' })], false), { role: 'gizmo', name: 'G', value: null });
  assert.equal(controlFromUiaChain([], false), null);
});

test('clip never splits a surrogate pair', () => {
  const s = 'a'.repeat(199) + '😀';
  assert.equal(clip(s), 'a'.repeat(199));
  assert.equal(clip('short'), 'short');
});
