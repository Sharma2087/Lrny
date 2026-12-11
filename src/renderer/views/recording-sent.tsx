// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

// "Sent to engines": what this recording actually sent, read from its sent.jsonl (one line per request; answers reused
// from the cache are not sent again). Folded by default; the summary line says enough on its own.
import type { SentSummary } from '../../core/llm/destination.ts';
import { IconFolder } from '../components/icons.tsx';
import { Badge, Button } from '../components/ui.tsx';
import { plural, tokens, when, duration } from '../format.ts';
import { useApp } from '../state.tsx';

/** "8 requests · 24 screenshots", or "Nothing sent". */
export function sentHeadline(sent: SentSummary): string {
  if (!sent.requests) return 'Nothing sent';
  return [plural(sent.requests, 'request'), sent.audioSeconds ? duration(Math.ceil(sent.audioSeconds)) + ' of audio' : null, sent.images ? plural(sent.images, 'screenshot') : null, sent.failed ? `${sent.failed} failed` : null].filter(Boolean).join(' · ');
}

export function SentPanel({ sent, dir }: { sent: SentSummary; dir: string }) {
  const { api, attempt, labels } = useApp();
  const reveal = () => void attempt(() => api.revealPath(dir), `Open ${labels.fileManager} and go to ${dir}.`);
  return (
    <details class="about sent-panel">
      <summary>
        <span>Sent to engines</span>
        <span class="muted small">{sentHeadline(sent)}</span>
      </summary>
      <div class="sent-body">
        {sent.requests === 0 ? (
          <p class="small">Nothing from this recording has been sent.</p>
        ) : (
          <>
            <ul class="sent-where">
              {sent.where.map((w) => (
                <li key={`${w.engine}\u0000${w.where}`}>
                  <span>
                    <strong>
                      {plural(w.requests, 'request')} to {w.engine}
                    </strong>{' '}
                    — {w.where}
                  </span>
                  {w.local ? <Badge>On this computer</Badge> : null}
                </li>
              ))}
            </ul>
            <p class="small">
              {sent.audioSeconds ? duration(Math.ceil(sent.audioSeconds)) + ' of audio · ' : ''}{plural(sent.images, 'screenshot')} · {tokens(sent.characters)} characters of text (instructions, transcript and screen text)
            </p>
            {sent.last ? <p class="muted small">Last sent {when(sent.last)}. Answers reused from the cache are not sent again; a retry after an invalid answer counts as another request.</p> : null}
            {sent.failed ? <p class="muted small">{plural(sent.failed, 'request')} failed; it may or may not have reached the engine.</p> : null}
          </>
        )}
        <p class="muted small sent-log">
          Every request is listed in <code>sent.jsonl</code> in this recording’s folder.{' '}
          <Button size="sm" variant="ghost" icon={<IconFolder size={13} />} onClick={reveal}>
            {labels.reveal}
          </Button>
        </p>
      </div>
    </details>
  );
}
