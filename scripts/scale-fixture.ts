// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// Builds a long live recording for the scale run by repeating the fixture meeting: the video and stereo audio are
// concatenated (stream copy), the timeline is repeated with time offsets and fresh click ids.
// Usage: node scripts/scale-fixture.ts [--minutes 40] [--src fixtures/out/teamspace/live] [--out runs/scale40/lib]
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readSession, readTimeline, writeSession } from '../src/core/library.ts';
import { runFfmpeg } from '../src/core/media/ffmpeg.ts';
import type { TimelineEvent } from '../src/core/schemas.ts';
import { writeJsonl } from '../src/core/util/fs.ts';

const { values } = parseArgs({ options: { minutes: { type: 'string' }, src: { type: 'string' }, out: { type: 'string' } } });
const minutes = Number(values.minutes ?? 40);
const src = resolve(values.src ?? 'fixtures/out/teamspace/live');
const lib = resolve(values.out ?? `runs/scale${minutes}/lib`);
if (!existsSync(join(src, 'session.json'))) throw new Error(`No fixture at ${src}. Run \`npm run fixture\` first.`);

const session = await readSession(src);
const timeline = await readTimeline(src);
const unit = session.media.durationSec ?? 0;
if (!unit) throw new Error('The fixture has no duration.');
const copies = Math.max(1, Math.ceil((minutes * 60) / unit));
const id = `scale-${minutes}m`;
const dir = join(lib, 'recordings', id);
await rm(dir, { recursive: true, force: true });
await mkdir(join(dir, '.vl'), { recursive: true });

const list = join(dir, '.vl', 'concat.txt');
await writeFile(list, Array.from({ length: copies }, () => `file '${join(src, session.media.file).replace(/'/g, "'\\''")}'`).join('\n') + '\n');
await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', join(dir, 'recording.webm')]);

const events: TimelineEvent[] = [];
let n = 0;
for (let i = 0; i < copies; i++) {
  for (const e of timeline) {
    const t = e.t + i * unit;
    events.push(e.type === 'click' ? { ...e, t, id: `c${++n}` } : { ...e, t });
  }
}
await writeJsonl(join(dir, 'timeline.jsonl'), events);
await writeSession(dir, {
  ...session,
  id,
  title: `${session.title} (${copies}× scale run)`,
  media: { ...session.media, durationSec: unit * copies },
  status: 'recorded',
  workflows: [],
  lastRun: null,
});
console.log(`${dir}\n${copies} copies, ${(unit * copies / 60).toFixed(1)} min, ${n} clicks, ${events.length} events`);
