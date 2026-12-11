// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { MenuItemConstructorOptions } from 'electron';
import { inboxAction, inboxMessage, inboxTotal, type InboxItem } from '../core/inbox.ts';
import type { Route } from '../shared/routes.ts';

export function inboxMenu(items: readonly InboxItem[] | null, open: (route: Route) => void): MenuItemConstructorOptions {
  const library = () => open({ view: 'library' });
  if (!items?.length) return { label: items ? inboxMessage(items) : 'Check the inbox in Library', click: library };
  const submenu: MenuItemConstructorOptions[] = items.slice(0, 8).map((item) => ({
    label: inboxAction(item) + ' · ' + item.title.replaceAll('&', '&&') + ' (' + item.count + ')',
    click: () => open(item.route),
  }));
  if (items.length > 8) submenu.push({ type: 'separator' }, { label: 'Show all in Library', click: library });
  return { label: 'Waiting for you (' + inboxTotal(items) + ')', submenu };
}
