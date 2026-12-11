// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Narrow binding to the CPU runtime already shipped with sherpa-onnx. The OrtApi v22
// table is append-only (onnxruntime_c_api.h). Use only the pinned, verified Cohere graphs.
// ORT owns all tensor buffers. Copy into/out of them, including under Electron's V8 sandbox.
import { dirname, join } from 'node:path';
import { nativeRequire, unpackedPath } from '../util/native.ts';

type Ptr = bigint;
type Tensors = Record<string, Ptr>;
type Data = Float32Array | Uint8Array | BigInt64Array;
type Koffi = typeof import('koffi');

export function createOrt(threads: number) {
  const k: Koffi = nativeRequire('koffi');
  const platform = process.platform === 'win32' ? 'win' : process.platform;
  const dir = dirname(unpackedPath(nativeRequire.resolve('sherpa-onnx-' + platform + '-' + process.arch)));
  const lib = k.load(join(dir, platform === 'darwin' ? 'libonnxruntime.dylib' : platform === 'win' ? 'onnxruntime.dll' : 'libonnxruntime.so'));
  const base = lib.func('void *OrtGetApiBase(void)')();
  const api = k.call(k.decode(base, 'void *'), k.proto('void *', ['uint32_t']), 22);
  if (!api || k.sizeof('void *') !== 8) throw new Error('The bundled speech runtime needs ONNX Runtime 1.22 or later on a 64-bit system.');
  function fn(index: number, result: string, ...args: string[]) {
    const pointer = k.decode(api, index * 8, 'void *');
    const signature = k.proto(result, args.map(t => t.startsWith('out ') ? k.out(t.slice(4)) : t));
    return (...values: unknown[]) => k.call(pointer, signature, ...values);
  }
  const message = fn(2, 'const char *', 'void *');
  const release = (index: number) => fn(index, 'void', 'void *');
  const freeStatus = release(93), freeOptions = release(100), freeShape = release(99);
  const freeSession = release(95), freeValue = release(96), freeEnv = release(92);
  const status = (index: number, ...args: string[]) => {
    const call = fn(index, 'void *', ...args);
    return (...params: unknown[]) => {
      const error = call(...params);
      if (error) {
        const reason = message(error);
        freeStatus(error);
        throw new Error('Speech inference failed. ' + reason);
      }
    };
  };
  const output = (index: number, ...args: string[]) => {
    const call = status(index, ...args, 'out void **');
    return (...params: unknown[]): Ptr => {
      const out = [0n];
      call(...params, out);
      return out[0]!;
    };
  };
  const env = output(3, 'int', 'const char *')(3, 'Lrny');
  const allocator = output(78)();
  const tensor = output(48, 'void *', 'const int64_t *', 'size_t', 'int');
  const data = output(51, 'void *');
  const shapeOf = output(65, 'void *');
  const count = status(64, 'void *', 'out size_t *');
  const type = status(60, 'void *', 'out int *');
  const execute = status(9, 'void *', 'void *', 'const char **', 'void **', 'size_t', 'const char **', 'size_t', 'out void **');
  const sessions: Ptr[] = [];
  const live = new Set<Ptr>();
  const track = (p: Ptr) => { live.add(p); return p; };
  const drop = (p: Ptr) => { if (live.delete(p)) freeValue(p); };
  const reset = () => { for (const p of live) drop(p); };
  const names = (session: Ptr, input: boolean): string[] => {
    const n = [0];
    status(input ? 30 : 31, 'void *', 'out size_t *')(session, n);
    const get = output(input ? 36 : 37, 'void *', 'size_t', 'void *');
    const free = status(76, 'void *', 'void *');
    return Array.from({ length: Number(n[0]) }, (_, i) => {
      const p = get(session, i, allocator);
      try { return k.decode(p, 'char', -1) as string; }
      finally { free(allocator, p); }
    });
  };
  const key = (s: string) => s.replace(/^(input|output)\./, '');
  status(6, 'void *')(env); // disable telemetry
  return {
    drop, reset,
    close() {
      reset();
      for (const s of sessions.splice(0)) freeSession(s);
      freeEnv(env);
      // Retain the library handle through the last native call.
      void lib;
    },
    input(values: Data, dims: number[]) {
      if (dims.reduce((a, b) => a * b, 1) !== values.length) throw new Error('Invalid speech tensor shape.');
      const t = track(tensor(allocator, dims.map(BigInt), dims.length, values instanceof Float32Array ? 1 : values instanceof BigInt64Array ? 7 : 9));
      if (values.length) k.encode(data(t), 'uint8_t', new Uint8Array(values.buffer, values.byteOffset, values.byteLength), values.byteLength);
      return t;
    },
    read(t: Ptr, kind: 'float' | 'int32_t') {
      const shape = shapeOf(t);
      try {
        const size = [0], element = [0];
        count(shape, size);
        type(shape, element);
        const n = Number(size[0]);
        if (element[0] !== (kind === 'float' ? 1 : 6) || n <= 0 || n > 16_384 * 512) throw new Error('Unexpected speech model output.');
        return k.decode(data(t), kind, n) as Float32Array | Int32Array;
      } finally { freeShape(shape); }
    },
    session(path: string, nano: boolean) {
      const opts = output(10)();
      let session: Ptr;
      try {
        status(24, 'void *', 'int')(opts, threads);
        status(25, 'void *', 'int')(opts, 1);
        status(23, 'void *', 'int')(opts, nano ? 99 : 1);
        status(19, 'void *')(opts);
        session = output(7, 'void *', platform === 'win' ? 'const char16_t *' : 'const char *', 'void *')(env, path, opts);
        sessions.push(session);
      } finally { freeOptions(opts); }
      const inputs = names(session, true), outputs = names(session, false);
      return {
        inputs: inputs.map(key), outputs: outputs.map(key),
        run(values: Tensors): Tensors {
          const args = inputs.map(name => {
            const p = values[key(name)];
            if (!p || !live.has(p)) throw new Error('Missing speech input ' + name);
            return p;
          });
          const result = outputs.map(() => 0n);
          execute(session, null, inputs, args, inputs.length, outputs, outputs.length, result);
          return Object.fromEntries(outputs.map((name, i) => [key(name), track(result[i]!) ]));
        },
      };
    },
  };
}
