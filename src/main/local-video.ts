// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// The library protocol resolves and authorizes the file before serving these seekable video responses.
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

const types: Readonly<Record<string, string>> = {
  '.webm': 'video/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
};

export const videoContentType = (file: string): string | undefined => types[extname(file).toLowerCase()];

function byteRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || !size) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : null;
}

export async function localVideoResponse(file: string, type: string, request: Request): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  let handle: FileHandle;
  try {
    // The protocol supplied a canonical path. Refuse a final entry replaced by a symlink before open.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return new Response(null, { status: 404 });
    if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') return new Response(null, { status: 403 });
    throw error;
  }
  let streaming = false;
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return new Response(null, { status: 404 });
    const size = stats.size;
    const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Content-Type': type });
    const value = request.headers.get('range');
    // Send the complete representation for an unsupported range unit or a request for several ranges.
    const partial = request.method === 'GET' && !!value && /^bytes=/i.test(value) && !value.includes(',');
    const range = partial ? byteRange(value, size) : { start: 0, end: size - 1 };
    if (!range) {
      headers.set('Content-Range', 'bytes */' + size);
      return new Response(null, { status: 416, headers });
    }
    const { start, end } = range;
    headers.set('Content-Length', String(end - start + 1));
    if (partial) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    const init = { status: partial ? 206 : 200, headers };
    if (!size || request.method === 'HEAD') return new Response(null, init);
    const stream = handle.createReadStream({ start, end, autoClose: true, signal: request.signal });
    const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, init);
    streaming = true;
    return response;
  } finally {
    if (!streaming) await handle.close();
  }
}
