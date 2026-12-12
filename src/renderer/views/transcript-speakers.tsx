// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

import { useEffect, useId, useState } from 'preact/hooks';
import { PASSAGES_PER_PAGE, type PassagePage, type SpeakerSummary } from '../../core/transcript-speakers.ts';
import { Card, Button } from '../components/ui.tsx';
import { duration, plural } from '../format.ts';

interface Props {
  summary: SpeakerSummary;
  readPage: (group: string | null, offset: number) => Promise<PassagePage>;
  usePassage?: (index: number) => void;
}

export function TranscriptSpeakers({ summary, readPage, usePassage }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ group: string | null; offset: number; page: PassagePage | null } | null>(null);
  const current = summary.groups.find(g => g.key === group)?.key ?? null;
  useEffect(() => {
    if (!open) return;
    let active = true;
    setResult(null);
    void readPage(current, offset).then(page => {
      if (!active) return;
      if (offset > 0 && offset >= page.total) setOffset(0);
      else setResult({ group: current, offset, page });
    }, () => { if (active) setResult({ group: current, offset, page: null }); });
    return () => { active = false; };
  }, [open, current, offset, readPage, retry, summary]);
  if (!summary.total) return null;
  const names = summary.groups.filter(g => g.kind === 'speaker');
  const estimates = summary.groups.filter(g => g.kind === 'estimate');
  const channels = summary.groups.filter(g => g.kind === 'channel');
  const totalLabels = names.length + channels.length + estimates.length;
  const mixed = estimates.length > 0 && channels.length > 0;
  const heading = mixed ? 'Audio sources' : estimates.length ? 'Estimated speakers' : channels.length ? 'Audio sources' : 'Speakers';
  const selected = summary.groups.find(g => g.key === current);
  const ready = result?.group === current && result.offset === offset ? result : null;
  const page = ready?.page;
  const total = selected?.passages ?? summary.total;
  const select = (key: string | null) => { setGroup(key); setOffset(0); setOpen(true); };
  const shown = expanded ? summary.groups : summary.groups.slice(0, 6);
  return <Card class="speakers-card" title={<>{heading}{totalLabels > 0 && <span class="section-count">{totalLabels}</span>}</>}
    actions={<button type="button" class="link speakers-toggle" aria-controls={id} aria-expanded={open} onClick={() => {
      if (open) setOpen(false); else select(null);
    }}>{open ? 'Hide transcript' : 'View transcript'}</button>}>
    <p class="speakers-caption">{mixed ? plural(estimates.length, 'estimated voice') + ' plus ' + channels.map(c => c.label.toLowerCase()).join(' and ') + '. A channel can contain several voices. Check overlaps in the transcript.' : estimates.length ? 'Voice groups are estimates for this recording. Check overlapping speech before relying on an attribution.' : channels.length ? 'On-device transcription groups speech by audio channel. A channel can include several people.'
      : names.length ? plural(summary.total, 'passage') + ' grouped by transcript label.' : 'This transcript has no speaker labels.'}</p>
    {totalLabels > 0 && <div class="speaker-filters" role="group" aria-label="Filter transcript passages">
      {shown.map(g => <button key={g.key} type="button" class="speaker-filter" aria-controls={id}
        aria-pressed={open && current === g.key} onClick={() => select(g.key)}>
        {g.label}<span title={plural(g.passages, 'passage')} aria-label={plural(g.passages, 'passage')}>{g.passages}</span>
        <i aria-hidden="true" style={{ width: (100 * g.passages / summary.total) + '%' }} />
      </button>)}
      {summary.groups.length > 6 && <button type="button" class="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : 'Show ' + (summary.groups.length - 6) + ' more'}</button>}
    </div>}
    <div id={id} hidden={!open} class="speaker-passages">
      <div class="speakers-range"><span role="status">{!ready ? 'Loading passages…' : !page ? 'Couldn’t read the transcript.' :
        (selected?.label ?? 'Transcript') + ' · ' + (page.total > PASSAGES_PER_PAGE ? 'Passages ' + (offset + 1) + '–' + (offset + page.rows.length) + ' of ' + page.total : plural(page.total, 'passage'))}</span>
        {selected && <button type="button" class="link" onClick={() => select(null)}>Show all passages</button>}
      </div>
      {ready && !page && <Button size="sm" onClick={() => setRetry(retry + 1)}>Try again</Button>}
      {page && <ol class="transcript">
        {page.rows.map(row => <li key={row.index}>
          <span class="t-time">{duration(row.start)}</span>
          <div>{!selected && totalLabels > 0 && <span class="t-speaker">{row.label ?? 'Unlabelled'}</span>}<p>{row.text}</p>
            {usePassage && <button type="button" class="link use-passage" onClick={() => usePassage(row.index)} aria-label={'Use passage at ' + duration(row.start)}>Use passage</button>}
          </div>
        </li>)}
      </ol>}
      {total > PASSAGES_PER_PAGE && <div class="speaker-paging" role="group" aria-label="Transcript pages">
        <Button size="sm" disabled={offset === 0} onClick={() => setOffset(offset - PASSAGES_PER_PAGE)}>Previous</Button>
        <Button size="sm" disabled={offset + PASSAGES_PER_PAGE >= total} onClick={() => setOffset(offset + PASSAGES_PER_PAGE)}>Next</Button>
      </div>}
    </div>
  </Card>;
}
