// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Only explicit loopback servers. No DNS, proxy environment, credentials, redirects,
// retries, filenames or session metadata. Local-only mode disallows third-party servers.
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CUSTOM_SPEECH, speechEndpoint, type SpeechServer } from '../../shared/speech.ts';
import { assertLocalOnly, engine, loadSettings } from '../settings.ts';
import { withAudit } from '../llm/audit.ts';
import type { GenerateRequest, LLMProvider } from '../llm/types.ts';
import { throwIfAborted } from '../util/abort.ts';
import { withSilero } from './sherpa.ts';

export function wavData(samples: Float32Array) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF');
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24);
  out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(out.length - 44, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), 44 + i * 2);
  return out;
}

function post(server: SpeechServer, audio: Float32Array, signal?: AbortSignal): Promise<string> {
  const url = new URL(server.url);
  const boundary = 'lrny-' + randomUUID();
  const body = Buffer.concat([
    Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="model"\r\n\r\n' + server.model +
      '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n'),
    wavData(audio), Buffer.from('\r\n--' + boundary + '--\r\n'),
  ]);
  return new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(120000);
    const req = request(url, {
      method: 'POST', agent: false, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': body.length },
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('Local transcription returned HTTP ' + res.statusCode + '. Check the server URL and model ID. Redirects are blocked.'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 256 * 1024) { reject(new Error('The transcription response is too large.')); res.destroy(); }
        else chunks.push(chunk);
      });
      res.on('error', () => reject(new Error('The local transcription response was interrupted.')));
      res.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString());
          if (typeof data.text !== 'string' || data.text.length > 32768) throw new Error();
          resolve(data.text.trim());
        } catch { reject(new Error('The local speech server must return a JSON object with a text field.')); }
      });
    });
    req.on('error', () => reject(new Error('Could not reach the local speech server. Check the port and start your model.')));
    req.end(body);
  });
}

export function checkedSpeechServer(server: SpeechServer | null, localOnly: boolean) {
  if (!server) throw new Error('Configure a speech server in Settings → Recording.');
  const endpoint = speechEndpoint(server);
  assertLocalOnly({ localOnly }, [engine('openai', endpoint.model, { baseUrl: endpoint.url })]);
  if (localOnly) throw new Error('Custom speech servers are disabled in local-only mode. Choose a downloaded speech model.');
  return endpoint;
}

export async function transcribeViaApi(server: SpeechServer, samples: Float32Array, log: string, signal?: AbortSignal, env = process.env) {
  throwIfAborted(signal);
  // Check the saved opt-in again before every chunk. A recording's run.json cannot authorize a server.
  const settings = await loadSettings(env);
  const current = checkedSpeechServer(settings.speechServer, settings.localOnly);
  if (settings.speechModel !== CUSTOM_SPEECH || current.url !== server.url || current.model !== server.model) {
    throw new Error('Speech settings changed. Start processing again to use the new settings.');
  }
  const provider: LLMProvider = {
    id: 'openai', model: current.model, capabilities: { local: true, vision: false, maxImages: 0, concurrency: 1 },
    async status() { throw new Error('No automatic server probes.'); },
    async generate<T>(req: GenerateRequest<T>) {
      throwIfAborted(req.signal);
      const text = await post(current, samples, req.signal);
      return { model: current.model, value: req.schema.parse(text), cached: false, usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
  const audited = withAudit(provider, log, { engine: 'Custom speech server', where: new URL(current.url).host + ' (audio)', local: true });
  const result = await audited.generate({ system: '', prompt: '', images: [], schema: z.string(), schemaName: 'transcribe_audio', audioSeconds: samples.length / 16000, signal });
  return result.value;
}

export function localApiEngine(models: string, server: SpeechServer, log: string, signal?: AbortSignal) {
  return withSilero(models, CUSTOM_SPEECH, async samples => ({
    text: await transcribeViaApi(server, samples, log, signal), tokens: [], timestamps: [], durations: [],
  }));
}
