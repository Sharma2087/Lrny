// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import type { Settings } from './schemas.ts';
import { hashValue } from './util/fs.ts';
import { engineDestination } from './llm/destination.ts';
import type { MeetingEngine } from '../shared/meeting.ts';

export function meetingEngine(settings: Settings): MeetingEngine {
  const cfg = settings.engines.reasoning;
  const dest = engineDestination(cfg);
  let endpoint: URL | null = null;
  try { endpoint = new URL(cfg.baseUrl || 'https://api.openai.com/v1'); } catch { /* Invalid configuration. */ }
  const allowed = cfg.provider === 'openai' && !!cfg.model?.trim() && !!endpoint && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
    (endpoint.protocol === 'https:' || (dest.local && endpoint.protocol === 'http:')) && (!settings.localOnly || dest.local);
  return {
    token: hashValue([cfg, settings.localOnly]),
    local: dest.local,
    allowed,
    label: allowed ? (cfg.model || 'Configured model') + ' · ' + endpoint!.host : 'Choose a local or company-approved OpenAI-compatible reasoning model in Settings → Engines.'
  };
}

