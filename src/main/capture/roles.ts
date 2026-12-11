// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Turns the element chains read by the AX / UIA workers (hit element first, then up to 4 ancestors) into one Control.
// Pure, so the privacy rules (no field text unless enabled, never from password fields) are unit-tested.
import type { Control } from '../../core/schemas.ts';

export const MAX_TEXT = 200;

/** One element as read by the macOS AX worker. */
export interface AxElementInfo {
  role: string | null;
  subrole: string | null;
  roleDescription: string | null;
  title: string | null;
  description: string | null;
  /** Text fields only: AXPlaceholderValue and the label element (AXTitleUIElement). */
  placeholder: string | null;
  label: string | null;
  /** Static text: its visible text. Text inputs: field text, only when enabled. Never for secure fields. */
  value: string | null;
  secure: boolean;
}

/** One element as read by the Windows UIA worker. */
export interface UiaElementInfo {
  controlType: number;
  localizedType: string | null;
  name: string | null;
  /** ValueValue: only read when field text is enabled and the element is not a password field. */
  value: string | null;
  password: boolean;
}

// ---------------------------------------------------------------------------
// macOS
// ---------------------------------------------------------------------------

const AX_ROLES: Record<string, string> = {
  AXButton: 'button',
  AXMenuButton: 'menu button',
  AXPopUpButton: 'pop-up button',
  AXCheckBox: 'checkbox',
  AXRadioButton: 'radio button',
  AXLink: 'link',
  AXMenuItem: 'menu item',
  AXMenuBarItem: 'menu bar item',
  AXTextField: 'text field',
  AXSecureTextField: 'password field',
  AXTextArea: 'text area',
  AXComboBox: 'combo box',
  AXSlider: 'slider',
  AXIncrementor: 'stepper',
  AXDisclosureTriangle: 'disclosure triangle',
  AXDockItem: 'dock item',
  AXCell: 'cell',
  AXRow: 'row',
  AXColorWell: 'color well',
  AXTab: 'tab',
  AXStaticText: 'text',
  AXImage: 'image',
  AXHeading: 'heading',
  AXGroup: 'group',
  AXWindow: 'window',
  AXSheet: 'sheet',
  AXWebArea: 'web area',
  AXToolbar: 'toolbar',
  AXList: 'list',
  AXTable: 'table',
  AXOutline: 'outline',
  AXScrollArea: 'scroll area',
  AXTabGroup: 'tab group',
  AXMenu: 'menu',
  AXMenuBar: 'menu bar',
  AXSplitter: 'splitter',
  AXApplication: 'application',
};

const AX_SUBROLES: Record<string, string> = {
  AXCloseButton: 'close button',
  AXMinimizeButton: 'minimize button',
  AXZoomButton: 'zoom button',
  AXFullScreenButton: 'full screen button',
  AXSwitch: 'switch',
  AXToggle: 'toggle button',
  AXTabButton: 'tab',
  AXSearchField: 'search field',
  AXSecureTextField: 'password field',
};

/** Roles a person clicks on purpose; the walk up the tree stops at the first of these. */
export const AX_CONTROL_ROLES: ReadonlySet<string> = new Set([
  'AXButton', 'AXMenuButton', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXLink', 'AXMenuItem', 'AXMenuBarItem',
  'AXTextField', 'AXSecureTextField', 'AXTextArea', 'AXComboBox', 'AXSlider', 'AXIncrementor', 'AXDisclosureTriangle',
  'AXDockItem', 'AXCell', 'AXRow', 'AXColorWell', 'AXTab',
]);
/** Containers above which a control is never found. */
export const AX_STOP_ROLES: ReadonlySet<string> = new Set(['AXWindow', 'AXSheet', 'AXApplication', 'AXWebArea', 'AXMenuBar', 'AXSystemWide']);
export const AX_TEXT_INPUT_ROLES: ReadonlySet<string> = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSecureTextField']);

export function axIsSecure(role: string | null, subrole: string | null): boolean {
  return role === 'AXSecureTextField' || subrole === 'AXSecureTextField';
}

export function axRoleName(e: Pick<AxElementInfo, 'role' | 'subrole' | 'roleDescription' | 'secure'>): string | null {
  if (e.secure) return 'password field';
  const sub = e.subrole ? AX_SUBROLES[e.subrole] : undefined;
  if (sub && (e.role === 'AXButton' || e.role === 'AXCheckBox' || e.role === 'AXRadioButton' || e.role === 'AXTextField')) return sub;
  if (e.role && AX_ROLES[e.role]) return AX_ROLES[e.role] ?? null;
  if (e.roleDescription) return clean(e.roleDescription, 60);
  if (e.role) return e.role.replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() || null;
  return null;
}

export function controlFromAxChain(chain: readonly AxElementInfo[], fieldText: boolean): Control | null {
  if (!chain.length) return null;
  let i = chain.findIndex((e) => e.role !== null && AX_CONTROL_ROLES.has(e.role));
  const usable = (e: AxElementInfo) => !(e.role && AX_STOP_ROLES.has(e.role));
  if (i < 0) {
    const named = chain.findIndex((e) => usable(e) && axOwnName(e) !== null);
    i = named >= 0 ? named : 0;
  }
  const chosen = chain[i] as AxElementInfo;
  // Text below the chosen control (e.g. the static text inside a link) names it when it has no name of its own.
  let name = axOwnName(chosen);
  for (let j = i - 1; name === null && j >= 0; j--) {
    const below = chain[j] as AxElementInfo;
    name = below.role === 'AXStaticText' && !below.secure ? clean(below.value) : axOwnName(below);
  }
  if (name === null && chosen.role === 'AXStaticText' && !chosen.secure) name = clean(chosen.value);
  const secure = chain.slice(0, i + 1).some((e) => e.secure);
  const textInput = chosen.role !== null && AX_TEXT_INPUT_ROLES.has(chosen.role);
  const value = fieldText && textInput && !secure ? clip(chosen.value) : null;
  const role = axRoleName({ ...chosen, secure: chosen.secure });
  if (role === null && name === null && value === null) return null;
  return { role, name, value };
}

function axOwnName(e: AxElementInfo): string | null {
  return clean(e.title) ?? clean(e.description) ?? clean(e.label) ?? clean(e.placeholder);
}

// ---------------------------------------------------------------------------
// Windows (UI Automation control type ids, UIA_*ControlTypeId)
// ---------------------------------------------------------------------------

export const UIA = {
  Button: 50000, Calendar: 50001, CheckBox: 50002, ComboBox: 50003, Edit: 50004, Hyperlink: 50005, Image: 50006,
  ListItem: 50007, List: 50008, Menu: 50009, MenuBar: 50010, MenuItem: 50011, ProgressBar: 50012, RadioButton: 50013,
  ScrollBar: 50014, Slider: 50015, Spinner: 50016, StatusBar: 50017, Tab: 50018, TabItem: 50019, Text: 50020,
  ToolBar: 50021, ToolTip: 50022, Tree: 50023, TreeItem: 50024, Custom: 50025, Group: 50026, Thumb: 50027,
  DataGrid: 50028, DataItem: 50029, Document: 50030, SplitButton: 50031, Window: 50032, Pane: 50033, Header: 50034,
  HeaderItem: 50035, Table: 50036, TitleBar: 50037, Separator: 50038, SemanticZoom: 50039, AppBar: 50040,
} as const;

const UIA_NAMES: Record<number, string> = {
  [UIA.Button]: 'button', [UIA.Calendar]: 'calendar', [UIA.CheckBox]: 'checkbox', [UIA.ComboBox]: 'combo box',
  [UIA.Edit]: 'text field', [UIA.Hyperlink]: 'link', [UIA.Image]: 'image', [UIA.ListItem]: 'list item', [UIA.List]: 'list',
  [UIA.Menu]: 'menu', [UIA.MenuBar]: 'menu bar', [UIA.MenuItem]: 'menu item', [UIA.ProgressBar]: 'progress bar',
  [UIA.RadioButton]: 'radio button', [UIA.ScrollBar]: 'scroll bar', [UIA.Slider]: 'slider', [UIA.Spinner]: 'spinner',
  [UIA.StatusBar]: 'status bar', [UIA.Tab]: 'tab group', [UIA.TabItem]: 'tab', [UIA.Text]: 'text', [UIA.ToolBar]: 'toolbar',
  [UIA.ToolTip]: 'tooltip', [UIA.Tree]: 'tree', [UIA.TreeItem]: 'tree item', [UIA.Group]: 'group', [UIA.Thumb]: 'thumb',
  [UIA.DataGrid]: 'data grid', [UIA.DataItem]: 'data item', [UIA.Document]: 'document', [UIA.SplitButton]: 'split button',
  [UIA.Window]: 'window', [UIA.Pane]: 'pane', [UIA.Header]: 'header', [UIA.HeaderItem]: 'header item', [UIA.Table]: 'table',
  [UIA.TitleBar]: 'title bar', [UIA.Separator]: 'separator', [UIA.AppBar]: 'app bar',
};

export const UIA_CONTROL_TYPES: ReadonlySet<number> = new Set([
  UIA.Button, UIA.CheckBox, UIA.ComboBox, UIA.Edit, UIA.Hyperlink, UIA.ListItem, UIA.MenuItem, UIA.RadioButton,
  UIA.Slider, UIA.Spinner, UIA.TabItem, UIA.TreeItem, UIA.DataItem, UIA.SplitButton, UIA.HeaderItem,
]);
export const UIA_STOP_TYPES: ReadonlySet<number> = new Set([UIA.Window]);
export const UIA_TEXT_INPUT_TYPES: ReadonlySet<number> = new Set([UIA.Edit, UIA.ComboBox]);

export function uiaRoleName(e: Pick<UiaElementInfo, 'controlType' | 'localizedType' | 'password'>): string | null {
  if (e.password) return 'password field';
  return UIA_NAMES[e.controlType] ?? clean(e.localizedType, 60);
}

export function controlFromUiaChain(chain: readonly UiaElementInfo[], fieldText: boolean): Control | null {
  if (!chain.length) return null;
  let i = chain.findIndex((e) => UIA_CONTROL_TYPES.has(e.controlType));
  if (i < 0) {
    const named = chain.findIndex((e) => !UIA_STOP_TYPES.has(e.controlType) && clean(e.name) !== null);
    i = named >= 0 ? named : 0;
  }
  const chosen = chain[i] as UiaElementInfo;
  let name = clean(chosen.name);
  for (let j = i - 1; name === null && j >= 0; j--) name = clean((chain[j] as UiaElementInfo).name);
  const password = chain.slice(0, i + 1).some((e) => e.password);
  const value = fieldText && UIA_TEXT_INPUT_TYPES.has(chosen.controlType) && !password ? clip(chosen.value) : null;
  const role = uiaRoleName({ ...chosen, password: chosen.password });
  if (role === null && name === null && value === null) return null;
  return { role, name, value };
}

// ---------------------------------------------------------------------------

/** Whitespace collapsed, at most `max` characters, null when empty. */
export function clean(text: string | null | undefined, max = MAX_TEXT): string | null {
  if (text == null) return null;
  const s = clip(text.replace(/\s+/g, ' ').trim(), max);
  return s ? s : null;
}

/** First `max` characters without splitting a surrogate pair. */
export function clip(text: string | null | undefined, max = MAX_TEXT): string | null {
  if (text == null) return null;
  if (text.length <= max) return text;
  let s = text.slice(0, max);
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return s;
}
