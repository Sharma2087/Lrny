// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// CPU inference for the pinned Whisperian Cohere Transcribe 2 exports. Both graphs
// use the same 16 kHz log-mel features and tokenizer, with different decoder caches.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOrt } from './ort.ts';
import { COHERE_NANO, modelDir } from './models.ts';
import { defaultThreads, withSilero, type SpeechEngine } from './sherpa.ts';

const FFT = 512, WINDOW = 400, HOP = 160, BINS = 128, FREQ = FFT / 2 + 1;
const cos = Array.from({ length: FFT / 2 }, (_, i) => Math.cos(2 * Math.PI * i / FFT));
const sin = cos.map((_, i) => -Math.sin(2 * Math.PI * i / FFT));
const reversal = Array.from({ length: FFT }, (_, i) => parseInt(i.toString(2).padStart(9, '0').split('').reverse().join(''), 2));

function spectrum(re: Float64Array, im: Float64Array) {
  for (let half = 1; half < FFT; half *= 2) {
    for (let j = 0; j < half; j++) {
      const omega = j * FFT / (2 * half);
      const c = cos[omega]!, s = sin[omega]!;
      for (let i = j; i < FFT; i += 2 * half) {
        const b = i + half;
        const x = c * re[b]! - s * im[b]!, y = s * re[b]! + c * im[b]!;
        re[b] = re[i]! - x;
        im[b] = im[i]! - y;
        re[i] = re[i]! + x;
        im[i] = im[i]! + y;
      }
    }
  }
  for (let i = 0; i < FREQ; i++) re[i] = re[i]! ** 2 + im[i]! ** 2;
}

export function cohereFeatures(samples: Float32Array, tables: Float32Array) {
  const frames = Math.floor(samples.length / HOP);
  if (tables.length !== WINDOW + BINS * FREQ || frames < 2 || frames > 3500) throw new Error('Invalid speech feature input.');
  const features = new Float32Array((frames + 1) * BINS);
  const mask = new Uint8Array(frames + 1).fill(1, 0, frames);
  const filters = Array.from({ length: BINS }, (_, b) => {
    const weights = tables.subarray(WINDOW + b * FREQ, WINDOW + (b + 1) * FREQ);
    return { weights, first: weights.findIndex(x => x !== 0), end: weights.findLastIndex(x => x !== 0) + 1 };
  });
  // Tiny, repeatable dither avoids zero-energy bands in digitally silent padding.
  let seed = samples.length;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 4294967297;
  const audio = new Float32Array(samples.length);
  let previous = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]! + 1e-5 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    audio[i] = x - 0.97 * previous;
    previous = x;
  }
  const re = new Float64Array(FFT), im = new Float64Array(FFT);
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WINDOW; i++) re[reversal[i + (FFT - WINDOW) / 2]!] = (audio[t * HOP - WINDOW / 2 + i] ?? 0) * tables[i]!;
    spectrum(re, im);
    for (let b = 0; b < BINS; b++) {
      const { first, end, weights } = filters[b]!;
      let energy = 0;
      for (let i = Math.max(0, first); i < end; i++) energy += re[i]! * weights[i]!;
      features[t * BINS + b] = Math.log(energy + 2 ** -24);
    }
  }
  for (let b = 0; b < BINS; b++) {
    let sum = 0, variance = 0;
    for (let t = 0; t < frames; t++) sum += features[t * BINS + b]!;
    const mean = sum / frames;
    for (let t = 0; t < frames; t++) variance += (features[t * BINS + b]! - mean) ** 2;
    const scale = Math.sqrt(variance / (frames - 1)) + 1e-5;
    for (let i = b; i < frames * BINS; i += BINS) features[i] = (features[i]! - mean) / scale;
  }
  return { features, mask };
}

export function decodeTokens(tokens: number[], vocab: readonly string[]) {
  const bytes: number[] = [];
  let text = '';
  const flush = () => { if (bytes.length) text += Buffer.from(bytes.splice(0)).toString('utf8'); };
  for (const token of tokens) {
    const piece = vocab[token] ?? '';
    if (/^<0x[0-9A-Fa-f]{2}>$/.test(piece)) bytes.push(parseInt(piece.slice(3, 5), 16));
    else { flush(); text += piece.replaceAll('▁', ' '); }
  }
  flush();
  return text.trim();
}

export function loadCohere(models: string, id: string, threads = defaultThreads()): SpeechEngine {
  const dir = modelDir(models, id);
  const nano = id === COHERE_NANO;
  const tables = new Float32Array(Uint8Array.from(readFileSync(join(dir, 'frontend.f32'))).buffer);
  const tokenizer = JSON.parse(readFileSync(join(dir, 'tokenizer.json'), 'utf8'));
  const vocab: string[] = [];
  for (const [word, token] of Object.entries<number>(tokenizer.model.vocab)) vocab[token] = word;
  for (const entry of tokenizer.added_tokens) if (entry.special) vocab[entry.id] = '';
  const ort = createOrt(threads);
  try {
    const [encoder, init, decoder] = (['encoder', 'cache_init', 'decoder'] as const).map(name => ort.session(join(dir, name, 'model.onnx'), nano));
    const speech = withSilero(models, id, async samples => {
      try {
        const { features, mask } = cohereFeatures(samples, tables);
        const encoded = encoder!.run({
          input_features: ort.input(features, [1, mask.length, BINS]),
          attention_mask: ort.input(mask, [1, mask.length]),
        });
        const attention = encoded.attention_mask!;
        const values = init!.run({ 'encoder_outputs.last_hidden_state': encoded.last_hidden_state!, 'encoder_outputs.attention_mask': attention });
        if (nano) {
          const active = ort.read(attention, 'int32_t');
          values.cross_bias = ort.input(Float32Array.from(active, x => x ? 0 : -1e4), [1, 1, 1, active.length]);
        } else values['encoder_outputs.attention_mask'] = attention;
        for (const key of decoder!.inputs) if (key.startsWith('past_key_values.') || key.includes('self_attention_cache')) {
          values[key] = ort.input(new Float32Array(0), [1, 4, 0, 128]);
        }
        // Verbatim, automatic language detection. Full consumes the prompt one token at a time.
        const prompt = [13764, 7, 4, 5, 221, 21];
        const tokens: number[] = [];
        let position = 0, next = 0;
        const replace = (key: string, p: bigint) => {
          if (values[key]) ort.drop(values[key]!);
          values[key] = p;
        };
        while (position < 512) {
          const input = nano && !position ? prompt : [prompt[position] ?? next];
          replace(nano ? 'input_ids' : 'decoder_input_ids', ort.input(BigInt64Array.from(input, BigInt), [1, input.length]));
          if (nano) replace('position_ids', ort.input(BigInt64Array.from(input, (_, i) => BigInt(position + i)), [1, input.length]));
          position += input.length;
          const output = decoder!.run(values);
          for (const [name, p] of Object.entries(output)) {
            if (name !== 'logits') replace(name.replace(/^present\./, 'past_key_values.'), p);
          }
          const scores = ort.read(output.logits!, 'float').subarray(-16384);
          ort.drop(output.logits!);
          if (position < prompt.length) continue;
          next = 0;
          for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[next]!) next = i;
          if (next === 3) break;
          tokens.push(next);
        }
        return { text: decodeTokens(tokens, vocab), tokens: [], timestamps: [], durations: [] };
      } finally { ort.reset(); }
    });
    return { ...speech, close: () => ort.close() };
  } catch (err) {
    ort.close();
    throw err;
  }
}
