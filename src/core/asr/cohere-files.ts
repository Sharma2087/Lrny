// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Pinned Whisperian ONNX conversions of Cohere Labs Transcribe 2 (Apache-2.0).
// Only these data files are installed. Paths and both hashes are fixed here, never read from a remote manifest.
import type { ModelFile } from './models.ts';

export const nanoFiles: ModelFile[] = [
  {name: 'encoder/model.onnx',size: 524810,sha256: 'b691c5c0c0c446a8fd6b44de428eff7041c0f49ca06c86ccb7fd0f9b5effaa33'},
  {name: 'encoder/model.onnx.data.bsgz',size: 205877976,sha256: 'c1bbe19608d61f0296c2c3e54b7423e68ead2a347bef7350dd688d5f434d4ea9',restore: {name: 'encoder/model.onnx.data',size: 339908608,sha256: '1d7d711fcf022efc109bc9bc76b683fb4dba174cc4af4b61cfe3155ff1b0b8f1'}},
  {name: 'cache_init/model.onnx',size: 11955,sha256: 'a890b3b7f34edc7a721852155380418f3cc95c8f88204c07a4005aa8756b7888'},
  {name: 'cache_init/model.onnx.data.bsgz',size: 4206269,sha256: '95a43b7152f665fe9616e9fa5886bed9f3ed9b69bb99b214d4b811c4d2213cc6',restore: {name: 'cache_init/model.onnx.data',size: 4874240,sha256: 'dd3593f02f13bdce47c0c2be0ec510dc55cc22c811b76e6c7292ec7f773187ab'}},
  {name: 'decoder/model.onnx',size: 235381,sha256: '29a52b7c228dce41c68e9ca404449d29de05280aa237fe48c3ce655a6de3a8fa'},
  {name: 'decoder/model.onnx.data.bsgz',size: 70880047,sha256: 'eedfd7c657c4ac80c3d81348776754c6d99d62d7480e07b7f0394064800c6225',restore: {name: 'decoder/model.onnx.data',size: 142659584,sha256: '71b41f9a8fc277cb8a7b84960341ade869e37b64f9707d37a914aab3163d3ae6'}},
  {name: 'frontend.f32',size: 133184,sha256: '9146ac7cbdcc9daa9d28e4ef7ee9959b44a6990a30e8af2698ead4ab49176f9f'},
  {name: 'tokenizer.json',size: 1816684,sha256: 'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5'},
  {name: 'LICENSE',size: 11358,gitSha1: 'd645695673349e3947e8e5ae42332d0ac3164cd7'},
  {name: 'NOTICE.md',size: 1047,gitSha1: '305c1c95bc589c268f093f3b5d5dd9a8cda72b79'},
].map(f => ({ sha256: null, gitSha1: null, ...f, url: 'https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx/resolve/0f160e8363f4febc59b4d8524a12239995f25b5f/' + f.name }));

export const fullFiles: ModelFile[] = [
  {name: 'cache_init/model.onnx',size: 24550,sha256: '8785008f1b03c6d632af4ed87287da80c00d69681d1014402199fea658625abd'},
  {name: 'cache_init/model.onnx.data.bsgz',size: 18190937,sha256: '997e596a9d1cad9154647ceba27007818c151686523dd4a6a7077034252e98cd',restore: {name: 'cache_init/model.onnx.data',size: 20348928,sha256: 'f08190a766a5448017f3ee40e89ef5b19d229a97bd73180fba00d954d574572c'}},
  {name: 'decoder/model.onnx',size: 140068,sha256: '4eca4ff99b1a297979de0a49c16dab2ada6272beb6a92f7d2f07533358ea55d1'},
  {name: 'decoder/model.onnx.data.bsgz',size: 191270406,sha256: 'bae3e55df20c24d468f29d68cd841cabd6d9b8a0966b77455ecb7dda969a22d0',restore: {name: 'decoder/model.onnx.data',size: 536973312,sha256: 'd1a03d71a842e4bbc0ca5cf168f7b78107853c99c6478adc2b99bd775022425d'}},
  {name: 'encoder/model.onnx',size: 1065220,sha256: 'c10103215289de448e5bcc4d8c0d371826fb36eda7bddaba1756f7c4c9e2e48f'},
  {name: 'encoder/model.onnx.data.bsgz',size: 2082920773,sha256: '8d911d4e0f3553a25173154fa03e779a14738f64688489cc3c678195b215ad36',restore: {name: 'encoder/model.onnx.data',size: 2904467456,sha256: '2fa15e327440a8a666400bac555c781dfb2efebc726bcb829f4ce5015a67da00'}},
  {name: 'frontend.f32',size: 133184,sha256: '9146ac7cbdcc9daa9d28e4ef7ee9959b44a6990a30e8af2698ead4ab49176f9f'},
  {name: 'tokenizer.json',size: 1816684,sha256: 'e1d0e811976d86979b8d4320d26b52c626b45588b1d9bb39846613bdb054fee5'},
  {name: 'LICENSE',size: 11358,gitSha1: 'd645695673349e3947e8e5ae42332d0ac3164cd7'},
  {name: 'NOTICE.md',size: 779,gitSha1: '8dd9bc2d007ca3d613e2fcb990dc9990379571c3'},
].map(f => ({ sha256: null, gitSha1: null, ...f, url: 'https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx/resolve/071338ee1b32442cd2d9b2af49a00eed86765284/' + f.name }));
