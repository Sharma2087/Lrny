// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// A local web page with one video, standing in for a meeting recording behind a link.
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const LINK_PAGE_TITLE = 'Live Check Link';
/** The stretch of the video that plays at 2 % volume (see the page's script). */
export const QUIET_FROM_SEC = 5;
export const QUIET_TO_SEC = 11.5;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>${LINK_PAGE_TITLE}</title></head>
<body style="margin:0;background:#111">
<p style="color:#ccc;font:14px sans-serif;margin:8px">A sidebar video that must not count as the main one:</p>
<video src="/clip.webm" width="160" height="100" muted></video>
<video id="main" src="/clip.webm" style="width:100%;display:block" preload="auto"></video>
<script>
// Between ${QUIET_FROM_SEC} s and ${QUIET_TO_SEC} s the video plays very quietly: the live check listens in during that stretch, and
// nobody should be woken by it.
const v = document.getElementById('main');
v.addEventListener('timeupdate', () => {
  const want = v.currentTime >= ${QUIET_FROM_SEC} && v.currentTime < ${QUIET_TO_SEC} ? 0.02 : 1;
  if (!v.paused && Math.abs(v.volume - want) > 0.001) v.volume = want;
});
</script>
</body></html>`;

/** Serves the page at / and `video` at /clip.webm (with byte ranges, which seeking needs). */
export async function serveLinkSite(video: string): Promise<{ url: string; close: () => Promise<void> }> {
  const size = statSync(video).size;
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    if (req.url !== '/clip.webm') {
      res.writeHead(404);
      return res.end();
    }
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    const start = range?.[1] ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) : size - 1;
    res.writeHead(range ? 206 : 200, {
      'content-type': 'video/webm',
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    createReadStream(video, { start, end }).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
