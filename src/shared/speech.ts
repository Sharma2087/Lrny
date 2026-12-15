// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

export const CUSTOM_SPEECH = 'custom-local-api';
export type SpeechServer = { url: string; model: string };

// Accept exactly a local transcription endpoint. Normalise localhost to a literal IP.
// No path suffixes, embedded credentials, search params, DNS, alternative IP encodings or other hosts.
export function speechEndpoint(server: SpeechServer): SpeechServer {
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})(?:\/v1(?:\/audio\/transcriptions)?)?\/?$/.exec(server.url.trim());
  if (!match || Number(match[2]) > 65535) throw new Error('Use an HTTP server on this computer, such as http://127.0.0.1:8080/v1. Include the port and omit credentials.');
  const model = server.model.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(model) || model.includes('..') || model.includes('//')) throw new Error('Enter a model ID served by your local transcription server.');
  return { url: 'http://' + (match[1] === 'localhost' ? '127.0.0.1' : match[1]) + ':' + match[2] + '/v1/audio/transcriptions', model };
}

/** A custom server still needs the local speech detector. Never silently drop a spoken explanation. */
export function speechReadiness<T extends { id: string; kind: string; installed: boolean }>(
  settings: { speechModel: string; localOnly: boolean; speechServer: SpeechServer | null }, models: T[],
) {
  const custom = settings.speechModel === CUSTOM_SPEECH;
  const selected = models.find(m => custom ? m.kind === 'vad' : m.kind === 'asr' && m.id === settings.speechModel);
  if (custom) {
    if (settings.localOnly || !settings.speechServer) return { ready: false, selected: undefined };
    try { speechEndpoint(settings.speechServer); } catch { return { ready: false, selected: undefined }; }
  }
  return { ready: selected?.installed === true, selected };
}
