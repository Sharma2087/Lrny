// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Model downloads against a local HTTP server: Range resume, checksum failures, retries, cancel, `.complete` markers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChecksumError, downloadFile, ensureModel, hashFile } from '../src/core/asr/download.ts';
import { listSpeechModels, modelStatus, type SpeechModelDef } from '../src/core/asr/models.ts';
import { isCancelled } from '../src/core/util/abort.ts';

const BODY = randomBytes(300_000);
const SHA = createHash('sha256').update(BODY).digest('hex');
const SMALL = Buffer.from('hello tokens\n');
const SMALL_GIT = createHash('sha1').update(`blob ${SMALL.length}\0`).update(SMALL).digest('hex');

interface Behaviour {
  /** Answer the next n requests with this status. */
  failNext?: { n: number; status: number };
  /** Close the socket after this many body bytes on the next request. */
  cutAfter?: number;
  /** Send the body in 10 KB pieces this far apart (ms). */
  slowMs?: number;
  /** Ignore Range headers (always 200 with the full body). */
  noRange?: boolean;
  /** Send headers, then nothing, on the next request. */
  stallNext?: boolean;
}

let server: Server;
let base = '';
let behaviour: Behaviour = {};
let requests: { url: string; range: string | undefined }[] = [];
const files: Record<string, Buffer> = { '/file.bin': BODY, '/tokens.txt': SMALL, '/other.bin': BODY.subarray(0, 50_000) };

function handle(req: IncomingMessage, res: ServerResponse): void {
  requests.push({ url: req.url ?? '', range: req.headers.range });
  if (req.url?.startsWith('/redirect/')) {
    res.writeHead(302, { location: req.url.slice('/redirect'.length) }).end();
    return;
  }
  const body = files[req.url ?? ''];
  if (!body) {
    res.writeHead(404).end('not found');
    return;
  }
  if (behaviour.failNext && behaviour.failNext.n > 0) {
    behaviour.failNext.n--;
    res.writeHead(behaviour.failNext.status).end('try later');
    return;
  }
  let start = 0;
  const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
  if (m && !behaviour.noRange) {
    start = Number(m[1]);
    if (start >= body.length) {
      res.writeHead(416, { 'content-range': `bytes */${body.length}` }).end();
      return;
    }
    res.writeHead(206, { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}`, 'content-length': body.length - start });
  } else res.writeHead(200, { 'content-length': body.length });
  const slice = body.subarray(start);
  if (behaviour.stallNext) {
    behaviour.stallNext = false;
    res.flushHeaders();
    return; // never sends a byte
  }
  if (behaviour.cutAfter !== undefined) {
    const cut = behaviour.cutAfter;
    behaviour.cutAfter = undefined;
    res.write(slice.subarray(0, cut), () => setTimeout(() => res.socket?.destroy(), 20));
    return;
  }
  if (behaviour.slowMs) {
    let off = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (off >= slice.length) return void res.end();
      res.write(slice.subarray(off, off + 10_000));
      off += 10_000;
      setTimeout(tick, behaviour.slowMs);
    };
    tick();
    return;
  }
  res.end(slice);
}

before(async () => {
  server = createServer(handle);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function fresh(): string {
  behaviour = {};
  requests = [];
  return mkdtempSync(join(tmpdir(), 'vl-asr-dl-'));
}

const fast = { retryDelayMs: 5, progressIntervalMs: 0 };

test('downloads, verifies SHA-256 and reports progress up to the full size', async () => {
  const dir = fresh();
  const dest = join(dir, 'm', 'file.bin');
  const seen: number[] = [];
  await downloadFile(`${base}/file.bin`, dest, { ...fast, sha256: SHA, size: BODY.length, onProgress: (p) => seen.push(p.received) });
  assert.deepEqual(readFileSync(dest), BODY);
  assert.equal(existsSync(`${dest}.part`), false);
  assert.equal(seen.at(-1), BODY.length);
  assert.equal(await hashFile(dest, 'sha256'), SHA);
  rmSync(dir, { recursive: true, force: true });
});

test('resumes a partial .part with an HTTP Range request (through a redirect)', async () => {
  const dir = fresh();
  const dest = join(dir, 'file.bin');
  writeFileSync(`${dest}.part`, BODY.subarray(0, 120_000));
  await downloadFile(`${base}/redirect/file.bin`, dest, { ...fast, sha256: SHA, size: BODY.length });
  assert.deepEqual(readFileSync(dest), BODY);
  assert.deepEqual(
    requests.map((r) => r.range),
    ['bytes=120000-', 'bytes=120000-'],
  );
  rmSync(dir, { recursive: true, force: true });
});

test('a server that ignores Range restarts the file from the beginning', async () => {
  const dir = fresh();
  behaviour.noRange = true;
  const dest = join(dir, 'file.bin');
  writeFileSync(`${dest}.part`, Buffer.alloc(50_000, 7)); // wrong bytes: must be overwritten, not appended to
  await downloadFile(`${base}/file.bin`, dest, { ...fast, sha256: SHA, size: BODY.length });
  assert.deepEqual(readFileSync(dest), BODY);
  rmSync(dir, { recursive: true, force: true });
});

test('a checksum mismatch fails with a fix, removes the .part and leaves no file', async () => {
  const dir = fresh();
  const dest = join(dir, 'file.bin');
  await assert.rejects(downloadFile(`${base}/file.bin`, dest, { ...fast, sha256: '0'.repeat(64), size: BODY.length }), (err: Error) => {
    assert.ok(err instanceof ChecksumError);
    assert.match(err.message, /SHA-256/);
    assert.match(err.message, /Download it again/);
    return true;
  });
  assert.equal(existsSync(dest), false);
  assert.equal(existsSync(`${dest}.part`), false);
  rmSync(dir, { recursive: true, force: true });
});

test('a git blob SHA-1 (small non-LFS files) is verified', async () => {
  const dir = fresh();
  await downloadFile(`${base}/tokens.txt`, join(dir, 'tokens.txt'), { ...fast, gitSha1: SMALL_GIT, size: SMALL.length });
  assert.deepEqual(readFileSync(join(dir, 'tokens.txt')), SMALL);
  await assert.rejects(downloadFile(`${base}/tokens.txt`, join(dir, 'bad.txt'), { ...fast, gitSha1: 'f'.repeat(40) }), ChecksumError);
  rmSync(dir, { recursive: true, force: true });
});

test('transient HTTP errors are retried', async () => {
  const dir = fresh();
  behaviour.failNext = { n: 2, status: 503 };
  await downloadFile(`${base}/file.bin`, join(dir, 'file.bin'), { ...fast, sha256: SHA, size: BODY.length });
  assert.equal(requests.length, 3);
  rmSync(dir, { recursive: true, force: true });
});

test('a dropped connection resumes from where it stopped', async () => {
  const dir = fresh();
  behaviour.cutAfter = 100_000;
  await downloadFile(`${base}/file.bin`, join(dir, 'file.bin'), { ...fast, sha256: SHA, size: BODY.length });
  assert.deepEqual(readFileSync(join(dir, 'file.bin')), BODY);
  assert.equal(requests.length, 2);
  assert.match(requests[1]!.range ?? '', /^bytes=\d+-$/);
  assert.ok(Number(/\d+/.exec(requests[1]!.range!)![0]) >= 100_000);
  rmSync(dir, { recursive: true, force: true });
});

test('a stalled response is abandoned and retried', async () => {
  const dir = fresh();
  behaviour.stallNext = true;
  await downloadFile(`${base}/file.bin`, join(dir, 'file.bin'), { ...fast, stallTimeoutMs: 150, sha256: SHA, size: BODY.length });
  assert.deepEqual(readFileSync(join(dir, 'file.bin')), BODY);
  assert.equal(requests.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('404 fails at once with a message that says what to do', async () => {
  const dir = fresh();
  await assert.rejects(downloadFile(`${base}/missing.bin`, join(dir, 'x.bin'), fast), /HTTP 404.*try again/);
  assert.equal(requests.length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('cancel keeps the .part; the next call resumes it', async () => {
  const dir = fresh();
  behaviour.slowMs = 15;
  const dest = join(dir, 'file.bin');
  const ac = new AbortController();
  await assert.rejects(
    downloadFile(`${base}/file.bin`, dest, {
      ...fast,
      sha256: SHA,
      size: BODY.length,
      signal: ac.signal,
      onProgress: (p) => p.received >= 40_000 && ac.abort(),
    }),
    (err) => isCancelled(err),
  );
  const partial = statSync(`${dest}.part`).size;
  assert.ok(partial >= 40_000 && partial < BODY.length, `partial ${partial}`);
  assert.equal(existsSync(dest), false);
  behaviour.slowMs = 0;
  requests = [];
  await downloadFile(`${base}/file.bin`, dest, { ...fast, sha256: SHA, size: BODY.length });
  assert.deepEqual(readFileSync(dest), BODY);
  assert.equal(requests[0]!.range, `bytes=${partial}-`);
  rmSync(dir, { recursive: true, force: true });
});

test('an already-aborted signal rejects before any request', async () => {
  const dir = fresh();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(downloadFile(`${base}/file.bin`, join(dir, 'file.bin'), { signal: ac.signal }), (err) => isCancelled(err));
  assert.equal(requests.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

function catalog(): SpeechModelDef[] {
  return [
    {
      id: 'tiny-asr',
      name: 'Tiny ASR',
      description: 'test',
      kind: 'asr',
      source: base,
      requires: ['tiny-vad'],
      files: [
        { name: 'encoder.bin', url: `${base}/file.bin`, size: BODY.length, sha256: SHA, gitSha1: null },
        { name: 'tokens.txt', url: `${base}/tokens.txt`, size: SMALL.length, sha256: null, gitSha1: SMALL_GIT },
      ],
    },
    {
      id: 'tiny-vad',
      name: 'Tiny VAD',
      description: 'test',
      kind: 'vad',
      source: base,
      requires: [],
      files: [{ name: 'vad.bin', url: `${base}/other.bin`, size: 50_000, sha256: createHash('sha256').update(BODY.subarray(0, 50_000)).digest('hex'), gitSha1: null }],
    },
  ];
}

test('ensureModel installs the model and its VAD, writes .complete markers, then does nothing', async () => {
  const dir = fresh();
  const cat = catalog();
  assert.deepEqual(
    listSpeechModels(dir, cat).map((m) => [m.id, m.installed, m.sizeBytes, m.receivedBytes]),
    [['tiny-asr', false, BODY.length + SMALL.length + 50_000, 0]],
  );
  const progress: { modelId: string; received: number; total: number }[] = [];
  const out = await ensureModel(dir, 'tiny-asr', { catalog: cat, download: fast, onProgress: (p) => progress.push(p) });
  assert.equal(out, join(dir, 'tiny-asr'));
  assert.ok(existsSync(join(dir, 'tiny-asr', '.complete')));
  assert.ok(existsSync(join(dir, 'tiny-vad', '.complete')));
  assert.equal(progress[0]!.modelId, 'tiny-vad'); // dependencies first
  assert.equal(progress.at(-1)!.received, progress.at(-1)!.total);
  const st = modelStatus(dir, 'tiny-asr', cat);
  assert.equal(st.installed, true);
  assert.deepEqual(st.missing, []);
  const marker = JSON.parse(readFileSync(join(dir, 'tiny-asr', '.complete'), 'utf8'));
  assert.equal(marker.id, 'tiny-asr');
  requests = [];
  await ensureModel(dir, 'tiny-asr', { catalog: cat, download: fast });
  assert.equal(requests.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('a model folder without .complete is not installed, and partial bytes count as received', () => {
  const dir = fresh();
  const cat = catalog();
  mkdirSync(join(dir, 'tiny-asr'), { recursive: true });
  writeFileSync(join(dir, 'tiny-asr', 'encoder.bin'), BODY);
  writeFileSync(join(dir, 'tiny-asr', 'tokens.txt.part'), SMALL.subarray(0, 5));
  const st = modelStatus(dir, 'tiny-asr', cat);
  assert.equal(st.installed, false);
  assert.deepEqual(st.missing, ['tiny-vad', 'tiny-asr']);
  assert.equal(st.receivedBytes, BODY.length + 5);
  rmSync(dir, { recursive: true, force: true });
});

test('a file left by an interrupted install is checked against its hash, and a damaged one fetched again', async () => {
  const dir = fresh();
  const cat = catalog();
  mkdirSync(join(dir, 'tiny-asr'), { recursive: true });
  const damaged = Buffer.from(BODY);
  damaged[10] = damaged[10]! ^ 0xff; // right size, wrong bytes
  writeFileSync(join(dir, 'tiny-asr', 'encoder.bin'), damaged);
  requests = [];
  await ensureModel(dir, 'tiny-asr', { catalog: cat, download: fast });
  assert.ok(readFileSync(join(dir, 'tiny-asr', 'encoder.bin')).equals(BODY));
  assert.equal(requests.filter((r) => r.url === '/file.bin').length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('concurrent ensureModel calls share one download; unknown ids explain the choices', async () => {
  const dir = fresh();
  const cat = catalog();
  const [a, b] = await Promise.all([ensureModel(dir, 'tiny-asr', { catalog: cat, download: fast }), ensureModel(dir, 'tiny-asr', { catalog: cat, download: fast })]);
  assert.equal(a, b);
  assert.equal(requests.filter((r) => r.url === '/file.bin').length, 1);
  await assert.rejects(ensureModel(dir, 'nope', { catalog: cat }), /Unknown speech model "nope".*tiny-asr/);
  rmSync(dir, { recursive: true, force: true });
});
