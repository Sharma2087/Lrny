# Lrny — architecture

A map of the code. The *why* behind each rule is in [DESIGN.md](DESIGN.md).

## Meeting review and publication

The Meetings view reads authorized subtitle files or a copy of a completed recording’s transcript. Source words, timestamps, optional speaker labels and transcription provenance form a content-hashed revision. Private review state lives outside the recording and workflow indexes. Version-checked edits serialize on the meeting ID. Existing single-recording analysis can seed a draft. Cross-recording merged workflows are excluded.

The optional reasoning stage batches unlabelled cue text, validates model citations, and compares candidate statements across batches for conflicting rules. All model calls share the audited engine path. An unanswered question holds publication. The preview and writer use one renderer for the approved file, including decision branches with escaped Mermaid labels. A project copy has an approval checksum. Agent export rechecks the project link, selected root and reviewed bytes and preserves existing conflicting content. [Review logic](../src/core/meeting-review.ts) · [Persistence and publication](../src/core/meeting-store.ts) · [Desktop API](../src/main/meetings.ts)

The recording summary groups the entire local transcript. The renderer requests 20 passages at a time for the selected source. In private reviews the same grouping reads only the retained transcript revision and preserves its original cue indexes. Workflow step evidence resolves spoken citations against their source recording. [Speaker grouping](../src/core/transcript-speakers.ts) · [Transcript view](../src/renderer/views/transcript-speakers.tsx)

## Project updates and skill checks

A processing job compares new items against a project snapshot outside the write lock. At commit it locks the project before the recording, rechecks identity and destination, and ignores pairings against superseded versions. Owner answers and reviewer edits serialize through the same project lock. Bulk approval checks a snapshot of all eligible drafts. The recording view derives its list from current, non-rejected facts with a matching source. [Project storage](../src/core/projects.ts) · [Reconciliation](../src/core/knowledge.ts)

The browser preview and desktop use the same [default skill preview](../src/core/export/skill.ts). It omits recording files, includes the access manifest and refers to an automation brief only for a matching approved version. A workspace can add a same-folder knowledge link and optional recording evidence. [Skill checks](../src/core/skill-checks.ts) enumerate bounded paths from the saved workflow and reuse the trace and access calculations. The [comparison UI](../src/renderer/views/skill-checks.tsx) holds examples separately by route in memory. It has no provider transport and makes no service calls. The user can copy a prompt and paste answers manually.

## Processes

```
┌──────────── Electron app ────────────┐        ┌──────── child process ────────┐
│ main (src/main)                      │ fork   │ visuallearner process         │
│  • IPC = window.vl bridge            │──────▶ │   --config run.json --json    │
│  • RecordingController ◀── chunks ───┼─┐      │ (dist/cli.cjs in an Electron  │
│  • input capture (uiohook, AX / UIA) │ │      │  utility process)             │
│  • ProcessManager ◀── JSON lines ────┼─┼──────│  src/core/pipeline/run.ts     │
│  • vl-file:// (library files only)   │ │      └───────────────────────────────┘
│  • tray, shortcuts, background work  │ │
│ renderer (src/renderer, Preact)      │ │      ┌──────── agents ───────────────┐
│ hidden recorder window (src/recorder)┼─┘      │ ~/.claude/skills, ~/.codex/…   │
│ player window (link recordings)      │        │ visuallearner mcp / --mcp-stdio│
│ recording pill (src/hud)             │        │ linked code folders (skills)   │
└──────────────────────────────────────┘        └───────────────────────────────┘
```

- A recording is a **CapturePlan** (`src/main/recording.ts`): what getDisplayMedia is granted, what the recorder
  builds, whether clicks are captured, the selected audio input and hooks (started, every second,
  stopping). `RecordingController.start` makes the plan for a screen or window; `link-recording.ts` makes it for the
  player's page. A new kind of source is a new plan; the controller doesn't change.
- **Link recordings.** `LinkPlayer` (`src/main/link-player.ts`) owns a sandboxed window on its own partition
  (`persist:links`), with every permission, screen share, download and external-app navigation refused. The plan
  grants `{ video: page frame, audio: page frame, enableLocalEcho: true }`. Chromium captures the page itself without Screen Recording permission. The player controls speaker output. Hooks play the page's main
  video once frames arrive, report its position each second, stop at its end, warn when it stalls, and mute and pause
  the page before capture ends (otherwise its sound returns to the speakers).
- **Sound of a link recording.** The player owns one switch, `silent` (`LinkPlayer.setSilent`): it mutes the page
  and every pop-up with `webContents.setAudioMuted`, from the moment a link opens, re-applied each second by the
  player's own timer, and set again when a recording stops or a new link opens. The capture always takes the page's
  sound with local echo on, upstream of that mute, so the switch can be flipped mid-recording and the recording has
  the sound either way. The `link` live check measures it (`appIsPlayingSound`): silent → Listen is detected →
  Silent again with the player shown → silent after the stop.
- **Recording pill** (`src/main/hud.ts`, page `src/hud`, preload `src/preload/hud.ts`, state `src/shared/hud.ts`): a
  frameless, never-focused, always-on-top window for link and window recordings (not whole screens). It gets a
  `HudState` and sends one of `HUD_ACTIONS`; main checks the sender and the action. `RecordingState.surface` says
  what is in the picture, `RecordingState.silent` the player's switch.
- **Background work** (`src/main/background.ts`): while a recording or processing runs, the computer doesn't sleep,
  closing the last window keeps the app in the menu bar or tray, quitting asks first, and notifications say when a
  recording stopped by itself or processing finished. Events go to the app's own window only, never to player pages.

- Processing always runs in a child process (`src/main/processing.ts`: `dist/cli.cjs` in an Electron utility process,
  so the app binary never has to run as plain Node and the runAsNode fuse stays off), so a crash or cancel there never
  takes down the UI. Cancel sends SIGTERM; the pipeline aborts at the next wait and keeps every finished stage; after
  8 s the child is killed. A run counts as finished only when it exited 0 and printed its result line.
- Rebuilding one workflow's automation brief (Workflow → Automation → Refresh) also runs in a child process:
  `visuallearner automate <slug> --json`. Both children get the stored API keys as a message from the app
  (`--keys-from-app`; from a terminal, JSON on stdin, read by `readStoredKeys`), never in their environment. A utility
  process doesn't end by itself, so the CLI exits once its output is flushed.
- **Security boundaries** (see [SECURITY.md](../SECURITY.md)): only the hidden recorder window gets media permissions
  in the app's session; no web views; the link player runs on its own partition with every permission refused; stored
  API keys reach only the processing child (`childEnv` / `withoutStoredKeys` strip them for `claude`, `codex`,
  `ffmpeg`); every engine request passes `withAudit` (`src/core/llm/audit.ts`), which masks credentials and logs it to
  `sent.jsonl`; MCP answers and exported Markdown pass through `neutralize`, which also masks credentials.
- **Recording details.** The Record screens defer optional metadata. The recording detail editor saves title, context and project together. It checks for intervening edits and active capture or processing before writing. A project move retains the existing merge behavior.
- **Library maps.** The desktop and preview share `src/shared/workflow-preview.ts`. The thumbnail adds only node kinds and numeric connections to the in-memory workflow summary. The renderer lays out nearby cards with Dagre. Above 24 nodes or 40 edges, cards keep the text summary and open the same full workflow. Confirmed steps drop out of the low-confidence count. The grid or list preference stays in renderer storage.
- **Library search.** The main process builds a catalog from the selected library when the palette opens. The preview maps its fixtures through the same index builder. The renderer ranks results and actions locally with `src/core/search.ts`. Typed hash routes identify individual steps, facts, questions and notes.
- **Inbox.** `src/core/inbox.ts` projects the local workflows, their answer cards and active project facts into counted groups with typed destinations. The CLI summary and notification share the same projection with the Library, sidebar and tray. Questions with assumptions occupy one card. Draft facts with flags belong to the flagged group.
- **Project learning.** `src/core/project-learning.ts` extracts local text passages and builds the step index from the existing graph structure. Step links use workflow slug, version and node ID. Project membership includes every source recording. `learning-store.ts` serializes submissions and reviews with the shared project lock. The local `learning-inbox.json` holds pending reports. Accepting a report writes the draft before removing the proposal. A retry after interruption reuses equivalent wording at the same scope. Imported drafts require individual review. The step inspector, linked folder guide and focused MCP lookup use approved statements. The local verification note stays on the fact source.
- **Guided review.** The workflow and project review dialogs share `src/renderer/components/card-flow.tsx` with Answer. `src/core/guided-review.ts` orders pending items. Step confirmation, workflow approval and fact review keep their existing data models. A local `review-baseline.json` captures the last approved wording when a new take replaces it, so the reviewer can examine changes. The local renderer reads frame, quote, source and timestamp information from the library. Desktop and CLI writes for one workflow serialize around publication. A background result must still match its source revision before it is written. Agent folders and MCP serve only current briefs for approved workflows.
- **Assumptions.** A gap (brief or dry run), an unclear step of the dry run, and an owner question can each carry
  `assumption` + `confidence` (0–1): what the asker goes on until someone answers. `src/core/understanding.ts` turns a
  workflow, its automation and its questions into one view — per step ready / assumed / needs-you / unknown, the
  assumptions (shakiest first), the open questions (blocking first), the answers with who gave them — which the
  Automation tab, the graph badges, the answer flow and a project's Automation tab all read. Confidence is shown in
  three bands (`confidenceBand`). An answer is knowledge on its step with the answerer's name; a brief that matched
  the workflow moves on with its version when an answer is the only change.
- **Ask** (`src/core/ask.ts`, `asks.ts`): `visuallearner ask <project>` (the app runs it in the processing child)
  ranks the project's facts, steps and answered questions locally, sends the question with the best matches to the
  reasoning engine through `withAudit` (log: `projects/<slug>/sent.jsonl`), keeps the answer with its citations in
  `asks.jsonl`, and turns what the owner then supplies into an approved fact (`addOwnerFact`).
- **Project folders** (`src/core/export/agent-folder.ts`, `src/core/agent-folders.ts`): a project's approved
  workflows and knowledge written into linked code folders as skills (`.claude/skills`, `.agents/skills`), after
  every approval and answer (`LibraryService.syncLinked`). Allow-listed files only, a marker with no paths or times,
  no symlink is written through, and only paths this installation wrote (`agent-folders.json`) are ever removed.
- **Stage cache keys** (`cachedStage`): a stage reruns when its inputs change, and so does everything after it. A
  stage rerun with `--fresh` (which also skips the response cache) that answers differently bumps its `rev` in
  `stages.json`, which changes the key later stages see, so they rerun too; the same answer leaves them cached.
- **Question review** (`core/question-review.ts`, `main/question-review.ts`). Lrny matches approved facts only in a common source project. A one-question check rebuilds the local preview and verifies its route and evidence before dispatch. Nearby cues stay together. The reply must quote a complete sentence or the entire passage. The separate [question export](../src/core/export/question-pack.ts) accepts only approved workflows and selected evidence.
- **Quiet endings** (`recorder/activity.ts`, `shared/capture-idle.ts`). The recorder checks captured audio and a small picture sample locally. It reports activity states to the main process. Loss of monitoring, a paused player or an absent initial signal cannot trigger an automatic stop. The transcript end is a separate playback hint.
- **Retry checkpoints** (`pipeline/resume.ts`, `pipeline/write-tasks.ts`). Session summaries persist the active stage, item counts, frame budget, elapsed processing time and cumulative usage. A second interruption during cache validation preserves the previous checkpoint. New stage entries store a SHA-256 checksum of the serialized result. Older entries remain readable. During recovery the worker checks completed stages and validates individual workflow drafts in the existing response cache before dispatch. A changed dependency or missing draft can require explicit reprocessing. The current engine routing and local-only checks still apply. The first extraction failure stops new requests and cancels sibling calls before the failure is published.
- **Window audio** (`src/main/app-audio.ts`): for a window recording with system audio on macOS 14.2+, a CoreAudio
  process tap on the window's app feeds the right channel. Neither the main process nor the hidden recorder requests system loopback for isolated app audio. Missing or disconnected inputs stop capture.
- **Saved media** (`src/core/media/inspect.ts`). Capture uses ordered, acknowledged writes with a 16 MiB backlog limit. Finalization and recovery decode a frame and sample the opening audio. Legacy metadata cannot suppress transcription. Reprocessing refreshes outdated stage keys.
- **Resource limits**. New processing work waits in FIFO order during recording. One processing worker runs at a time and checks its destination again before launch. The active worker can finish while recording. Recording channel passes run sequentially by default.
- **Local diagnostics**. The desktop process records a bounded set of validated metrics and lifecycle events. See [data scope and retention](../SECURITY.md#local-diagnostics).
- The packaged binary dispatches `--cli <args>` before normal window, tray or single-instance setup. It calls the same command implementation as the Node CLI. Settings opens a native folder chooser and writes a small launcher which forwards argument boundaries and the exit code.
- The packaged app doubles as the MCP server (`Lrny --mcp-stdio`); in a dev checkout it is
  `node dist/cli.cjs mcp`.

## Engine status in Settings

Engine discovery returns one row per provider, preferring the reasoning role when two roles select the same provider. The renderer matches the connection details before displaying a discovery result on a role card. Each role can run its own text check. A per-role result belongs to its saved configuration and current credential revision. Settings writes run in order, and a failed write prevents test dispatch. Desktop and preview share the rules for skipping discovery when an unused cloud endpoint or local-only mode applies.

## Delivery to existing agent projects

Linked workspaces receive the project-specific skill roots chosen by the user. The workspace writer regenerates the graph and references from the approved workflow, checks all declared sources and evidence references, scopes linked citations to current recording assignments and records managed contents so later syncs can preserve local edits. Meeting handoffs use a distinct immutable snapshot and a destination-bound preview. The hosted project export collects approved knowledge, workflows and verified meeting snapshots in one Markdown file. Its preview is checked again when saving. All three surfaces use local files. The receiving application's workspace and model control subsequent access. [Agent compatibility and data handling](AGENT_COMPATIBILITY.md)

[Workspace starter prompts](../src/shared/project-scope.ts) group successful copies by agent destination. The project view receives a completion event after background sync. Before copying, the [main process](../src/core/agent-folders.ts) checks the current link, last sync, approval, source membership and selected bundle receipts. It compares any included knowledge with the current project using the original sync time for age labels. These are local consistency checks. They cannot establish which files a third-party client will use or prevent a change after copying.

## Source layout

| Path | What lives there |
| --- | --- |
| `src/core/schemas.ts` | zod schemas for every file format and model answer; shared types. |
| `src/core/constants.ts` | zod-free constants (schema ids, stage names, evidence weights) so the renderer bundle stays small. |
| `src/core/graph.ts` | graph validation, repair, immediate post-dominators, nested step structure, confidence. |
| `src/core/library.ts`, `paths.ts`, `settings.ts`, `import.ts`, `timeline.ts` | the plain-folder library, settings, imports, timeline rebasing and crash recovery. |
| `src/core/media/` | FFmpeg (verified LGPL executable), prepare/remux, the 2 fps region scan, keyframe selection (pure), frame rendering. |
| `src/core/asr/` | VTT/SRT parsing, verified and resumable speech downloads, Silero segmentation, Parakeet, Cohere ONNX, optional local speaker separation, and audited loopback transcription. |
| `src/core/llm/` | `LLMProvider` + Claude Code, Codex, Anthropic, OpenAI-compatible, hand-off and fake providers; portable schemas; response cache; binary discovery; `destination.ts` (where each engine sends data, in words) and `audit.ts` (the per-recording `sent.jsonl` log of every request sent). |
| `src/core/secrets.ts`, `util/env.ts` | credential masking for prompts and every file written for agents; stored API keys stripped from every program Lrny starts. |
| `src/core/pipeline/` | the 14 stages: `run.ts` (orchestration + stage cache), `perceive`, `evidence`, `segment`, `notes`, `extract` (+ verify), `assemble`, `automate` (brief + dry run), `reconcile` (project knowledge), `merge`, `prompts`. |
| `src/core/export/` | `SKILL.md`, Mermaid, references, pack writing, `AUTOMATION.md` (`automation.ts`), `KNOWLEDGE.md` / `notes.md` (`project.ts`), installs with markers, `INDEX.md` / `library.json` / router skill, sanitising. |
| `src/core/review.ts` | pure review edits shared by renderer, main and tests. |
| `src/core/knowledge.ts` | pure project-knowledge logic shared with the renderer: notes → items, applying a reconcile, fact review, stale / counts / search. |
| `src/core/ready.ts` | what a finished recording left for the person (the notification and the CLI's last line). |
| `src/core/projects.ts`, `questions.ts` | projects on disk (`project.json` + `KNOWLEDGE.md`); owner questions as an append-only `questions.jsonl` per pack. |
| `src/core/understanding.ts` | pure, shared with the renderer: what is known, assumed and needed for a workflow or a project; confidence bands. |
| `src/core/ask.ts`, `asks.ts` | Ask: local ranking of a project's sources, the prompt and answer schema; the `asks.jsonl` log and owner-supplied facts. |
| `src/core/agent-folders.ts`, `export/agent-folder.ts` | linked code folders: what is written there and how carefully; the links file. |
| `src/core/export/knowledge-pack.ts`, `adr.ts` | one-file Markdown export of a project; approved decisions as ADR files. |
| `src/hud/`, `src/shared/hud.ts` | the recording pill's page and its state / action types. |
| `src/cli/main.ts` | the `visuallearner` CLI. |
| `src/mcp/` | the MCP server. |
| `src/main/` | Electron main: `index.ts`, `recording.ts` (capture plans), `link-player.ts` + `link-recording.ts`, `background.ts`, `processing.ts`, `library-service.ts`, `engines.ts`, `keychain.ts`, `permissions.ts`, `selfcheck.ts`, `input-session.ts`, `capture/` (uiohook, get-windows, macOS AX and Windows UIA via koffi on worker threads under a time budget — all behind small interfaces with in-memory fakes). |
| `src/preload/` | `index.ts` (window.vl, typed by `src/shared/api.ts`) and `recorder.ts`. |
| `src/recorder/` | the hidden recorder page: getDisplayMedia (+ microphone → stereo track for a screen; the page's sound as is for a link) → MediaRecorder. |
| `src/main/livecheck/`, `scripts/live/` | development-only live checks of real capture (`capture`, `meeting`, `link`); excluded from packages. |
| `src/renderer/` | the UI; `mock-api.ts` backs `npm run preview` in a plain browser. |
| `scripts/` | `build.ts` (esbuild), `preview.ts`, `score.ts`, `stress.ts` (synthetic import-mode stress video), `scale-fixture.ts` (long recording for the scale run), `fixture/` (ground-truth meeting generator + scorer). |
| `test/` | `node --test test/*.test.ts` — unit tests for every pure module, fakes for AX/UIA, uiohook and the CLIs. |

`src/core` is pure TypeScript shared by the CLI, the MCP server and the app. Code uses erasable-only TypeScript with
`.ts` import extensions, so tests run directly on Node 24 without a build; `tsc --noEmit` only type-checks.

## Bundles (scripts/build.ts)

| Entry | Output | Format |
| --- | --- | --- |
| `src/main/index.ts` | `dist/main.cjs` | CJS, Node; natives external |
| `src/cli/main.ts` | `dist/cli.cjs` | CJS, Node |
| `src/preload/index.ts`, `src/preload/recorder.ts` | `dist/preload.cjs`, `dist/preload-recorder.cjs` | CJS, sandboxed |
| `src/renderer/main.tsx` | `dist/renderer/` | ESM |
| `src/recorder/recorder.ts` | `dist/recorder/` | ESM |
| `src/preload/hud.ts`, `src/hud/hud.ts` | `dist/preload-hud.cjs`, `dist/hud/` | CJS sandboxed, ESM |
| `scripts/fixture/run.ts` | `dist/fixture.cjs` | CJS (run with Electron) |

In CJS bundles `import.meta.url` is empty, so `define` replaces it with a variable a banner sets to
`pathToFileURL(__filename).href` (not in the sandboxed preloads). Native modules load through
`src/core/util/native.ts` (`typeof require === 'function' ? require : createRequire(import.meta.url)`).

## Data on disk

```
~/Documents/VisualLearner/                 (the library; $VL_LIBRARY or --library)
  recordings/<id>/
    session.json (source: live | import | link; project)  recording.webm  timeline.jsonl  timeline.raw.jsonl
    [transcript.vtt]  notes.json  notes.md  sent.jsonl (every request sent to an engine)
    .vl/  stages.json  <stage>.json  media.mkv (seekable remux)  scan.bin  frames/  llm-cache/  run.json
  workflows/<slug>/
    SKILL.md  workflow.json  workflow.mmd  references/  frames/<recordingId>/<frameId>.jpg
    AUTOMATION.md  automation.json  questions.jsonl
  projects/<slug>/
    project.json  KNOWLEDGE.md  asks.jsonl  sent.jsonl (what Ask sent)  agent-folders.json (linked code folders)
  skills/using-recorded-workflows/SKILL.md
  INDEX.md  library.json
~/Library/Application Support/VisualLearner/   (%APPDATA%\VisualLearner on Windows; $VL_DATA)
  settings.json  keys.json (safeStorage-encrypted)  models/<speech model>/
  Partitions/links/  (the player's sign-ins; Settings → Privacy & data clears it)
```

## Packaging

`electron-builder.yml` packages `dist/` plus the native modules, which are unpacked from the asar
(`uiohook-napi`, `koffi` + `@koromix/*`, `get-windows`, `sherpa-onnx-*`). It reuses
`node_modules/electron/dist` instead of downloading Electron, and the architecture follows the build machine.
macOS: minimum 14.0, hardened runtime with `build/entitlements.mac.plist` (JIT, unsigned executable memory, library
validation off for the native addons, audio input), ready for Developer ID signing and notarisation through the usual
`CSC_*` / `APPLE_*` variables. Electron fuses are set at package time, which rewrites the Electron binary, so every
macOS build must be signed: `npm run dist:mac:local` signs ad hoc (identity `-`) for the building Mac; a build left
unsigned is killed by macOS on launch. Windows: NSIS, built on Windows (needs `@koromix/koffi-win32-x64` and the Windows
`sherpa-onnx` binaries). The build stages a digest-verified FFmpeg executable for the host platform with matching source and notices. The packaging hook (`scripts/verify-package.mjs`) then reads every compiled file in the package and stops if one carries GPL speech code or a GPL or non-free FFmpeg (`scripts/native-licenses.ts`).

Speech processing runs in the processing child. The two Cohere exports have different decoder cache conventions. The binding in `asr/ort.ts` uses the append-only OrtApi v22 C table via the existing Koffi and sherpa-onnx libraries. Recognizer inputs and results are copied across the native boundary. Each clip releases its tensors and a completed pass closes the sessions. Pinned Whisperian data and models are installed with their Apache-2.0 license and notices. The app never runs repository scripts.

An optional speaker pass uses pyannote segmentation and TitaNet Small embeddings from the [sherpa-onnx catalogs](https://huggingface.co/csukuangfj/speaker-embedding-models). One clustering pass covers up to two hours per shared track. Lrny cuts speech at turn boundaries before recognition, preserving unassigned speech and separate microphone attribution. The transcript model field records the speaker pass and the review distinguishes estimates from imported names. The speech cache includes the selected model, server settings when applicable, speaker model availability and count. Custom servers are selected only in trusted app settings, rechecked per clip and blocked in local-only mode.

Service identification spans extraction, review, and consumption. `src/core/pipeline/assemble.ts` resolves cited native click and frame evidence into desktop app names and HTTP(S) origins. The model proposes the service, demonstrated tool, component, scope and operations separately. `src/core/service-access.ts` normalizes requirements and compares them with a receiving client's current inventory. A matched tool requires compatible identity, component, scope and operation. A missing component or scope requires an explicit binding to the step. Conflicting interpretations across recordings remain unresolved until reviewed. The same model supplies the Automation view, linked project service index, installed manifest, hosted Markdown and MCP. Checks run without requesting additional OS permissions or opening a service connection.

First-run intake and meeting review use the existing local APIs. The renderer groups one-time actions in the private meeting and displays adjacent transcript passages without modifying citation indices. The project fact inspector in `src/renderer/views/fact-evidence.tsx` uses the local recording reader when opened. It checks the current project assignment and presents available media at the saved source time. Guided review uses the same evidence component. The library protocol authorizes the resolved path before serving local video. A byte-range response lets the desktop player seek directly to the cited moment.
