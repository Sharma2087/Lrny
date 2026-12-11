// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Catalog of on-device speech models and their install state. A model folder counts as installed only once
// it holds a `.complete` marker, written after every file was downloaded and verified.
import { nanoFiles, fullFiles } from './cohere-files.ts';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_SPEECH_MODEL = 'parakeet-tdt-0.6b-v3-int8';
export const SPEAKERS_MODEL = 'speakers-pyannote-titanet-v1';
export const COHERE_NANO = 'cohere-transcribe-2.0-nano';
export const COHERE_FULL = 'cohere-transcribe-2.0';
export const VAD_MODEL = 'silero-vad';
export const COMPLETE_MARKER = '.complete';

export interface ModelFile {
  /** File name inside the model folder. */
  name: string;
  url: string;
  restore?: { name: string; size: number; sha256: string };
  size: number;
  /** SHA-256 of the content (the LFS oid in the Hugging Face tree API). */
  sha256: string | null;
  /** Git blob SHA-1 (the tree API oid of a small non-LFS file). */
  gitSha1: string | null;
}

export interface SpeechModelDef {
  id: string;
  name: string;
  description: string;
  kind: 'asr' | 'vad' | 'speakers';
  /** Where the files come from, for the docs and the Settings page. */
  source: string;
  files: ModelFile[];
  /** Other catalog models this one needs (installed alongside it). */
  requires: string[];
}

const hf = (repo: string, rev: string, name: string) => `https://huggingface.co/${repo}/resolve/${rev}/${name}`;

const PARAKEET_REPO = 'csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
const PARAKEET_REV = '2bda32ec70b097a55adaa07d9a7173915b43cc78';
const VAD_REPO = 'csukuangfj/vad';
const VAD_REV = 'fba88cd2e921609e7675c3aaf51e0b9b295da4bc';

export const SPEECH_MODELS: readonly SpeechModelDef[] = [
  {
    id: DEFAULT_SPEECH_MODEL,
    name: 'Parakeet TDT 0.6B v3 (int8)',
    description: 'NVIDIA’s model for 25 European languages. Includes punctuation and word timing.',
    kind: 'asr',
    source: `https://huggingface.co/${PARAKEET_REPO}`,
    requires: [VAD_MODEL],
    files: [
      { name: 'encoder.int8.onnx', url: hf(PARAKEET_REPO, PARAKEET_REV, 'encoder.int8.onnx'), size: 652_184_281, sha256: 'acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247', gitSha1: null },
      { name: 'decoder.int8.onnx', url: hf(PARAKEET_REPO, PARAKEET_REV, 'decoder.int8.onnx'), size: 11_845_275, sha256: '179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e', gitSha1: null },
      { name: 'joiner.int8.onnx', url: hf(PARAKEET_REPO, PARAKEET_REV, 'joiner.int8.onnx'), size: 6_355_277, sha256: '3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3', gitSha1: null },
      { name: 'tokens.txt', url: hf(PARAKEET_REPO, PARAKEET_REV, 'tokens.txt'), size: 93_939, sha256: null, gitSha1: 'fc43e1c723e262df60b70e1919614417162d1fe2' },
    ],
  },
  {
    id: COHERE_NANO, name: 'Cohere Transcribe 2 Nano', kind: 'asr',
    description: 'Compact 450M model for everyday calls. Auto-detects 14 languages. Quantized ONNX by Whisperian.',
    source: 'https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx',
    requires: [VAD_MODEL], files: nanoFiles,
  },
  {
    id: COHERE_FULL, name: 'Cohere Transcribe 2', kind: 'asr',
    description: 'Larger 2B model for detailed transcripts. Auto-detects 14 languages. Uses more memory and disk space. Quantized ONNX by Whisperian.',
    source: 'https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx',
    requires: [VAD_MODEL], files: fullFiles,
  },
  {
    id: SPEAKERS_MODEL, name: 'Separate speakers', kind: 'speakers',
    description: 'Group voices in meeting audio and mixed tracks as Speaker 1, Speaker 2, and so on. Labels are estimates within each recording. No voice profiles are saved.',
    source: 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0',
    requires: [],
    files: [
      { name: 'segmentation.onnx', url: hf('csukuangfj/sherpa-onnx-pyannote-segmentation-3-0', '9403a6902bb58e3d5ae8c7e77c3422de279db2e0', 'model.onnx'), size: 5992913, sha256: '220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079', gitSha1: null },
      { name: 'embedding.onnx', url: hf('csukuangfj/speaker-embedding-models', '7829dca2f727a909e19d85983779c16db91a8f98', 'nemo_en_titanet_small.onnx'), size: 40257283, sha256: 'ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e', gitSha1: null },
    ],
  },
  {
    id: VAD_MODEL,
    name: 'Silero VAD',
    description: 'Finds the stretches of speech so the recognizer only hears speech.',
    kind: 'vad',
    source: `https://huggingface.co/${VAD_REPO}`,
    requires: [],
    files: [
      { name: 'silero_vad.onnx', url: hf(VAD_REPO, VAD_REV, 'silero_vad.onnx'), size: 1_807_522, sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28', gitSha1: null },
    ],
  },
];

export function findModel(id: string, catalog: readonly SpeechModelDef[] = SPEECH_MODELS): SpeechModelDef {
  const m = catalog.find((x) => x.id === id);
  if (!m) {
    const known = catalog.filter((x) => x.kind === 'asr').map((x) => x.id).join(', ');
    throw new Error(`Unknown speech model "${id}". Choose one of: ${known} (Settings → Recording → Speech to text, or \`visuallearner models list\`).`);
  }
  return m;
}

/** The model and everything it requires, dependencies first. */
export function withDependencies(id: string, catalog: readonly SpeechModelDef[] = SPEECH_MODELS): SpeechModelDef[] {
  const out: SpeechModelDef[] = [];
  const visit = (mid: string, stack: string[]) => {
    if (out.some((m) => m.id === mid)) return;
    if (stack.includes(mid)) throw new Error(`Speech model "${mid}" requires itself.`);
    const m = findModel(mid, catalog);
    for (const r of m.requires) visit(r, [...stack, mid]);
    out.push(m);
  };
  visit(id, []);
  return out;
}

export function modelDir(modelsDir: string, id: string): string {
  return join(modelsDir, id);
}

export interface ModelStatus {
  id: string;
  name: string;
  kind: SpeechModelDef['kind'];
  dir: string;
  /** This model and all it requires carry a `.complete` marker. */
  installed: boolean;
  /** Bytes to download for this model and what it requires. */
  sizeBytes: number;
  /** Bytes already on disk (finished files plus resumable `.part` files). */
  receivedBytes: number;
  /** Models (this one or its requirements) that are not installed yet. */
  missing: string[];
}

function fileBytes(p: string): number {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

export function isInstalled(modelsDir: string, id: string, catalog: readonly SpeechModelDef[] = SPEECH_MODELS): boolean {
  const dir = modelDir(modelsDir, id);
  return existsSync(join(dir, COMPLETE_MARKER)) && findModel(id, catalog).files.every(file => {
    const saved = file.restore ?? file;
    return fileBytes(join(dir, saved.name)) === saved.size;
  });
}

export function modelStatus(modelsDir: string, id: string, catalog: readonly SpeechModelDef[] = SPEECH_MODELS): ModelStatus {
  const own = findModel(id, catalog);
  const all = withDependencies(id, catalog);
  let sizeBytes = 0;
  let receivedBytes = 0;
  const missing: string[] = [];
  for (const m of all) {
    const dir = modelDir(modelsDir, m.id);
    const done = isInstalled(modelsDir, m.id, catalog);
    if (!done) missing.push(m.id);
    for (const f of m.files) {
      sizeBytes += f.size;
      if (done || (f.restore && fileBytes(join(dir, f.restore.name)) === f.restore.size)) receivedBytes += f.size;
      else {
        const final = fileBytes(join(dir, f.name));
        receivedBytes += final === f.size ? final : Math.min(f.size, fileBytes(join(dir, f.name + '.part')));
      }
    }
  }
  return { id, name: own.name, kind: own.kind, dir: modelDir(modelsDir, id), installed: missing.length === 0, sizeBytes, receivedBytes, missing };
}

export interface SpeechModelListing {
  id: string;
  name: string;
  description: string;
  sizeBytes: number;
  installed: boolean;
  receivedBytes: number;
  isDefault: boolean;
  kind: SpeechModelDef['kind'];
  diskBytes: number;
}

/** The speech-recognition models a person can pick (their VAD dependency is included in size and status). */
export function listSpeechModels(modelsDir: string, catalog: readonly SpeechModelDef[] = SPEECH_MODELS, includeVad = false): SpeechModelListing[] {
  return catalog
    .filter((m) => includeVad || m.kind !== 'vad')
    .map((m) => {
      const s = modelStatus(modelsDir, m.id, catalog);
      const diskBytes = withDependencies(m.id, catalog).flatMap(x => x.files).reduce((n, f) => n + (f.restore?.size ?? f.size), 0);
      return { kind: m.kind, diskBytes, id: m.id, name: m.name, description: m.description, sizeBytes: s.sizeBytes, installed: s.installed, receivedBytes: s.receivedBytes, isDefault: m.id === DEFAULT_SPEECH_MODEL };
    });
}

/** Absolute paths of the files sherpa-onnx needs for an installed ASR model. */
export function modelFiles(modelsDir: string, id: string): { encoder: string; decoder: string; joiner: string; tokens: string; vad: string } {
  const dir = modelDir(modelsDir, id);
  const m = findModel(id);
  const pick = (re: RegExp) => {
    const f = m.files.find((x) => re.test(x.name));
    if (!f) throw new Error(`Speech model "${id}" has no file matching ${re}.`);
    return join(dir, f.name);
  };
  return {
    encoder: pick(/^encoder/),
    decoder: pick(/^decoder/),
    joiner: pick(/^joiner/),
    tokens: pick(/^tokens\.txt$/),
    vad: join(modelDir(modelsDir, VAD_MODEL), 'silero_vad.onnx'),
  };
}
