# Lrny technical reference

[Overview](../README.md) · [Illustrated guide](Lrny-User-Guide.pdf) · [Privacy and security](../SECURITY.md) · [License](../LICENSE)

## Install from source

Lrny is available under the [MIT License](../LICENSE), including for [commercial use](../COMMERCIAL.md). Before distributing a build, review [third-party notices](../THIRD_PARTY.md).

You need macOS 14+ or Windows 10+, [Node.js 24](https://nodejs.org) or later, and one engine. The engine can be the
Codex CLI or cloud-configured Claude Code CLI you already use, an Anthropic or OpenAI-compatible API key, or a local model through
Ollama or LM Studio.

```bash
npm ci
npm run build
npm run check            # type-check and run the unit tests (some checks use loopback or optional models)
```

On macOS, use a standalone **Lrny.app** for daily recording. Launch the same copy from Applications in Finder. The development command below launches **Electron**, which macOS can list separately. A permission granted to a different copy or a previous ad hoc build may need to be granted again.

```bash
open -a "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD"
```

On Windows: `npx electron .`. Then open **Settings → Engines** and pick the engine. Check the destination, then choose **Test call** for each role.

UI work without Electron: `npm run preview` serves the renderer against a mock API at http://localhost:5180.

**Build a standalone app** for your own Mac, without an Apple developer account: `npm run dist:mac:local` writes
`release/mac-<arch>/Lrny.app`, signed ad hoc for this Mac. Move it to Applications. On Windows,
`npm run dist:win` builds an installer.

### Record a task

Choose a screen or window and press **Start recording**. Use **Add details** to supply a title, context or project. You can also open the saved recording and choose **Edit details** after processing finishes. Changing the title or context saves locally. Filing a processed recording under a new project starts processing for that project and puts its new facts in review. The editor shows the configured processing destination before you save a project move.

**Check the destination.** Use **Change** in Record or Import, or **Change engine** in Project → Ask. The back link above Settings returns to your task. Setup details and unsent questions stay in memory during this detour. Leaving the task or closing the app clears that draft. Confirm consent again after returning. If a save fails, retry it or explicitly discard unsaved changes.

**Import a video.** Choose an MP4, MOV, WebM, MKV or M4V file. Add matching VTT or SRT captions if available. Open **Add details** to set a title, context or project. Check **Before you import** for the processing destination. If the captions are missing or unreadable, Lrny tries to transcribe the audio. A custom speech server can receive unmasked audio for this step. Choose **Review a transcript** for a transcript alone. You can cancel that dialog without losing the video form.

### Permissions (macOS)

- **Screen Recording** lets the source picker show your screens and windows. Grant access from Record when you want to choose a source. Follow the macOS relaunch instruction if it appears.
- **Microphone** allows narration. macOS can also require input permission for the virtual device carrying one app’s sound. **Record silently** excludes the physical microphone and disables click tracking.
- **Screen & System Audio Recording** allows capturing a selected app’s audio on macOS 14.2 or later. If it is unavailable or the tap cannot open, Lrny never substitutes all computer audio. Choose **Link** for a single page. A browser app can include multiple windows or tabs.
- **Include all computer audio** is a separate choice for a full screen or platforms without app isolation. Audio from other applications and notifications can be included.
- **Accessibility** — for click tracking and reading the clicked control's label.

Click tracking starts off for new profiles. Use it when the procedure depends on specific controls. Existing preferences are preserved. Windows may restrict devices by policy. Link recordings need none of these capture permissions.

If the app can’t open the library, check **Settings → Library & storage**. Choose a writable folder, or grant the same app access to the current folder in Privacy & Security. Changing libraries does not move old recordings. Return to the original folder to see them again.

### Recording a link in the background

Keep **Record silently** on to capture only the page without hearing it. Open **Playback options** to choose whether to hide the player, rewind and stop at the end. For live streams, you can [enable an idle stop](#when-a-meeting-goes-quiet).

After editing the address, choose **Open** to load it or **use the open page** to restore the current address. Check the player and confirm consent. Lrny checks that the URL still matches before capturing the page.

Record → **Link**: paste a link (a Teams/Stream/SharePoint, Zoom or Google Drive recording, a training video, a web
meeting) and it opens in the player, a separate sandboxed browser window with its own remembered sign-ins. Sign in or
find the video there, then **Start recording**. Lrny records only that page's own picture and sound, straight
from the page rather than the screen. The player is **silent from the moment a link opens**: the page's sound goes to
the recording only, so you can play other audio or join a call meanwhile and none of it gets in. Silence is the
player's own switch, not a side effect of recording: it covers the page and every pop-up it opens, is re-applied every
second, and goes back on when a recording stops or a new link opens. During capture, **Listen in** plays the page on your speakers. **Mute playback** silences it again.
The floating controls call these **Listen** and **Silent**. Both keep recording the page’s sound. With
the player hidden, it keeps playing and recording out of sight; it stops when the video ends (if it has a set length)
and the saved media is checked. Pages get no microphone, camera
or other permission; downloads and links into other apps are refused with a note. Settings → Privacy & data signs the player
out of every site. Some sites refuse to sign in inside an embedded browser; for those, download the recording and import it.

**Recording controls.** While a link or a single window is recorded, a small pill stays above your other windows:
the time, for a link the video position and the Silent / Listen switch and Show player, Marker and Stop. It never
takes the keyboard from the app you're in, isn't shown for a whole-screen recording (it would be in the picture), and
Settings → Recording turns it off. A supported Mac window can use **Record silently** for playback. This mutes the selected app while recording, including other audio in that app. Leave it off for a live call you need to hear.

### When a meeting goes quiet

A window can stay open after everyone leaves. On a live link or a screen or window with app or computer audio, Lrny checks the recorded audio channels and a small local copy of the picture. A still slide with someone talking, a silent demonstration with changing screens and short breaks can all continue. The check uses the captured sound even when **Record silently** is on.

- By default, after 20 minutes with no detected sound and no significant picture changes, Lrny asks **Is the meeting over?** and continues recording. Choose **Stop recording** to finish.
- To leave a recording unattended, turn on **Auto-stop when idle** before starting. Once sound has been detected, the same 20-minute check starts a one-minute countdown. New sound, visible changes or a marker cancel the countdown. **Keep recording** in Record or the menu bar, or **Keep** in the floating controls, disables automatic stopping for the rest of that recording.
- A missing signal from the beginning, gaps in monitoring or an explicit playback pause can prevent an automatic stop. Background sound, microphone noise and moving tiles can keep the recording active. If the app says **Auto-stop paused**, check the source and stop manually when finished. For a video of known length use **Stop when the video ends**.
- The entire captured file stays in the library, including quiet time. Local speech detection selects clips for recognition. A full scan still takes time. Lrny can skip repeated screenshots of a long, stationary ending after checking the video, transcript and tracked activity. A later screen change or click still counts.
- If a transcript ends at least 20 minutes before the video, open the recording and choose **Check ending**. This also works on older recordings with a saved timed transcript. Playback opens paused about five seconds before the last transcript line ends. Listen for missed words and check for visual steps. If playback is unavailable, open the original file from the recording folder. A transcript gap alone cannot establish whether the meeting ended or an audio input failed.

### Following processing in the Library

The clock beside the stage measures elapsed time in that stage. **Write the steps · 4/5 tasks** means four identified tasks have been drafted. **8/14 stages done · 63% overall** includes work within the current stage. This estimate gives each stage equal weight. It can hold steady while an engine works on a single task. Open the row for individual stages, warnings and retry options. A queued job is waiting for active recording or an earlier job to finish.

### Resuming after a timeout

1. Open the recording in **Library → Recordings**. The message shows the last stage and how many tasks were saved. **Write the steps** drafts instructions from recorded evidence. A timeout here means the model request did not finish in time. It does not establish a permission problem in the app shown in the recording.
2. Choose **Resume**. A **cached** stage used a saved result. **3 reused · Writing “Report release”** means that three drafts were recovered and one remains. Later stages, including **Check against the evidence**, may still need model calls.
3. If an input changed or a saved result is missing or damaged, Lrny can pause before repeating work. Restore the earlier settings and choose **Resume**, or select **Reprocess changes** to allow affected stages to run again. Check the destination first. Reprocessing can send screenshots or transcripts to the selected engine and consume more tokens.

If you cancel while Lrny is still checking earlier stages, the previous checkpoint remains available. New stage results include a content checksum. Older recordings without a checksum still use input and stage checks.

Open the recording and expand **Processing stages** to check progress. Under **Recording details**, **Run summary** adds the processing time and reported tokens across attempts. **Model responses** counts completed, uncached results. **Sent to engines** counts requests, including retries and failures. A timed-out request can still incur provider charges even when no usage was returned. Waiting between attempts adds no processing time. Choosing **Process again** after success begins a separate run.

Codex workflow drafting stops after five minutes without CLI output, or after twenty minutes overall per request. A slow model can be silent while working. Lrny waits for you to resume that task. It keeps completed results in the recording’s local `.vl` folder. Keep the folder with the recording. A higher frame budget applies to new jobs. Lowering it may require a new frame selection. Older runs may lack partial counts, but Lrny checks for matching responses when available.

### Recording health and recovery

1. **Start recording** opens the selected source. The timer changes from starting to recording when the first chunk has been written. **Sound detected** tracks the selected source, or your microphone when it is the only input. **Quiet** means no recent signal. If someone is speaking, check playback and the selected source immediately.
2. **Stop recording** finishes pending writes and checks a decoded frame, audio track and up to 30 seconds of opening sound. A quiet opening can still be followed by speech. A signal does not prove that words were intelligible throughout.
3. **Process** uses the engines shown with the recording. If speech setup is missing, choose **Download** and process when it finishes. Processing without a model can omit spoken instructions. With valid imported captions, no speech model is needed. New processing jobs wait for active recording and earlier jobs. A job already underway can keep running.
4. **After an interruption**, reopen Lrny. It checks the surviving file and keeps the original. Open the recording to see whether it has sound, then check the ending. On an older recording that incorrectly reported no audio, choose **Retry transcription** after setting up speech. Lrny rechecks the saved media, replaces obsolete cached results and processes with the displayed destination. If audio was never recorded, use matching captions or the original source.
5. **For support**, use [the sanitized report](#sharing-a-diagnostic-report). An unexpected exit can leave evidence of the last stage without establishing the cause.

### Sharing a diagnostic report

1. Reopen Lrny after a crash. Go to **Settings → Diagnostics** or choose **Review diagnostics** on the affected recording.
2. Leave **Include device details and exact times** off and choose **Preview report**. Look for **Sanitized**. Read the JSON, including events from other work. It can contain up to 300 recent events from the last seven days. A job number groups events within one launch. After a restart the same number can refer to a different job.
3. For a recording problem, check the audio result and recovery status. For a processing problem, look for the failed stage and worker exit. A quiet opening does not rule out speech later in the file. A resource sample alone cannot establish the cause.
4. Choose **Save this report…** to create `Lrny-sanitized.json` locally. If sharing is allowed, send only the reviewed file privately with a short description of what went wrong. Lrny uploads nothing. Keep raw system crash reports, recordings and unfiltered logs private.

**What changes with the switch?** The sanitized report keeps app versions, event order, audio checks, failure categories and approximate resource usage. If support needs precise readings and policy allows, turn on **Include device details and exact times**. The detailed preview adds timestamps, hardware and OS information, a build hash, exact resource samples and recording statistics. It saves as `Lrny-detailed.json`. Turn the switch off to preview a sanitized copy again. This changes the export only. Existing files and local logs stay as they were. [See the full field list and limits](../SECURITY.md#local-diagnostics).

![A sanitized report after Lrny recovered a recording with sound.](guide/images/diagnostics.png)

### Which services does a workflow need?

Open **Workflow → Automation → Required access**. Expand a service to see the steps that use it, their components and the requested operations. Read, Change, Send and Run are separate. A recorded browser origin or desktop app identifies the interface the person used. The service behind it, a demonstrated tool and its account or environment can be reviewed under **Edit access** on the step. If a demo only shows a terminal, the service remains unknown until other evidence or a reviewer identifies it.

After approval, linked project skills carry a machine-readable `references/access.json` as well as instructions. A project knowledge skill indexes the services referenced by its approved, in-project workflows. When both skills sync to the same destination, the workflow names the project knowledge skill’s `SKILL.md`, which links to `references/KNOWLEDGE.md`. Check **Service access** against the numbered steps. Ask the agent to cite the rule it used and flag missing or disputed guidance before it acts. In **Project → Agents**, select the destination and skill under the linked folder. Check the relative file path, then choose **Copy starter prompt** and add your case in a new chat opened in that workspace. **Project knowledge only** asks about rules and owners. If a copy changed, use **Sync now** and check skipped files before trying again. The agent can check a selected branch against the tools in that session. With the optional Lrny MCP connection, `check_workflow_access` performs the comparison locally. For example, permission to read Gmail and Kubernetes logs can satisfy diagnosis while a deployment change still needs an authorized person or a separate connection. [Agent handoff and verification](AGENT_COMPATIBILITY.md)

### Projects, questions and automation briefs

- **Projects.** Create one in **Library → Projects**. Pick it when recording or importing, or file an existing recording from its page. Review new facts, confirmations and contradictions against their sources. Another demonstration of a known task can update the workflow. The project’s `KNOWLEDGE.md` holds approved facts.
- **Questions and assumptions:** a workflow's open questions come from its dry run, from agents (`report_gap`) and
  from reviewers. Each can carry what the asker **assumes until you answer**, with how sure it is (Likely / Unsure /
  A guess). Answer one in a sentence to add dated Q&A to that step. Review the updated workflow before publishing it. Replace any standalone copies that need the new answer.
- **What I know · what I assumed · what I need from you:** Workflow → Automation opens with where the workflow
  stands for an agent: steps that are clear, steps an agent would walk on an assumption, and steps that wait for you.
  The graph marks each step the same way. **Answer now** goes through everything open one card at a time:
  <kbd>Y</kbd> confirms an assumption as it stands, <kbd>N</kbd> lets you type what's right, <kbd>S</kbd> skips. Every
  answer is saved as you go. A project's **Automation** tab adds its workflows up and answers across all of them.
- **Automation:** below that, the brief and the dry run's verdict (ready / needs answers / not ready); after edits,
  **Write again** rebuilds it. A skipped step appears under **Not rehearsed**. Confirming the instruction during review does not fill that gap. Resolve disputed targets and repeat the dry run to check coverage. Saving an answer advances the workflow version. Recheck any affected draft steps. Each
  pack's `AUTOMATION.md` is linked from its `SKILL.md` and lists what is still assumed.
- **Ask a project question.** In **Project → Ask**, check the named reasoning engine before sending. It receives your question, the project title and description and up to 30 sources. These may include labelled recording drafts, steps, quotes and owner answers. Lrny looks for the current approved step alongside a lesson tied to that version. Unapproved document passages and run lessons stay out of Ask.
- **Check the answer.** Open the citations. A matching ID alone cannot establish that the statement is correct. If no citation matches, Ask withholds the proposed answer and leaves an open question. **Approve my answer** saves your own reply as approved project knowledge and triggers workspace sync. Verify delivery under **Agents**. Ask again for a fresh answer. Completed exchanges stay in the project's `asks.jsonl`.
- **Use approved knowledge in a code project.** Open the Lrny project’s **Agents** tab and link the existing workspace once. Open **Sync settings** and choose the destinations your agent reads. Check the sync result for drafts and skipped items. Open the workflow from that list to review it. Subsequent syncs write reviewed steps, decisions, the workflow graph and project knowledge into that folder. In your agent, open the same workspace, start a chat and paste the starter prompt. Personal skill installs use `~/.claude/skills` or `~/.agents/skills`. The old Codex-specific install target still points to its legacy directory.
- **Use a hosted project.** Export the project file from the Agents tab, inspect the exact Markdown, save it locally and add it to **Sources** in ChatGPT Projects or **Project knowledge** in Claude Projects. Assigned task owners and source attribution have separate switches, both off initially. Replace the saved source after an approved revision. ChatGPT Work can also use a local folder explicitly attached to the project where workspace policy allows. Lrny does not connect your accounts or upload the file.

### Learn from documents and successful runs

Start in **Project → Knowledge**. Lrny can use a runbook even before the first recording. Approve a workflow whose recordings all belong to this project to attach knowledge to a particular step.

1. Choose **Add knowledge → Documents** and open up to six UTF-8 Markdown or plain text files, 1 MB combined. Lrny reads the files locally, suggests a category from the wording and shows up to 200 passages. It skips fenced code, front matter, masked passages and text outside the 8–900 character range. This is a snapshot. Reopen the files to review changes.
2. Select up to 25 passages. Check the category and choose **Whole project** or a specific workflow step. Inspect text, filenames and headings for private information. The source label includes the filename, optional heading and starting line. After import, **Just added** groups the new drafts for individual review. Choose **Show all facts** to return to the complete list. Matching wording at the same scope is skipped. Changed wording at the same source label and scope can flag a disagreement. The duplicate check preserves case and punctuation, including paths. Different revisions at the same location can remain disputed after one pair is resolved. Compare the original document, especially if lines moved or two files share a name.
3. For something that worked in practice, choose **Successful run**. Select the approved step, describe the reusable lesson and record how you checked the outcome. For example, “Compare the deployment ID with the current job” belongs on the verification step. A previous success cannot authorize the next deployment.
4. A connected agent can also propose a lesson. Return to the project and open **Agent reports**. Check the observation against your own evidence. **Dismiss** removes a proposal. **Add draft** lets you edit or reject it before approval. If a step changed, check the new workflow and add a fresh lesson there. Reports do not prove the run succeeded.
5. Approve the drafts individually. The lesson and attribution can then reach linked agents. The verification note stays in the local library. Check **Agents** for folder sync status. A manually exported copy needs a new export.

From **Knowledge** or **Ask**, open **Step guide** and search for a service, screen, control or lesson. Check the branch and expected outcome. **Open step** shows the step alongside the graph. Select a fact ID to return to its source. **Copy prompt** prepares a guidance request containing the project and step identifiers. Paste it in the linked agent workspace. The agent can compare the requirements with its current tools and ask about missing access. Lrny does not inspect other apps’ sessions or grant permissions.

A link belongs to one workflow revision. Changing the version or moving a recording outside this project removes the link from the current guide. The original statement keeps its earlier scope in project history and knowledge. Review it before applying it elsewhere.

### Check questions against a project

The **Step review** counter tracks cards in the current pass. A long recording can have 51 steps and only one open question. Open the **questions** button on the workflow or **open questions** in step review. In the one-at-a-time answer flow, use **Check project knowledge**. Standalone dry-run assumptions keep their own confirmation flow.

1. **Choose a project.** If a single recording is unassigned, use **Link recording** to file it under an existing or new Lrny project. This checks the existing knowledge without reprocessing the recording or merging its notes. Approved skills from that recording can sync to linked folders. Use **Project folders** to set up a Claude Code, Codex or other agent workspace. For multiple recordings, file every source under the same project first.
2. **Check the short list.** Start with **Needs review**. For lists longer than eight questions, type in **Find a question**. With the question list focused, use ↑ and ↓ to move through it. **Project matches** shows exact questions with current, uncontested, approved Q&A. Check the scope and any assumptions. You can select several matching recorded questions together. Save any answer you edit individually. Lrny keeps unsaved edits as you switch questions and warns you before you close the review. Owner requests stay individually reviewable. Saving writes workflow knowledge. On a draft, **Done** returns you to the step you were reviewing. An answer that changes a previously checked step puts it back in the review queue. An approved workflow can update installed skills and linked folders. To reuse a new answer across workflows, select **Also propose as draft knowledge** on an approved project workflow. Review the draft under **Project → Knowledge**.
3. **Look for missed evidence.** Choose **Use project notes** to search a UTF-8 Markdown or text file up to 1 MB during this review. Matching passages are keyword suggestions. Choose one or paste an excerpt. **Review evidence** previews the question, step titles, selected excerpt, citations, nearby speech and relevant project facts locally. Check the destination. Only **Check this question** asks the reasoning engine. **Stop check** cancels the request, though a provider may already have received the text. A suggestion must reproduce a whole sentence or the entire displayed passage. If a project is no longer available, you can still review the recording without its facts. Reopen the preview if the sources change. Verify its meaning and applicability before saving. If evidence is missing, leave the question open.
4. **Ask your own agent.** After workflow approval, choose **Ask project agent** and select up to 200 questions. Expand **Include screenshots** to inspect and select up to 12 full images cited by these questions. All images start off. A selected image stays selected only while a selected question still cites it. Check for sensitive content, then save into a private folder accessible to your agent. Each export creates a new folder and remains there until you remove it. It does not update automatically.
5. In the agent’s project chat, ask “Read QUESTIONS.md in the folder I selected. Check current documentation first. Ask before using any read-only connections. Return the requested JSON and ask me only about unresolved gaps.” Lrny cannot inspect a private chat, authenticate to those tools or enforce the agent’s permissions. Inspect the reply, then choose **Paste agent reply → Review suggestions** on the same workflow version. Verify each citation in the original system. A suggested next check can stay unanswered. Save any answers you want to keep before closing. Re-export after edits or approval changes.

For example, a deployment runbook might locate the pipeline manifest while the recording shows where to find the failed job. Neither establishes that the agent may rerun a production build. Verify the service, environment and authorization separately.

## User guide and policy notice

**Teleprompter** in the sidebar opens a local script editor. Separate sections with a blank line and choose **Below camera** to pin the first line under the built-in camera, or **On the desktop** to drag and resize the reader. On a Mac’s built-in display, the black panel extends to the top edge around the camera housing. Choose **Open reader**. You can switch positions from the reader while presenting. Lrny remembers your desktop position and size. Click the words or use the arrow keys for manual sections. For automatic pacing, choose a speed, then press **Play**. The reader lets you pause, change speed, go back or move ahead. Enable the meeting shortcut to advance while another app has focus (⌘ Option → on Mac, Ctrl + Alt + → on Windows). Share a single presentation window to keep the reader out of a screen share. The reader works independently of recording and keeps the script in memory.

Use the **Appearance** menu at the bottom of the sidebar to choose **Dark** (the black default), **Night** (warm charcoal with softer text), **Light** or **System**. Lrny remembers your choice on this device. The page turn in the sidebar logo respects your system’s reduced motion setting.

### Glass mode

At the bottom of the sidebar, turn on **Glass mode** below the theme menu. It works with all four themes. Move **Transparency** to the right to show more of the backdrop, or left for a stronger tint. The sidebar lets through more light than the reading area. Text, controls and workflow diagrams stay sharp. Lrny remembers the setting on this device. Turn Glass off to restore the solid theme.

To see the effect, move the window over a colorful background. On macOS, Lrny uses the system’s blurred window material. Windows 11 version 22H2 and later use Acrylic. The browser preview and unsupported systems use a sample backdrop. A solid wallpaper, a full-screen window, or a theme that differs from the system can make the effect subtler. Lrny uses the system compositor for this effect and needs no screen recording permission. The recording controls and teleprompter keep their own backgrounds.

For the clearest test, choose **System theme**, set **Transparency** to **100%** and move the window over a colorful background. The percentage controls how much tint Lrny adds over the system blur. The system still controls how much detail comes through.

- **System blur** means the app requested the native window material successfully.
- **Extra tint for contrast** means the app and system use opposite light and dark appearances. Switch to **System theme** for less tint.
- **Tint only** means the desktop cannot show through in this window. This includes the browser preview.
- **Paused by system** means your display settings request less transparency or higher contrast. On Mac, review **System Settings → Accessibility → Display**. Keep the accessibility options you need. Lrny remembers the switch and restores Glass when the system allows it.

Compare the browser’s [Light](examples/library-glass-light.png) and [Dark](examples/library-glass-dark.png) previews with the same sample workflows.

### Offline guide

Open **User guide** in the sidebar for a searchable, 31-page offline PDF with screenshots and a linked contents page. See pages 4–7 for local model setup, 11–14 for tracing and approving a skill, 15–18 for meetings and project knowledge, 19–22 for runbooks, agent reports and step guidance, and 23–25 for agent access. Page 28 covers common problems. Page 29 shows how to review and share a sanitized report. Page 30 covers questions, project evidence and agent replies. Page 31 covers quiet endings and interrupted processing. In **Settings → Policy notice**, review the dated Claude Code and Codex account guidance and the official provider sources. [User guide (PDF)](Lrny-User-Guide.pdf) · [Provider policy review](PROVIDER_POLICY.md)

## Choose a speech model

In **Settings → Recording → Speech to text**, click **Download** and then **Use model**. Downloading another model leaves the current choice in place. The first download includes Silero voice detection. You can cancel a download and resume it later. A VTT or SRT file with usable captions takes priority.

| On-device option | Download | Installed | When to use it |
| --- | ---: | ---: | --- |
| Parakeet TDT v3 | 672 MB | 672 MB | The default for 25 European languages, with word timing |
| Cohere Transcribe 2 Nano | 286 MB | 492 MB | Smaller model for everyday calls in 14 languages |
| Cohere Transcribe 2 | 2.3 GB | 3.5 GB | Larger model for detailed transcripts. Allow about 5.7 GB free for installation |

Both Cohere options run the [Nano](https://huggingface.co/whisperian/cohere-transcribe-2.0-nano-onnx) and [2B](https://huggingface.co/whisperian/cohere-transcribe-2.0-onnx) quantized ONNX conversions by Whisperian on the CPU. They detect the language automatically and produce verbatim text with passage-level timestamps. Accuracy and speed depend on the audio and hardware.

**Speaker labels** is optional. Download the 46 MB add-on and switch on **Separate speakers**. Leave the count on **Detect automatically** or select 2–8 if you know how many people spoke on the shared channel. A separate microphone is excluded from that count. For mixed audio all voices count. Run processing again to apply the change to an existing recording.

Open **Estimated speakers** or **Audio sources** and select a label to check its passages. Labels apply to this recording only. Check them before assigning actions or quoting anyone. Noise, interruptions and simultaneous voices can cause grouping errors. Beyond two hours, or if separation fails, Lrny keeps the channel-based transcript and shows a warning. No saved voice profiles or external speaker service are involved.

For a meeting with several procedures, check **Knowledge** on each workflow. An answer must match the transcript at the cited time to support a step. A paraphrase, a missing timestamp or a cut between voices can leave a question open even if someone spoke. Check the passage before filling the gap. The person assigned an action may be different from the person who proposed it. Microphone and Meeting audio identify channels. A numbered speaker is an estimate for that recording.

**Custom speech server** connects to a model you already serve on this computer. Download **Voice detection** if needed. Enter a loopback HTTP URL with a port, such as `http://127.0.0.1:8080/v1`, and your server’s model ID. Click **Use this server**. The server must accept OpenAI-compatible multipart requests to `/v1/audio/transcriptions` without authentication and return JSON with a `text` field. No remote addresses, credentials, model scripts or redirects are accepted. Choose a server you trust with raw audio. **Keep everything on this computer** disables this option because a separate server could forward speech. Choose a downloaded model to resume offline transcription.

Your screenshot and workflow engines remain separate choices. They can receive transcripts and selected images. Check **Settings → Privacy & data** before processing sensitive recordings.

## Review a meeting transcript

[Practice with six fictional passages](MEETINGS.md) · [Download the VTT sample](examples/returns-handover.vtt)

For a summary, decisions, assigned actions and visual workflows, process a recording first. A transcript import lets you prepare individual outcomes from the words alone. It does not join a call or capture what was on screen.

Open **Meetings → Import transcript** and choose a Zoom or Teams VTT or SRT file. You can also drop a transcript on the app or open **Review meeting** on a processed recording. Confirm permission and choose whether to retain the file’s speaker labels. The review keeps its own local transcript revision.

Open **Speakers** to filter named captions by label and read the timestamped passages. **Estimated speakers** groups similar voices within a recording. **Audio sources** lists channels such as the microphone and meeting audio. A shared channel can contain several voices. Check the evidence before assigning an owner. In a private review, **Use passage** starts a draft with that citation.

Procedures, project knowledge and automation proposals appear together for review. One-time actions stay under **Meeting only**. **Show context** displays the passages immediately before and after a citation. Reading them keeps the original evidence selection intact.

Select a passage to draft an outcome yourself, or choose **Find with model**. Model analysis shows the configured reasoning endpoint before sending text. It supports a loopback model or an explicitly selected HTTPS OpenAI-compatible endpoint. Manual review works offline. A processed recording can supply initial candidates from its existing notes and speech evidence.

Review the proposed procedure, project knowledge or automation design alongside its passages. Answer an open question or give the operator a stop condition. Set aside irrelevant suggestions. One-time actions stay in the meeting. Choose a project and inspect the exact skill file before approving. A second outcome can go to a different project.

The approved snapshot appears under the project’s **Knowledge** and **Agents** tabs. In **Agents → Meeting handoffs**, use **Choose destination** to select an enabled Claude Code or Codex/Cursor skill folder in a linked workspace. Inspect the file and destination before **Copy skill**. Use **Copy starter prompt** to give the next chat the exact project-relative file to read. Replace that copy manually when guidance changes. The underlying recording and private review have independent lifetimes. [Meeting privacy](../SECURITY.md#private-meeting-reviews)

## Create and preview a skill

**Project → Add recording** starts a screen recording, playback link or video import with the destination already selected. You can change it before starting. Opening engine settings and returning preserves your setup. Confirm meeting consent again on return.

Choose **Create skill** in Library to open an existing recording or import a timed transcript for meeting review. If Library opens on Recordings or Projects, switch to **Workflows** first. A meeting handoff is a reviewed snapshot. A processed recording can produce multiple workflows, each with a separate skill.

- **Test skill → Path checks** lists complete routes, citation counts and missing service details. Select a route to inspect it on the map. Open a missing detail to inspect that step.
- **Test skill → Compare replies** takes a fictional case per path after approval. Review the suggested prompts and approved skill before using an authorized agent. Copying uses the system clipboard. Closing the dialog clears all cases and replies from the view. See [scoring and limitations](WORKFLOW_QUALITY.md#compare-two-replies).

- **Trace path** opens a read-only walkthrough. Use the arrows to go back or forward. At a decision, choose an outcome on the map or in the walkthrough. At the end, check the expected result and the choices you made. Expand a service under **Access on this path** to see the operations, target and steps for that route. Selecting a step takes you back to it. Review missing targets with the receiving agent. Choose **Try another branch** to revisit the last decision, or select a step in the summary to go farther back. The preview never runs tools or checks off steps.
  For example, if a build timed out, follow the test branch. When the paths rejoin, check that the reply describes a timeout. A memory increase shown on the other path does not belong in that reply.
- **Inspect step** returns to the editable workflow. In **Steps**, expand **Workflow details** for the goal and context. If you see a count such as **Check 3 steps**, click it to open the first step with limited evidence. Select a step to see its evidence, correct its wording or check its service access. A dashed outline flags low confidence. Drag the canvas to pan, expand the map for more room, or click the zoom percentage to reset it.
- **Preview skill** shows when to use the skill, its inputs and the saved `SKILL.md`. Choose **Review workflow** to check the draft. After approval, use **Add skill to** for a personal install or **Project agents** for the linked project.

## Review a draft

Open a draft workflow and choose **Review workflow**. Each card shows the proposed instruction and its available evidence. Review the flagged steps first, edit the wording if needed, and check each step. Skip leaves an item for later. Editing a checked draft instruction reopens it for review. Approve the whole workflow at the finish before installing it. If another recording changed an approved workflow, the review includes its earlier wording when available.

When several simple read steps have strong screenshot evidence and a clear service scope, Lrny offers to group them. For example, choose **Review 3 read-only steps** to inspect their screenshots together. Select only the steps you verified. Changes, runs, sends, decisions and unclear targets stay in individual review. Grouping never approves the workflow.

To see just the facts citing a recording, expand the list under **Project** on that recording. Choose a fact to open it in **Knowledge**. Repeated rules can cite multiple recordings. Flagged entries appear first.

In **Project → Knowledge**, clear the search before starting a review. When there are several groups, use **Review flagged** or **Review drafts** to work on the selected group. Choose **All → Review facts** for the whole queue. The bulk approval button on **Draft facts** checks that the eligible drafts still match the ones displayed. If processing changed the list, review the refreshed drafts before approving. A contradiction shows the two accounts and their sources. Resolve it, then approve the wording you want agents to use. The finish shows how many facts still need attention and links to the project's agent folders. A letter shown on the card or a click commits an approval. Escape closes the review.

**Waiting for you** lists pending work across the library. Its total is shared with the sidebar, tray and processing notifications. The first two groups appear immediately. Expand the list for the rest. Choose a group to review its flagged facts, other draft facts, questions or assumptions. Workflows, recordings and projects each have a collection tab. In **Workflows**, use **Show maps** to see each workflow’s branches or **Compact list** to scan more titles. Large workflows keep the text summary. Filter by name, summary or app, then open a workflow to inspect its full map. The sidebar links to your four most recently updated projects. A recording cover uses a cited screen when one is available.

The **Compact list** preference is saved on this computer. On first launch, try either branch in the refund example to see how a decision changes the next step. The example stays in the Library and creates no files.

## Search the library

Press **⌘K** on Mac or **Ctrl+K** on Windows, or choose **Search** in the sidebar. Search for a workflow, step, project fact, recording, meeting note or question. Results show the project and identify drafts. Use the arrow keys to choose a result and Enter to open it. Escape returns to where you were. Search for **MP4** to import a video or **VTT** to review a transcript. You can also search for actions such as **Record from a link**, **Import a video** or a Settings section.

## Engines

Two roles: **perception** reads screenshots (about 90 % of tokens — a fast vision model is fine) and **reasoning**
builds the workflow graph (use the strongest model).

| Engine | Uses | Sign in |
| --- | --- | --- |
| Claude Code | your configured cloud provider via the official CLI in bare mode | Configure your cloud credentials and select one Claude cloud route in the app’s environment. For an Anthropic Console key, select Anthropic API instead. |
| Codex | your own Codex CLI sign-in; the newest `codex` on disk; model from `~/.codex/models_cache.json` | `codex login` |
| Anthropic API | an API key (stored in the OS keychain) | Settings → Engines |
| OpenAI-compatible | OpenAI, NVIDIA NIM, Ollama, LM Studio, vLLM (`--base-url`) | key optional for localhost |
| Hand-off | a folder of request files that an interactive agent answers (that agent's own AI sees them) | — |

In Settings → Engines, **Available** reports the connection setup. **Test call** sends a short text request with no recording or screenshot attached. **Test passed** appears beside the response time and model when the engine returns the expected reply. Editing that role clears its result. **Sign in** opens the Codex CLI’s login in Terminal. Lrny never touches tokens. An API engine is checked (which contacts its servers) only once you choose
it for a role. For app inference, Claude Code runs in bare mode with its tools, skills, hooks and MCP servers disabled.
If you route it through Amazon Bedrock or Google Vertex AI with `CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX`,
that routing is kept and the request log names it.

In **Settings → Engines**, choose **Custom endpoint** under **Read screenshots** or **Write workflows**. Enter the model ID and the server’s OpenAI-compatible base URL. Each role shows its processing destination. Use a localhost URL for Ollama or LM Studio, or enter your own server's URL. A hosted endpoint receives the material used for its role. Under **Connections**, find the matching server address and choose **Save key** if it requires authentication. The app keeps separate keys for different hosts, ports and protocols. A previously saved unscoped key works at the official OpenAI or Anthropic address only. After changing to a different server, save its own key there. Hosted servers require HTTPS. Choosing engines and installing approved skills into agent folders are independent settings.

## CLI

Video import now requires `--consent`, including when a script supplies a transcript. Use it only after confirming everyone agreed to recording and this use. Without confirmation, Lrny stops before it reads or copies the media.

Open **Settings → Agents & integrations → Install command-line tool** and choose a folder. Choose a folder on your shell’s PATH to use `visuallearner list` from any directory. You can also run the saved command by its full path. It starts the installed app in terminal mode. If you move the app, remove its old launcher and install it again.

From a Mac package in Applications, the following command uses the same interface directly.

```sh
"/Applications/Lrny.app/Contents/MacOS/Lrny" --cli list --json
```

The terminal command reads your selected library and settings. For a key-based engine, use the normal provider environment variable for its official API, or give a custom endpoint a dedicated variable (for example, `--provider openai --base-url https://models.example.org/v1 --api-key-env TEAM_MODELS_KEY`). The desktop app keeps its saved keys in its protected processing path.

```text
visuallearner import <video> [--transcript f.vtt] [--title t] [--notes n] [--project slug] --consent [--process]
visuallearner process <recording-dir|id> [--provider codex|claude-code|anthropic|openai|handoff] [--model m]
                      [--perception p[:model]] [--reasoning p[:model]] [--max-frames 160]
                      [--install claude,codex,agents] [--merge slug] [--fresh stage,…] [--allow-rebuild] [--json]
visuallearner merge <recording> <workflow-slug>
visuallearner list | show <slug> [--format skill|json|steps|mermaid] | approve <slug>
visuallearner automate <slug> [--reasoning p[:model]]   (rebuild the automation brief and dry run)
visuallearner questions <slug>
visuallearner ask <project-slug> --question "…" [--reasoning p[:model]]   (answer from the project, with sources)
visuallearner project list | create <title> [--description d] | show <slug> [--drafts]
visuallearner project add <recording> <project-slug> | remove <recording>
visuallearner install <slug> --target agents   # Codex / compatible agents
visuallearner install <slug> --target claude   # Claude Code
visuallearner uninstall <slug> --target …
visuallearner models list | models download
visuallearner mcp | doctor
```

In a dev checkout run it as `node dist/cli.cjs …` (or `npm run cli -- …`). After a cancellation or failure, run the same command again to resume. If previously completed work cannot be reused, `--allow-rebuild` permits reprocessing the affected stages. Use `--fresh` only when you intend to bypass the cache.

## Library and MCP

Everything is plain folders under `~/Documents/VisualLearner` (`recordings/<id>/` with `notes.md`,
`workflows/<slug>/` with `AUTOMATION.md` and `questions.jsonl`, `projects/<slug>/` with `KNOWLEDGE.md`, `INDEX.md`,
`library.json`, and the router skill `skills/using-recorded-workflows`). The MCP server offers `search_workflows`,
`get_workflow`, `get_step` (with screenshots), `check_workflow_access`, `get_knowledge`, `get_automation_brief`, `list_projects` and
`get_project_knowledge` (approved facts and optional step guidance). These tools are read-only. Two tools can write to the library. `report_gap` adds a question for the workflow owner. `report_workflow_result` queues a proposed lesson for review. [Agent lookup and feedback](AGENT_COMPATIBILITY.md#step-guidance-and-feedback).

```bash
claude mcp add visuallearner -- node /path/to/dist/cli.cjs mcp
```

Settings → Agents & integrations shows ready-to-copy snippets for Claude Code and Codex (packaged app:
`Lrny --mcp-stdio`).

## Privacy

The full policy, including what leaves the computer, where it goes and its honest limits, is in [SECURITY.md](../SECURITY.md).
In short:

- The library is stored in local folders. **Keystrokes are never recorded** — typing is stored only as
  a character count per burst. Field text is opt-in, first 200 characters, never from password fields.
- Recording a meeting (system audio, a link, or an import) requires confirming that everyone agreed to be recorded.
  The shortcut never repeats a meeting recording without asking again.
- Screenshots and transcripts are sent only to the engine you choose, under your own account. Settings → Privacy &
  data shows where each engine sends data, and each recording's `sent.jsonl` lists every request, retries and failures included. "Keep
  everything on this computer" allows only models running on this computer (Ollama / LM Studio / vLLM on localhost);
  cloud engines and the hand-off folder are switched off, and nothing checks or tests them.
- API keys live in the OS keychain (Electron safeStorage) and reach no program but Lrny's own processing,
  which gets them through a pipe, not its environment. Lrny never reads, stores or proxies Claude.ai or
  ChatGPT credentials.
- The audit step masks recognized credential formats in text sent to engines and in files written for agents, including `workflow.json` and `automation.json`. Screenshot pixels go to the selected vision engine as captured.
- Text from screens and meetings is untrusted: every `SKILL.md` neutralises shell-injection syntax before agents see
  it. Approving the workflow makes it eligible for installation into the agents you choose.
- Project facts reach agents (and the MCP server) only after a person approves them; a later recording never changes
  an approved fact without sending it back for review. An automation brief's suggested APIs and commands
  are suggestions to check, and every brief tells the agent to ask a person before anything irreversible or
  outward-facing.

## Development

- `npm run fixture` generates a ground-truth meeting (Teamspace + BuildBoard, two voices) in `fixtures/out/`;
  `npm run score <pack>` scores a workflow pack against it. The CI exercise checks for a separate path that stops at the job owner when the cause is unclear. See [workflow evaluation](WORKFLOW_QUALITY.md) for setup, limits and targets.
- `npm run stress` synthesises an import-mode stress video (webcam gallery, webcam tile, moving pointer, crf 30) and
  reports keyframe timing; `node scripts/scale-fixture.ts --minutes 40` builds a 40-minute recording for a scale run.
- `npm run selfcheck` runs the app headless, visits every view and saves screenshots.
- Live checks drive the real capture code (development builds only; see `scripts/live/runner.ts`). The `link` check
  needs no permission and runs straight from a shell:
  `VL_DATA=$PWD/runs/live/x/data VL_LIBRARY=$PWD/runs/live/x/lib node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . --live-check $PWD/runs/live/x`
  with `{"scenario":"link"}` in `runs/live/x/job.json`. The screen checks (`capture`, `meeting`) need the test
  runner, started once from Finder or `open` so it holds the permissions.
- For a local Mac build, use `npm run dist:mac:local`. Check [third-party distribution requirements](../THIRD_PARTY.md) before sharing any binary. For a public Mac build, `npm run dist:mac` requires Developer ID signing and enables notarization when Apple credentials are supplied. Verify the signed package and its notarization ticket before publishing. The local build uses ad hoc signing and skips notarization.

See [Architecture](ARCHITECTURE.md), [Design](DESIGN.md) and [Contributing](../CONTRIBUTING.md).
