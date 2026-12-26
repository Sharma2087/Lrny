# Security and privacy

Lrny is local-first. It has **no server, no account, no analytics, no automatic crash uploads and no update
checks**. Your recordings, notes, workflows and knowledge are plain files on your computer. Nothing is sent to us. We
never receive any of it, and there is nothing to receive it with.

Processing requests go to the engines you choose. Opening an external link or downloading a model also uses the network. See the details below.

## What leaves your computer, and where it goes

| You choose | Screenshots, transcript and screen text go to | On whose account |
| --- | --- | --- |
| **Claude Code** | The cloud route explicitly configured in the app’s environment, such as Amazon Bedrock, Google Vertex AI or Microsoft Foundry. The app and request log name the route. | The selected cloud account |
| **Codex** | OpenAI, through the `codex` CLI already on your computer | Your eligible ChatGPT plan or API billing, according to the CLI’s authentication |
| **Anthropic API** | Anthropic's API (or the base URL you set) | Your API key |
| **OpenAI-compatible API** | The endpoint you set (OpenAI, NVIDIA NIM, …) | Your API key |
| **Local model** (Ollama, LM Studio, vLLM on `localhost`) | Nowhere: the model runs on your computer | — |
| **Hand-off folder** | Request files in a folder on your computer, answered by the agent you run there, which may send them to whatever AI it uses | That agent's |

What that provider does with requests is governed by your plan's terms with them (Anthropic, OpenAI), not by
Lrny. For anything sensitive, use a local model, and turn on **Settings → Privacy & data → Keep everything on
this computer**: it then refuses to use any engine that isn't local (the hand-off folder counts as not local, since
you can't know where its agent sends things), before anything is sent, and Settings stops checking or testing them.

**Ask** (a project's Ask tab, or `visuallearner ask`) sends the question, project title and description, and selected
project sources to the **reasoning** engine. Sources can include labelled drafts, workflow steps, owner answers,
speaker names and quoted evidence. Workflows must belong entirely to the project. After a recording moves, its
reviewed decisions can remain, but the next question omits its source quotes, speaker attribution and private
conflict details. Earlier local answers retain the citations saved at the time. Document and run drafts stay out of
Ask. Approving your own answer adds project knowledge that can sync to linked workspaces.
The tab names the destination before you send. The request goes
through the same gate as processing, is listed in `sent.jsonl` in the project's folder, and is refused under "Keep
everything on this computer" unless that engine is local. A project with nothing on file is not sent anywhere. The
app hands the question to its processing child in a file only your account can read, removed afterwards, never on a
command line.

Settings checks an engine only once you choose it for a role. For an API engine that check is itself a request (for
its list of models), so an API engine you haven't chosen is never contacted.

**Everything else Lrny reaches over the network:**

- **Custom speech server.** After an explicit selection, transcription sends 16 kHz mono WAV clips and a model ID to an unauthenticated loopback HTTP server. Lrny accepts only localhost (normalized to 127.0.0.1), 127.0.0.1 or [::1] with a port and a fixed transcription path. No DNS lookup, cookies, API keys, redirects, automatic retries, original filenames or project metadata are used. The server receives unmasked speech and may store or forward it. Lrny checks the saved server, model and local-only policy again before each clip. A run configuration alone cannot authorize this. Local-only mode blocks the custom speech server entirely. Already transmitted clips cannot be recalled. The audit records duration, destination, model and outcome without audio or returned text.
- **Speech model download.** Only when you click Download in Settings → Recording (or run
  `visuallearner models download`). The files come from `huggingface.co`, which hands them over from its own download
  servers (`*.hf.co`). Each file is pinned to a fixed revision and checked against a known hash before it is used, and
  a damaged or tampered file is deleted and fetched again. A download reveals a normal web request (including IP address and model choice), without recording content. Downloaded speech models run locally. The Cohere ONNX conversions use fixed graph and data files, with checksums on compressed and restored weights. No downloaded model code is executed. Missing models never trigger automatic downloads or cloud fallback.
- **Speaker separation** runs locally using pyannote segmentation and NVIDIA TitaNet Small via sherpa-onnx. The optional model download follows the same validation as transcription. The native engine groups voices within a single audio track, without matching names or saving voice embeddings. Numbered labels and timestamps persist as part of the transcript and can be included in downstream model requests. Imported captions keep their own labels. On macOS, the temporary decoded audio file is unlinked before writing. On Windows it is removed when the channel finishes.
- **Links you open.** The link player loads only the pages you paste, signed in with whatever account you use there. It refuses Claude and ChatGPT account pages, so those sign-ins are never kept in it.
- **That's all.** No analytics, automatic crash uploads or update checks. On Windows and Linux the spell checker is off,
  because Chromium would otherwise download its dictionaries from Google (macOS uses its own).

This list is enforced by a test: `test/network-surface.test.ts` fails if any code outside the reviewed files can reach
the network or start another program, if the speech model's address isn't `huggingface.co` at a pinned revision, or
if the app's own pages are allowed to connect anywhere.

**See it for yourself.** Every request sent to an engine is listed in `sent.jsonl` in that recording's folder: when
it was sent, what it was for, which engine and destination, how many screenshots and how many characters, and how many
attempts it took (a retry sends it again; a request that failed is listed too). Answers served from the local cache are
not sent again. A brief refreshed after its recordings were deleted logs to `sent.jsonl` in the workflow's folder. Every
request passes one gate (`src/core/llm/audit.ts`) that masks and logs it; a test fails if any code asks an engine
without it. The recording page shows the totals, and Settings → Privacy & data
shows where each engine sends data.

The **Test call** action in Settings sends a fixed text prompt to the selected engine. Its payload contains no audio, screenshots, transcripts or project files. Local-only mode checks the selected destination before dispatch. If the selected settings cannot be saved, the button reports **Test not run**.

## Recorded services and agent access

Required access records service requirements separately from runtime permissions. Its observed web identifiers contain an HTTP(S) origin, including a nondefault port. URL paths, user information, queries and fragments are omitted from this metadata. Desktop app names, internal hosts, component labels and reviewed scope names can identify internal infrastructure and are visible in the approved skill. The original recording and optional source-file exports retain their own data-handling rules.

The read-only `check_workflow_access` MCP tool compares an approved workflow revision with metadata supplied by the calling agent. It neither contacts the services nor reads credentials or persists the inventory. Its result depends on the accuracy and completeness of the host's inventory and scope confirmation. A receiving client must enforce its own permissions. An available write tool still requires approval for the intended target and change. Changes to an approved workflow's access requirements return it to draft before the new requirements can be published.

## Workflow question review

Project matching and searching a user-selected Markdown or text file run locally. The file is held in the current review. **Review evidence** prepares a local preview. **Check this question** sends the previewed text through the selected reasoning engine and the existing masking, local-only and audit controls. It can include a user-selected excerpt, step titles, cited text, nearby transcript cues and relevant current approved project facts. A changed destination or changed evidence requires a fresh preview. No image is included in this request. The request is recorded in the source recording’s `sent.jsonl`. Lrny accepts only a whole sentence or the complete displayed passage as a suggested quote. Check the original context for exceptions or later corrections.

**Ask project agent** writes a one-time folder after workflow approval and explicit folder selection. It includes selected questions, related titles, any assumptions and only individually selected screenshots. Images are unmasked. Pick a private destination and check indexing, version control and sync settings. This export is independent of automatic project folder sync. Lrny does not start an agent session or grant service access. User-pasted replies are suggestions, checked against the workflow version and open question IDs. Source claims need human verification. A saved answer can update an approved skill. A separately proposed project fact stays in draft until reviewed.

## Private meeting reviews

Opening a transcript review is a local operation. The app keeps its canonical transcript and private drafts in `.meeting-reviews/<id>/` inside the selected library. The meeting list can reopen them. Reading the passages around a citation stays on this computer and leaves the saved handoff unchanged. When a reviewer opens a project fact’s recording, the viewer checks that the recording still belongs to that project. The media file protocol and the agent file reader exclude that directory, including resolved links into it. These are local files under the operating system account. A person or process with filesystem access may still read them. Existing recordings, their processing settings and any previous exports retain their own permissions.

Speaker labels are opt-in for a new review. Names spoken in the actual words may still appear. **Find with model** sends batches of passage text and indexes to the chosen OpenAI-compatible reasoning endpoint. For a long meeting it can send candidate wording to the same endpoint to check for conflicting rules. The request excludes separate speaker fields, screenshots, the project library and the source filename. Local-only settings reject remote endpoints. Remote review requires HTTPS. OpenAI-compatible requests refuse redirects. A loopback server’s own upstream processing is controlled by whoever runs that server.

Requests use the existing masking and audit gate. Expand **Transcript and model activity** to inspect destinations and counts. Switching reasoning engines leaves the stored transcript unchanged. Analysis produces drafts. A preview token binds approval to the current review revision, project and rendered bytes. Project handoffs contain the approved wording, which the reviewer must check for identifying details.

Project handoffs live under `projects/<project>/handoffs/` and carry a private checksum of the approved file. Copying to a linked agent workspace writes one reviewed `SKILL.md` to the chosen agent root. Raw evidence, audit events and the approval checksum stay outside that copy. A different existing file or a linked path below the workspace is refused. These explicit copies are standalone snapshots. Removing a review or unlinking a folder does not recall them. The destination agent can send their contents according to its own settings.

Meeting review works with local files. Live meeting attendance, company identity and tenant-wide access control require separate integration. The import permission confirmation requires a user decision and is one part of a company's recording policy.

## What Lrny writes outside its own folders

Only where you point it, and only what a person approved:

- **Personal skill folders.** An approved workflow can be installed for Claude Code in `~/.claude/skills` or for Codex and compatible clients in `~/.agents/skills`. The legacy Codex-specific option keeps its previous location. Personal installs contain reviewed workflow material. Raw meeting files and screenshots stay out of these installs.
- **Code folders linked to a project.** A sync writes approved workflows specific to that project and approved knowledge into the selected skill roots. A workflow assembled from recordings in different projects is excluded. Workflow and fact wording can contain identifying information. The optional recording-evidence setting adds the specified transcript, timeline and cited screenshots to a linked workspace. The optional memory setting adds a managed block to the project's agent instruction file. Copying to a shared or versioned folder makes the material accessible to that folder’s readers. A receiving agent may send selected material to its provider under its own workspace policy.
- **Ownership and existing edits.** Sync and unlink verify managed contents before replacing or removing them. If a team edited a skill, or an older copy cannot be verified, preserve it under another name before re-syncing. Standalone meeting handoffs and earlier externally shared copies have separate lifetimes.
- **Hosted project files.** The local export contains reviewed project knowledge, workflows and confirmed meeting handoffs. The person can independently include assigned task owners and source attribution such as speakers, recording titles and quotes. Both switches start off. Review the exact preview before saving. Names that a reviewer wrote into approved instructions remain part of those instructions. Uploading the file into a ChatGPT or Claude project is a separate action in that product, governed by its audience, retention and admin settings.
- **Terminal command.** Settings → Agents & integrations writes `visuallearner` (Windows `visuallearner.cmd`) in the folder you select. It forwards arguments to this app’s `--cli` entry point. Installation preserves existing commands, shell profiles and PATH. Remove the launcher file to uninstall it.
- **Decision records** (`docs/adr` of a linked folder) and the **knowledge pack** (a file where you choose): only
  when you press the button. Decision records carry a marker; files without it are never touched.

## Local diagnostics

The desktop app keeps a rotating event log under `diagnostics/` in its application data folder. On macOS the existing profile lives at `~/Library/Application Support/VisualLearner`. On Windows it is under `%APPDATA%\\VisualLearner`. Two files hold up to 512 KiB each. Older entries are overwritten by size. The report includes at most the most recent 300 valid events from the past seven days, plus build details.

The log uses fixed categories and numeric fields. It can include timestamps, a build fingerprint, OS and runtime versions, core count, RAM and disk availability, aggregate system CPU use, Lrny process groups, power events, recording scope, saved chunks and audio checks, stage names, worker exit codes and recovery results. A job number connects events within a run. It does not contain names of other apps, file paths, recording IDs, URLs, screenshots, audio samples, transcripts, account details, raw exception text or memory dumps. It is separate from the engine audit log.

**Settings → Diagnostics → Preview report** shows exactly what the app can save. Lrny builds each report locally from validated fields. The save operation requires a matching preview and a new file. Nothing is uploaded.

- **Sanitized** is the default each time you open Diagnostics. It keeps the Lrny and runtime versions, packaging status, event order, job numbers, audio checks, failure categories, stages and recovery results. CPU, free disk, free memory and Lrny process usage appear in ranges. It omits timestamps, OS and processor details, total RAM, core count, the build hash, exact resource readings, recording sizes and durations, chunk counts and write times. This also applies to earlier launches in the report.
- **Detailed** is optional. Turn on **Include device details and exact times** to include the more precise local events. The fingerprint is a hash of the app’s main code bundle. It can distinguish software builds. Machine names, usernames, device serials, hardware IDs and network addresses are excluded from both options.
- **Before sharing**, check the entire preview. Even a sanitized report may reveal activity patterns. Follow your workplace policy and use a private channel. A report is separate from any operating system crash dump. Lrny does not sanitize external files or rewrite its local event history when you export. Do not attach raw system reports, logs, recordings or your library.

Resource samples can show when the computer was busy. They cannot identify a competing app or prove the cause of a crash.

## What stays on your computer

- The library (default `~/Documents/VisualLearner`): recordings, transcripts, notes, workflow packs, project
  knowledge, questions, and the local cache of model answers. It is plain folders: read it, back it up or delete it
  like any other files.
- Settings, the speech model and the link player's sign-ins live under `~/Library/Application Support/VisualLearner`
  (`%APPDATA%\VisualLearner` on Windows). Settings → Privacy & data signs the player out of every site. In packaged builds
  those sign-ins are encrypted at rest with the OS keychain.
- Library search reads recording and workflow descriptions, meeting notes, questions and project facts in the selected library. Search terms stay in memory. Matching results makes no engine request.
- The library is protected by your user account, like your other documents; it is not encrypted on its own. Use
  FileVault or BitLocker.

## Credentials

- **API keys** you enter are stored encrypted with the OS keychain (Electron `safeStorage`). They are handed only to
  Lrny's own processing step, through a pipe rather than its environment (which other programs on the computer
  can read). They are never written to logs or settings, and never passed to any other program: the `claude`, `codex`
  and `ffmpeg` processes get an environment without them.
- **Endpoint credentials** belong to the protocol provider and exact server origin (scheme, hostname and port). Earlier unscoped saved keys and the standard OpenAI or Anthropic environment keys apply only to their official API origin. Each custom origin has a separate credential, including loopback servers that require authentication. Hosted endpoints require HTTPS. API calls refuse redirects. The app sends only selected saved credentials to its own worker and removes those secrets before invoking external programs. The CLI also supports a dedicated environment variable explicitly assigned to a custom endpoint.
- The in-app **Policy notice** and **User guide** are available offline. Following a provider reference opens its public website. The separate, sandboxed PDF viewer has no app bridge and only forwards exact URLs from the provider source list to the default browser. [Provider policy review](docs/PROVIDER_POLICY.md)
- **Claude.ai and ChatGPT sign-ins are never read, stored or proxied.** The Codex CLI handles its own sign-in. Background Claude Code inference requires a supported cloud route and uses `--bare`, which excludes subscription OAuth and the Claude keychain. The direct Anthropic API engine uses the configured API key. Exported skills work in a person’s own Claude Code session under its normal account and workspace rules.

## What is recorded, and what never is

Record checks access before showing screen or window thumbnails. With screen access denied, the user chooses whether to open the system permission prompt. Starting a recording explains microphone or click-tracking access when the chosen capture options need it. Changing a saved recording’s title or context writes to the local session file. Filing a processed recording under another project can run the selected engines, and the editor shows their destination before the change is saved.

- **Keystrokes are never recorded.** Typing is stored only as a character count per burst; Option/AltGr characters
  count as typing, not shortcuts, so characters can't leak through "shortcuts".
- **Field text** (what a clicked field contains) is off unless you turn it on. Then only its first 200 characters are
  kept, and never from a password field.
- **Meetings** (system audio, a link or an import) need you to confirm that everyone agreed to be recorded, every
  time.
- **A window’s sound.** On macOS 14.2 and later, isolated audio covers the selected app, potentially including its other tabs. A missing tap stops capture. The app never substitutes system loopback. Whole-computer audio requires explicit selection. Silent app recording disables microphone and click tracking. Link recording captures one page.
- **Meeting inactivity** uses only tracks granted for the recording. The hidden recorder compares a 64 × 36 picture in memory and checks sound levels. It sends activity categories to the local app. The check saves no extra images or audio clips and calls no model. A long quiet ending can add its duration and whether Lrny stopped automatically to the local session metadata. The original recording includes the quiet time. The normal processing and engine settings still apply.
- **The link player** is a sandboxed window on its own browser profile. Pages get no microphone, camera, screen or
  other permission, and downloads and links into other apps are refused.

## Text from recordings is treated as untrusted

What people say and what screens show ends up in skills that agents read, so:

- **Credentials are masked.** API keys, tokens, private keys, passwords in URLs and `password=`-style values that
  appear on screen or in speech are replaced with `[secret removed]` before they reach a prompt, and again in every
  file Lrny writes for agents (`workflow.json` and `automation.json` included) and in every MCP answer. Screenshots themselves can't be masked; they go to the
  engine as images.
- **Executable syntax is neutralised.** Every `SKILL.md`, `AUTOMATION.md` and `KNOWLEDGE.md`, and every MCP answer,
  neutralises shell-injection and argument-substitution syntax (`` !`cmd` ``, `$ARGUMENTS`, `$1`, `${`).
- **People approve before agents rely on it.** Workflow approval is required before installation or access through MCP. Checking individual steps keeps a workflow in draft until the final approval. Changing a draft instruction resets its affected checks. An outdated automation brief stays in the review library until a current version can be shared. The local comparison file for a reprocessed draft stays in the library. Project
  facts reach agents only once approved: the MCP server has no way to ask for drafts, and a later recording that says
  more about an approved fact never changes it without sending it back for review. Every automation brief tells the agent to stop and ask a person before
  anything irreversible or outward-facing, and its suggested APIs and commands are marked as unverified.
- **The MCP server** runs locally over stdio. It serves only files inside the library (paths are resolved through
  symlinks, and anything leading outside is refused). Two tools can write. `report_gap` appends a question to one workflow’s `questions.jsonl`. `report_workflow_result` adds a proposal to that project’s `learning-inbox.json` after checking the approved workflow, version, step and project membership. It cannot approve a fact, modify a workflow or grant access. The inbox holds up to 100 pending reports. Keep client-side approval enabled for writes. Lrny cannot verify that the caller obtained consent or actually ran the procedure.
- **Treat imported evidence as untrusted.** Document selection and parsing run locally. Lrny stores the selected wording and a source label including the filename, heading if present and line number. After approval these can appear in exports and agent responses. Inspect them before approval. Automatic masking catches some secret formats and cannot identify all sensitive content. Run observations remain in the local inbox or project file and are omitted from agent references, MCP reads and Ask prompts. Protect the library and its backups. A process with filesystem access to the library could read these files directly.

## App hardening

`Lrny --cli` runs the bundled CLI with the privileges of your terminal user, without creating a window or tray. The packaged Electron RunAsNode fuse stays disabled. Terminal commands retain their existing approval and local-only checks. Saved desktop API keys remain in the app’s separate protected processing channel.

- Every window runs sandboxed with context isolation and no Node integration. The app's own pages have a strict
  Content-Security-Policy, and no web view can be attached.
- In the app's own session only the hidden recorder can use a microphone or capture a screen, and only for a
  recording you started. Nothing else gets any permission.
- Navigation away from the app's pages is blocked, and `https://` links open in your browser.
- The recording pill (the small always-on-top controls) is its own sandboxed page with its own bridge: it receives
  the recording's state and can send one of eight fixed actions (stop, keep recording, marker, silent, listen, show or hide the
  player, open the app). It gets no access to the library or the app's API, and is never the focused window.
- The link player is silent by its own switch (the page and its pop-ups are muted), not by the capture: nothing a
  page does, and no recording that ends early, puts it on your speakers. The development live check (the `link`
  scenario in `src/main/livecheck`) measures whether the app sends any sound to an output device while it records.
- Library files are served to the UI through a custom protocol confined to the library folder.
- Packaged builds set Electron fuses: no `NODE_OPTIONS`, no `--inspect`, asar integrity checked, app code only from
  the asar archive, and no running the app binary as plain Node (`runAsNode` off), so no other program can borrow its
  Screen Recording or Microphone access that way. Processing runs in an Electron utility process.

## Installing from source

- `npm install` downloads the exact versions in `package-lock.json` from the npm registry. Some of them fetch a
  prebuilt binary while installing, including Electron, native modules and a test-only fixture encoder. The first desktop build fetches a checksum-pinned LGPL media tool from the mt-mograph/ffmpeg-lgpl release on GitHub. Windows also needs a pinned MSYS2 zlib DLL. Packaging fetches the matching FFmpeg source. Subsequent builds can reuse the verified local cache. Installed apps never fetch these build artifacts.
- `npm run check` type-checks and runs every test, including the network-surface test above.
- `npm audit` currently reports advisories in the install tooling of `get-windows` (`node-pre-gyp` and the
  `node-gyp` / `tar` packages under it), which fetches or builds that module's binary during `npm install`. While
  running, the app uses `node-pre-gyp` only on Windows, to find that binary's path; it never downloads or unpacks
  anything with it.

## Check it yourself

- Read `sent.jsonl` in any recording's folder, or open the recording and expand **Sent to engines**.
- **Settings → Privacy & data** shows where each engine sends data, and the only other network use.
- Watch the app's connections with a network monitor (Little Snitch, LuLu, or Windows Firewall logging). Expect the
  engine you chose (or nothing, with a local model), `huggingface.co` and `*.hf.co` when you download the speech model,
  and the sites you open in the link player.
- With **Keep everything on this computer** on and a local model, processing needs no network at all once the
  speech model is downloaded. If anything breaks with the network unplugged, that's a bug: please report it.

## Honest limits

- Cloud engines see the screenshots and transcripts of what you record. Don't record what you wouldn't send to that
  provider, or use a local model.
- `claude` and `codex` are your own tools, with their own network use and terms. Lrny runs them read-only
  (`--tools ""`, `-s read-only`) for answers only. Claude Code runs without your settings files, hooks, plugins and MCP
  servers (`--setting-sources ""`, `--strict-mcp-config`); routing you set in its environment (Bedrock, Vertex AI,
  Foundry) is kept, routing set only in its settings file is not. If that environment points a route at another
  endpoint, such as a company gateway, Lrny names that endpoint’s host as the destination instead of the cloud.
  Codex runs without your `config.toml` (`--ignore-user-config`). Its sign-in still comes from your Codex home, and
  a `CODEX_API_KEY` set in the environment is passed to it.
- Keeping a recorded *window's* app off your speakers (macOS 14.2+) uses a system audio tap and has not been
  verified with real meeting apps yet; the link player's silence has (it is measured by the live check).
- An assumption shown with a workflow is the engine's own estimate of what it would do without an answer, and its
  confidence is the engine's too: it is labelled as unconfirmed everywhere, including in the files agents read,
  until a person confirms or corrects it.
- Masking catches well-known credential formats, not every secret. A secret shown on screen can still appear in a
  screenshot.
- Builds from source carry no developer signature: `npm run dist:mac:local` signs the app ad hoc, which macOS
  accepts on the Mac that built it. Check the source, run `npm run check`, and build it yourself if you prefer.

## Reporting a vulnerability

On GitHub, use **Security → Report a vulnerability** if available. Otherwise contact the repository owner through a private channel listed on their profile. If you cannot find one, request a private contact without including vulnerability details. Keep exploit details, credentials and user data out of public issues.

## Teleprompter

The script stays in memory in the editor and reader. Opening it does not start capture or call an engine. The desktop reader has an in-memory browser session, a local page that cannot connect to the network and a narrow preload that receives script and navigation updates and can request a change of window position. The app saves only the placement choice, display identifier and desktop window geometry in its window preference file. Camera placement uses display information and does not access the webcam. The optional meeting shortcut registers one fixed combination while the reader is open and releases it on close. It receives no stream of keys. On supported systems the reader requests capture exclusion. Some macOS sharing tools can still capture it when sharing a display. Share the presentation window to keep notes out of the picture. [Electron capture protection](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)
