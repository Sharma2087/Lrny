# Lrny — design

Lrny learns how people do work on their computers from screen recordings and turns each demonstrated task
into a *workflow pack* — an Agent Skill (`SKILL.md`) plus `workflow.json`, a directed graph (start → action / check /
decision → end) — that AI agents (Claude Code, Codex, others) can follow. This document records the research the
design rests on, the decisions taken, and the exact rules each stage follows. [ARCHITECTURE.md](ARCHITECTURE.md) maps
the code.

## 1. Research the design rests on

These conclusions are settled; they are cited here rather than re-derived.

| Finding | Source | Consequence in Lrny |
| --- | --- | --- |
| Inputs matter more than the model: SOP correctness 0.60 with a task description, 0.90 with key frames, 0.93 with a click/key log. | ECLAIR (Wornow et al., 2024) | Live recordings log every click, the app/window it hit and the clicked control; key frames are anchored on clicks. |
| Step F1 0.49 → 0.71 → 0.82 for the same three input levels. | WONDERBREAD (Wornow et al., 2024) | Same. |
| Video-only extraction roughly doubles hallucinated steps. | ECLAIR, WONDERBREAD | Imports work (change-driven key frames), but live capture with OS input events is the primary path. |
| Before/after frames with a click marker and a zoomed crop let a vision model read the exact control. | OpenCUA, ShowUI-Aloha, Demo2Tutorial | Each click gets a *before* frame with a red box, a 768×480 zoom crop, and a settled *after* frame. |
| A critic pass that checks each step against the evidence cuts wrong steps. | Demo2Tutorial | Stage 9 `verify`, with code-computed uncited clicks and graph issues. |
| Extract Q&A verbatim with provenance. | MeeQA | Segment returns every question with verbatim answer, asker and answerer; assembly treats it as authoritative. |
| Flowchart plus numbered steps works best for LLMs. | FlowBench | `SKILL.md` has numbered (nested) steps and a Mermaid flow. |
| Abstract steps with `{{parameters}}` plus one concrete trajectory. | AWM (Agent Workflow Memory) | Steps carry `value` with `{{parameters}}` and the recorded `example`. |
| Models check their own procedures poorly. | (several; see above) | A person reviews the draft and approves the complete workflow before agents can use it. |

## 2. Product decisions

- **Flow:** record (or import) → processing starts automatically → review the draft → approve → it is in the agents.
- **Engines** have two roles: *perception* reads screenshots (≈ 90 % of tokens; a fast vision model is fine) and
  *reasoning* builds the graph (the strongest model). Providers: the user's cloud-configured Claude Code CLI or Codex sign-in, the
  Anthropic API, any OpenAI-compatible endpoint (OpenAI, NVIDIA NIM, Ollama, LM Studio, vLLM), or a hand-off folder an
  interactive agent answers.
- **Privacy:** everything stays on the computer in plain folders. Keystrokes are never recorded — plain typing is
  stored only as a character count per burst. Field text is opt-in, first 200 characters, never from password fields.
  Meetings need a consent confirmation. The UI states that screenshots and transcripts go to the chosen engine's
  provider; "Keep everything on this computer" restricts engines to local ones. API keys live in the OS keychain
  (Electron safeStorage); Claude.ai / ChatGPT credentials are never read, stored or proxied.
- **Untrusted text:** text from screens and meetings ends up in skills agents execute, so every `SKILL.md`
  neutralises `` !`cmd` ``, fences opened with three backticks and `!`, `$ARGUMENTS`, `$1` and `${`. Well-known
  credential shapes (API keys, tokens, private keys, URL passwords, `password=` values) are masked in evidence lines
  before any prompt and in every exported file and MCP answer.
- **Transparency:** each recording's `sent.jsonl` logs every request actually sent (purpose, engine, destination in
  words, screenshot count, characters, tokens); cache hits aren't logged because nothing is sent. Settings and the
  recording page show it. The full policy is [SECURITY.md](../SECURITY.md).
- **Meetings and demos are one model.** The same evidence log (speech with speaker names, clicks, screens) yields the
  workflow *and* the meeting notes — decisions with who made them, actions with owner and due date, facts, rules and
  risks — each with its time and a verbatim quote. A recording can hold only talk, only a demo, or both.
- **Knowledge is governed, not dumped.** Recordings can be filed under a *project*. Each one's notes and Q&A merge into
  the project's knowledge base, where every fact is versioned, linked to the moments it was said, and starts as a
  draft. Changed and contradicting facts are flagged, facts not heard for 120 days are marked stale, and agents get
  only approved facts. As with workflows, the model only pairs items; code merges.
- **Proof before automation.** Every workflow gets an automation brief (trigger, inputs, outputs, systems and how an
  agent could reach them, per-step mode, rules, exceptions, when to ask a person, manual stages) and a paper dry run.
  What the brief or the dry run can't answer becomes a question for the recording's owner; agents add their own
  through MCP `report_gap`. Answers become Q&A knowledge, so the next brief and every agent see them.
- **No new subscription.** Every model call goes through the engine the user already has (their configured Claude cloud or Codex
  sign-in, their key, or a local model); outputs are plain files any tool can read.

### Reading a workflow and reviewing a meeting

The first task in a workflow is finding the decision that changes what happens next. The old canvas gave a check nearly the same surface as an ordinary step, showed a seven-entry legend continuously and highlighted the selected box while its outgoing paths stayed gray. The meeting editor made the reviewer reconstruct the same fork from a paragraph. These observations come from inspecting the existing screens with fictional data.

| Reviewer task | Design choice |
| --- | --- |
| Find a decision, trace its alternatives | Amber branch icons and questions mark decisions. Blue actions, cyan reads, violet inputs and green checks carry their own text and icons. Selecting a node highlights outgoing connections and opens its details. Trace path follows one outcome at a time in a read-only view with evidence and service requirements. The graph key opens on demand. |
| Distinguish a verification step from an approval | A teal check carries a checkmark. Agent readiness keeps its own corner symbol. An unresolved question can still apply to a verification step. Exported diagrams retain their shapes and use blue and teal outlines so the Markdown viewer can set text and background colors. |
| Review what a meeting established | Read the procedure and its labelled Yes and No paths beside the supporting passages. Resolve the question and choose the project below, then inspect the exact file. Both paths have the same visual weight because either answer may be appropriate. |

The branch labels and adjacent evidence apply recognition-over-recall guidance. Shapes, text and symbols carry meaning across color-vision differences. The color review used 3:1 for essential graphical marks against adjacent backgrounds and 4.5:1 for normal-size text. [Nielsen Norman Group on recognition](https://www.nngroup.com/articles/recognition-and-recall/) · [IBM Carbon on status indicators](https://carbondesignsystem.com/patterns/status-indicator-pattern/) · [W3C on color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) · [W3C on non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

The earlier November preview checks exercised the same decision and meeting at 1280×840 and 900×640 in both themes. They covered selection by keyboard, branch highlighting, legend and zoom controls, answering the reviewer question and copying the exact approved file. Across the sampled graph colors, the lowest contrast was 3.56:1 for lines and outlines and 5.37:1 for text and readiness glyphs. A timed comparison with first-time reviewers and a physical screen-reader session remain open. [Meeting review](guide/images/outcome.png) · [Workflow graph](guide/images/trace.png)

### Status and dark appearance

The dark theme uses neutral graphite for the window, cards and controls. Green indicates a successful check, blue an operation in progress, amber attention or a blocked action, red a failure, and gray an untested state. Every status carries a short label and a distinct symbol. Workflow, meeting and library review states use the same treatment. Processing destinations are labelled separately.

In Settings, the top of each engine card reports availability. The footer pairs the result of an explicit text test with its action. A successful reply shows the model and elapsed time once. Editing the configuration clears the result immediately, including an earlier test that finishes later. A failed settings save prevents the test from starting. Status changes are announced without moving keyboard focus. [IBM Carbon status indicators](https://carbondesignsystem.com/patterns/status-indicator-pattern/) · [W3C status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)

### Lrny mark

The open book has a raised page and a strip of the page beneath it. The sidebar uses the [two-color mark](../assets/lrny.svg) at 28 px. Its inks change with the chosen appearance. Use the [outlined name and mark](../assets/lrny-lockup.svg) when the name needs to travel with the artwork, and the [one-color mark](../assets/lrny-mono.svg) for a stamp or single-ink print. The lettering in the lockup uses Noto Sans Bold. The [app icon](../build/icon.svg) reverses the mark on blue.

## 3. Formats

- `session.json` (`visuallearner/session@1`), `timeline.jsonl`, `timeline.raw.jsonl`, `workflow.json`
  (`visuallearner/workflow@1`) and the model-facing schemas are defined once, in zod, in `src/core/schemas.ts`.
- **Audio layout:** one stereo track — left = microphone ("me"), right = system audio ("them"). Each channel is
  transcribed on its own, which gives speaker attribution for free.
- **Clock:** `mediaStartedAt` is `Date.now()` at the MediaRecorder `start` event. Input events are appended with epoch
  times to `timeline.raw.jsonl` (survives a crash; interrupted recordings are finished at the next launch) and rebased
  onto the video clock at stop.
- **Confidence:** `1 − Π(1 − w·c)` over a node's evidence; `c` is the grade (high 1, medium 0.6, low 0.3) and `w` the
  kind (click 0.9, qa 0.9, screen 0.8, speech 0.5). A person confirming a step sets it to 1.

## 4. Pipeline

Every stage is cached under a key of its inputs (`.vl/stages.json` + `.vl/<stage>.json`); LLM stages include a
`PROMPT_VERSION` in the key and every model response is cached by a hash of prompt, image contents, schema and
model (`.vl/llm-cache/`). On cancel, finished stages are kept and a rerun resumes from them.

1. **prepare** — probe the media; remux MediaRecorder WebM so it can be seeked.
2. **transcribe** — an imported VTT/SRT always wins (Teams `<v Name>` tags, merged continuation cues, SRT `Name:`
   speakers). Otherwise Parakeet-TDT 0.6B v3 int8 through sherpa-onnx with Silero VAD, per channel via an ffmpeg
   `pan` filter (`OfflineRecognizer.createAsync`, `nemo_transducer`, greedy search, `enableExternalBuffer: false`
   under Electron). Model downloads resume with HTTP Range, verify SHA-256 from the HF tree API, and write a
   `.complete` marker. Expect ≈ 10 % WER at ≈ 30× real time.
3. **keyframes** — one ffmpeg pass at 2 fps, 160×90 gray, measured on a 16×9 grid of regions (mean absolute
   difference, fraction of pixels moved ≥ 24 levels, brightness):
   - video regions (moving in > half of the surrounding ±30 s — webcam tiles, playing clips) are ignored;
   - change = mean difference ≥ 6 or changed area ≥ 0.4 % of the screen (the pointer alone is ≈ 0.1 %);
     calm = mean difference < 1.5 and changed area < 0.13 %;
   - webcam gallery (most regions are video): 3× the change, coverage frames only every 60 s;
   - per click a *before* frame at t − 0.25 s and an *after* frame at the first point calm for 0.5 s (stop at the
     next click);
   - changes no click explains: collapse bursts and take the settled frame, stopping at the next change, so a
     short-lived toast keeps its frame;
   - coverage every 20 s plus the opening screen; duplicates of a kept frame from the last 60 s are dropped;
   - cap (default 160): click frames first (whole clicks spread evenly if even those exceed it), then the best frame
     in each equal stretch of time, then the strongest of the rest — never earliest-first, so long meetings keep their
     end.
4. **frames** — JPEGs; *before* frames get a red box at the click point plus a 768×480 zoom crop; *after* frames are
   labelled with the app and window in focus at that moment. Never seek past duration − 0.5 s; step back when ffmpeg
   writes nothing; skip a bad frame with a warning.
5. **perceive** (perception) — batches of ≤ 12 images; a click's before, zoom and after frames share a batch (grouped
   by click id, because rapid clicks interleave), with the narration from ±6 s. Per frame: app and screen, the clicked
   target (label verbatim, role, location), what changed, up to 8 visible texts, alerts verbatim, a one-line summary.
   Text is copied exactly; null when unsure; skipped frames fall back to recorded metadata.
6. **evidence** — one chronological log of SPEECH, CLICK, APP, TYPING, KEY, SCROLL, MARKER and FRAME lines.
7. **segment** (reasoning) — tasks (goal, trigger, span, shown/described) and every question with answer, asker and
   answerer, linked to a task. Alternatives from the same trigger are branches, not new tasks; prefer fewer, complete
   tasks; ignore small talk. Above 120 k characters: overlapping windows, merge same-title tasks, remap Q&A ids.
8. **notes** (reasoning) — meeting notes from the SPEECH lines (skipped, with no call, when nobody spoke): summary,
   topics, decisions (madeBy), actions (owner, due — null when not said, never guessed), facts / rules / risks, each
   with t, a verbatim quote and the task it belongs to. Speaker time and turns are counted by code. Long logs use
   the segment windows and are merged. A failure here warns and never fails the run.
9. **extract** (reasoning) — per task, the span ± 8 s and ≤ 10 images (click-before frames and alert frames first).
   Model the procedure, not the video; spoken alternatives and Q&A become decisions with ≥ 2 labelled edges; shared
   follow-ups come after branches rejoin; every text is an instruction for next time; labels verbatim; expect from
   after frames, why from narration; varying values become `{{parameters}}` with examples; evidence cites frame ids,
   times and short quotes; Q&A, tips and warnings go into knowledge linked to nodes; whenToUse quotes errors exactly.
10. **verify** (reasoning, critic) — fixes labels/values that don't match the evidence, removes unevidenced steps,
    turns each meaningful uncited click (listed by code) into a step, fixes decisions, order, dead ends and
    unreachable nodes, fixes expects the after frames contradict, rewrites descriptions as instructions, keeps node ids
    and lists every change.
11. **assemble** (code) — attach evidence (dropping references that do not exist), compute confidence, add qa
    evidence to the steps an answer refines, repair dangling edges / unreachable nodes / dead ends, validate, mark as
    draft.
12. **export** — write the pack, copying only the frames it cites, plus `notes.json` / `notes.md` for the recording.
13. **automate** (reasoning) — per final workflow, the automation brief (`automation_brief`) and then a dry run
    (`dry_run`) that walks every branch on paper and marks each step ready / unclear / blocked. Code keeps only steps
    and gaps that name real nodes. Gaps from both become owner questions (deduplicated by normalised text). Writes
    `automation.json` + `AUTOMATION.md` and links it from `SKILL.md`. Cached on the workflows' content hashes, so an
    edit makes the brief stale until it is refreshed (Workflow → Automation → Refresh, or `visuallearner automate`).
14. **knowledge** (reasoning) — only for a recording filed under a project, once per notes version: the notes and Q&A
    become items; `reconcile_facts` pairs each with at most one existing fact (same / updates / contradicts / new);
    code merges (see §7).

Stages 8, 13 and 14 add to a run but never fail it: an engine error there is a warning, and the workflow still lands.

**Merge:** another recording of the same task can be merged into an existing workflow. The model only aligns nodes
(and says whether it is the same task at all); code merges, adds support counts and compounds confidence. A merge that
adds steps turns an approved workflow back into a draft. For a recording filed under a project, the project's other
workflows that share at least two title words (up to 3) are tried automatically, so a second take of a task improves
the existing workflow instead of becoming a duplicate.

## 5. Structured output

One `LLMProvider` interface: `generate({system, prompt, images, schema, signal})`, `status()`, capabilities (vision,
max images, concurrency). Schemas sent to models use a portable subset — closed objects, every key required, nullable
instead of optional, no numeric or length limits — and zod re-checks every answer (one retry with the errors).
Every wait honours the abort signal, including one that fired before the wait began.

- **Claude Code:** `claude --bare -p --input-format stream-json --output-format stream-json --json-schema … --tools ""
  --system-prompt …` with base64 image blocks, isolated with `--safe-mode --setting-sources "" --strict-mcp-config
  --disable-slash-commands --no-session-persistence`. The adapter requires a single configured cloud route. Bare mode excludes subscription OAuth and the CLI keychain. The direct API provider accepts a Console key.
- **Codex:** `codex exec --ephemeral -s read-only --ignore-user-config -i <image>… --output-schema <file> -o <file>
  --json`, prompt on stdin. Servers gate models by CLI version, so the newest `codex` binary on disk is used and the
  model comes from `~/.codex/models_cache.json` (honouring `CODEX_HOME`).
- **Anthropic API:** streaming, default `claude-opus-5-5`, `fallbacks: "default"`, strict `output_config.format`;
  above 16 unions the schema goes in the prompt instead.
- **OpenAI-compatible:** `json_schema`, then `json_object`, then the schema in the prompt; images as data URLs.
- **Hand-off:** request files in a folder; an interactive agent writes answer files.

## 6. Output pack

`workflows/<slug>/`: `SKILL.md` (frontmatter `name` ≤ 64 lowercase-hyphen, `description` ≤ 1024 with no `<`/`>`;
sections Rules, When to use, Parameters, Steps, Mermaid flow (≤ 30 nodes), Tips, Q&A, Resources; branches nested as
"Decide → If …" with join points at immediate post-dominators; "Draft – not yet reviewed" until approved),
`workflow.json` (source of truth), `workflow.mmd`, `references/{steps,knowledge,timeline,transcript}.md`, `frames/`,
`AUTOMATION.md` + `automation.json` (`visuallearner/automation@1`, with the workflow version it was made from) and
`questions.jsonl` (append-only asked / answered / dismissed events, folded on read).

Installs copy a pack into `~/.claude/skills`, `~/.codex/skills` (`$CODEX_HOME`) or `~/.agents/skills` with a
`.visuallearner.json` marker so it can be undone and never touches hand-written skills. Approval installs the workflow into the agents chosen in Settings. Further approved updates refresh the
installed copies. The library is also exposed through the `using-recorded-workflows` router skill, `INDEX.md` /
`library.json`, and an MCP server (`search_workflows`, `get_workflow`, `get_step` with screenshots, `get_knowledge`)
that serves only files inside the library.

## 7. Project knowledge and owner questions

`projects/<slug>/project.json` (`visuallearner/project@1`) holds the facts; `KNOWLEDGE.md` is rewritten from it on
every change (approved facts only). A recording joins a project from the Record or Import form, the recording page,
or `visuallearner project add`; filing a processed recording re-runs only the knowledge stage.

- **Fact:** id `k<n>`, kind (decision, action, fact, rule, risk, qa), text, owner, due, status draft / approved /
  rejected, version with history (created, updated, edited), sources (recording, its date, t, speaker, verbatim
  quote) and flags (`changed`, `contradicts` with the other fact's id).
- **Merge rules (code, after the model pairs):** a pair with a rejected fact, or a fact of another kind, counts as
  new (any kind can be contradicted). *same* adds a source; *updates* adds a version, flags `changed` with the old
  text, and turns the fact back into a draft; an *update* from a recording older than the fact's last source becomes
  a *contradiction*, because an old meeting can't overrule a newer one. *contradicts* keeps both, flags both, and a
  person settles it (keep this, the other, or both) before either can be approved.
- **Review:** approve, reject, reopen, edit (adds a version), accept a change, resolve a contradiction, or approve
  every unflagged draft at once. A fact is *stale* when approved and not heard for 120 days.
- **Agents:** `get_project_knowledge` returns approved facts with their sources (drafts only on request), and
  `list_projects` shows what needs review. Agents never see rejected facts.
- **Owner questions:** `questions.jsonl` in each pack is append-only; folding gives each question's state (open,
  answered, dismissed). Sources: the dry run, agents (`report_gap`, which writes only that one file and refuses a
  symlink), and reviewers. Answering adds a Q&A entry to the workflow's knowledge, linked to the step, so the next brief,
  `SKILL.md` and every agent see it. An answered workflow's brief turns stale until it is refreshed.

## 8. Hard-won implementation notes

Found while building and verifying this version; each is covered by a test or a real run.

- **Scan sample timing.** Plain `fps=2` lands samples ≈ 0.2 s late; the scan uses `fps=fps=2:round=up:start_time=0`
  so sample *i* shows the screen at exactly *i*/2 s, even when the video stream starts after the audio.
- **Frame seeking.** `-ss t` returns the *next* picture after t; on MediaRecorder's sparse variable-rate WebM that can
  be the picture from seconds later, so a *before* frame would show the screen after the click. Frames are rendered
  with `-noaccurate_seek -copyts -start_at_zero -ss t` plus `fps=…:round=up:start_time=t` (the latest picture at or
  before t), matching the scan. The recorder asks for a keyframe every 2 s so each seek decodes little.
- **Remux.** MediaRecorder WebM is stream-copied to `.vl/media.mkv`, which gets a duration and cues.
- **Silero VAD in sherpa-onnx** mis-times segments when fed long buffers: it only ever gets exact 512-sample windows.
  Silero also starts segments late ("Good question" → "Question"), so the recogniser hears 0.3 s before and 0.2 s
  after each segment. `vad.front(true)` throws "External buffers are not allowed" under Electron — hence
  `enableExternalBuffer: false`.
- **Model downloads.** LFS files are verified against the HF tree API's SHA-256; `tokens.txt` is not in LFS and is
  verified against its git blob SHA-1.
- **Claude Code** needs `--verbose` with `-p --output-format stream-json`; the adapter identifies the configured cloud and CLI version. The explicit test checks inference access.
- **Codex** needs `--skip-git-repo-check`, `-C <temp dir>`, `--color never` and `-` (prompt on stdin); a signed-out
  Codex retries for ≈ 25 s, so the provider stops at the first 401. The default model is the lowest-priority
  `visibility: "list"` model in `models_cache.json` that accepts images.
- **Anthropic** `fallbacks` exists only on the beta Messages API (`server-side-fallback-2026-07-01`); `baseURL` is set
  explicitly so a parent's `ANTHROPIC_BASE_URL` is never picked up.
- **Hand-off cancel** stops within ~200 ms, including a signal aborted before the wait began.
- **Input capture.** A double/triple click folds into one click with `count`; Option+key (macOS) and AltGr (Windows)
  count as typing, not shortcuts, so characters can't leak through "shortcuts". libuiohook shows the Accessibility
  prompt on start, so the adapter checks the permission first and turns a missing grant into a warning.
- **MCP mode** quits the app when the client disconnects (otherwise `--mcp-stdio` lingers).
- **Renderer size.** Constants live in a zod-free module so zod (≈ 440 KB) stays out of the renderer bundle.
- **Fixture.** `ffmpeg -shortest` with `-c:v copy` dropped the last keyframe interval of video; the fixture muxes
  without it. The before frame at t − 0.25 s shows the pointer on its target because the scripted pointer rests
  0.35 s before each click.
- **Link recordings (measured 2026-11-03, Electron 44, macOS 15.6).** Granting a page's own `WebFrameMain` as video
  and audio captures a hidden or minimised window: frames keep changing and the page reports `visible`. With
  `enableLocalEcho` off, no app process sent sound to an output device while the page played (94 samples of
  CoreAudio's per-process "running output" over 20 s). Once capture ends, the page's sound returns to the speakers,
  so the plan mutes and pauses the page first. A loaded but paused video already holds an output stream open, so
  "running output" only means sound while the page is playing. Chromium applied echo cancellation, noise suppression
  and gain control to the captured page by default (a page at 5 % volume came out at −27 dB); the recorder asks for
  raw audio, and a page at full volume then records at the source's level (−17.6 dB vs −18 dB). No macOS permission
  is involved, so the `link` live check runs straight from a shell.
- **One app's sound from another app's window** isn't available through Electron 44's display-media handler (only
  system loopback or a WebFrameMain). So on macOS 14.2+ a window recording with system audio makes its own CoreAudio
  process tap (`src/main/capture/audio-tap-mac.ts`, koffi + the Objective-C runtime for `CATapDescription`, no
  compiler): the window's owner PID (get-windows, by CGWindowID) → its audio processes and helpers → a tap (unmuted:
  a live meeting must be heard) → an aggregate input device the recorder opens with getUserMedia by label. Measured
  in the spike: the tap and the aggregate must both be *public*, because Chromium opens devices in its audio-service
  process and drops private aggregates; the CATapDescription getter is `isMuted` (calling `muteBehavior` crashes);
  public objects outlive SIGKILL, so the app sweeps leftovers at launch (sparing its own open taps). getUserMedia on
  the device needs Microphone access, and its samples are silent until the app has System Audio Recording access —
  from a shell-started Electron the responsible app is the terminal, so the spike recorded zeros. App capture never requests loopback. If an isolated input cannot be opened, capture stops. The recorder’s Web Audio monitor uses a silent output sink.

## 9. Measured results (2026-10-21, Apple silicon, 16 cores, heavily shared — load average ≈ 30)

Fixture (`npm run fixture`): a 113 s Teamspace + BuildBoard meeting, two voices, 11 clicks, ground truth.
`npm run acceptance` reproduces these.

| Engine | Input | Score | Time | Calls | Tokens |
| --- | --- | --- | --- | --- | --- |
| Codex 0.163 (gpt-6.1-sol) | live recording + click log, on-device ASR | 100/100 | 6:02 (first run) | 7 | 247 k |
| Codex | plain import (video + Teams VTT, no click log) | 100/100 | 5:09 | 5 | 176 k |
| Claude Code 2.1.299 | — | not run: the standalone CLI needs `claude auth login` | | | |

Scale run (`node scripts/scale-fixture.ts --minutes 40`: the fixture repeated 22×, 41.5 min, 242 clicks), Codex:
15:28 end to end, 27 model calls, 1.15 M tokens, peak RSS 1.5 GB (mostly the speech model). Stages: transcribe
240 s (two channels, ≈ 10× real time on the loaded machine), keyframes 8 s, frames 5 s, perceive 220 s (160 frames,
20 calls), segment 94 s (3 overlapping windows), extract 148 s, verify 193 s. Frames per 5 minutes:
20, 18, 20, 18, 20, 20, 18, 20, 6 (last 1.5 min) — the cap keeps 80 whole clicks spread evenly to the end.

Import-mode stress video (`npm run stress`; webcam gallery, webcam tile, moving pointer, crf 30, no clicks):
10 min in ≈ 5 s and 40 min in ≈ 14 s for prepare → scan → select → render at ≈ 110–130 MB RSS; 8–14 frames per
5 minutes; every screen change got a frame within 4 s and every toast a frame while visible; gallery coverage frames
exactly 60 s apart.

Speech: Parakeet-TDT 0.6B v3 int8 on `say` voices — 1–2 % WER on two-voice stereo, speakers on the right channels.
