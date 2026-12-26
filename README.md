# <img src="assets/lrny.svg" width="38" alt=""> Lrny

**Your AI. Your projects. Your knowledge.**

Lrny turns screen demos, meeting recordings and timed transcripts into visual workflows, reusable skills and project knowledge for **Claude Code, Codex and Cursor**. Show your agents how your team works, what to check and when to stop.

**No Lrny account or subscription required.** Process recordings on your computer with local models or connect your own model server. Use the skills you approve with your existing agent account.

- **Local workspaces** — Link a project folder once. Lrny keeps approved workflows and rules in sync with your agents’ skill folders.
- **ChatGPT and Claude Projects** — Export one reviewed Markdown file and upload it to your project. Replace it when the rules change.

[MIT licensed](LICENSE) · macOS and Windows · Plain local files

[Try the preview](#try-the-preview) · [Test a skill](#how-we-evaluate-workflows) · [Model options](#do-i-need-another-subscription) · [Agent setup](docs/AGENT_COMPATIBILITY.md) · [User guide (PDF)](docs/Lrny-User-Guide.pdf) · [Privacy](SECURITY.md)

![A failed build branches into a confirmed memory failure, a timeout and an unclear cause. Each path has its own access requirements.](docs/guide/images/trace.png)

*If the log only shows exit code 137, choose **Cause unclear**. The path stops at the job owner. A confirmed memory failure leads to different steps and different permissions.*

## Why use Lrny if your agent already records skills?

For a stable task you repeat in one app, start with its recorder. Lrny earns its place when **the demo shows one case, the exceptions come up in meetings, and the next person uses a different agent.**

- **Test the exception before sharing.** Trace each branch, inspect the source and see which steps require a person. Compare two replies to the same new case, with and without the approved skill. [Try the failed-build example](#how-we-evaluate-workflows).
- **Keep the reason with the procedure.** A later recording can reinforce a rule or flag a contradiction. Review the wording, speaker and timestamp when available. Approve a change once and sync it to linked workspaces.
- **Use your existing tools.** The skill identifies the operation and target each branch needs. Ask your agent to compare those needs with its own tools and MCP connections. Reading a log and changing a job require different access.
- **Choose what travels.** Process with local models, keep the source recordings in your library and sync approved skills as ordinary files. Screenshots, timelines and full transcripts are off by default. Check the approved wording for names and quoted details.

Lrny prepares and checks instructions. Your agent handles execution under its own permissions. If you want a recorder that builds scheduled automations, see [Microsoft Skill Recorder](https://github.com/microsoft/skill-recorder). For a single-client walkthrough, see [OpenAI Record & Replay](https://learn.chatgpt.com/docs/extend/record-and-replay) and [Claude Cowork recording](https://support.claude.com/en/articles/12512198-how-to-create-custom-skills).

## What should an agent remember from a meeting?

At 12:45 in a returns handover, Alex says **“If the references differ, stop. The returns lead reviews the exception.”** That's the sentence a new teammate needs on their first difficult return.

Lrny can transcribe a meeting recording and draft a summary, decisions, action items, owners, risks and open questions. In **Meetings**, filter by speaker and check the conversation around a timestamp. Then decide what should change the next time your team does the work.

| What came up | What you can do with it |
| --- | --- |
| Compare the receipt with the original payment. Stop on a mismatch. | **Teach a procedure.** Give the agent both branches, the verification check and the person to ask. |
| The approval limit might have changed. | **Keep the uncertainty.** Leave the limit open until the policy owner confirms it. Save the confirmed rule to the right project. |
| Could we look up the reference automatically? | **Draft an automation proposal.** Identify the missing data source and propose a read-only check for review. |
| I'll send the spreadsheet on Friday. | **Keep a one-time action in the meeting.** The next person handling a return won't inherit that promise. |

![A reviewer compares a returns procedure with three timestamped passages and adds a stop condition before choosing the destination project.](docs/guide/images/outcome.png)

Follow the [meeting walkthrough](docs/MEETINGS.md) with a [sample transcript](docs/examples/returns-handover.vtt), or open **Meetings → Returns operations handover** in the preview. Manual VTT and SRT review works offline without a model account. Lrny doesn't join live calls.

## From a screen demo to a working skill

1. **Show the task.** Start in **Project → Add recording** to keep the project selected, or **Library → Create skill** to choose any source. Record a window, import a video, capture a permitted playback link in the background or use an existing recording. Explain why you choose a branch and when you stop. A VTT or SRT transcript opens a separate meeting review.
2. **Test the exceptions.** Open **Test skill** to see the paths, cited steps and missing access details. Select a path to trace it on the map. Compare its instructions with screenshots and spoken explanations. Expand **Access on this path** to see which actions require confirmation.
3. **Fill the gaps.** Open **Automation** to see what the agent knows, what it assumes and where it needs your input. Check **Required access** for the systems and operations behind each step. A dry run can flag gaps without touching those systems.
4. **Review the actual instructions.** Open **Preview skill → SKILL.md**. Check the trigger, inputs, verification steps and approval rules. Approve the workflow for a personal install or a linked project. Drafts stay out of agent exports.

## How a project gets more useful over time

A demo teaches the agent **how to investigate a failed build**. A later engineering meeting explains **why the memory limit can only change after an out-of-memory error**. Keep the workflow and the rule together.

- **See what a recording contributed.** Processing a recording filed in the project can propose new facts, add a source to a repeated rule or flag a conflicting account. Open the recording’s **Project** card to jump to each fact it cites. New and revised wording waits for review.
- **Bring a runbook into the workflow.** In **Project → Knowledge → Add knowledge**, select passages from Markdown or text files. Keep a rule for the whole project or attach it to the exact step where it matters. Review the source before approving.
- **Keep what worked.** For example, a green status can belong to the previous deployment. Save “Match the deployment ID before trusting the status” on the verification step. Enter it under **Successful run** or review a connected agent’s proposal in **Agent reports**. Only the approved lesson reaches linked agents. The check you used to verify it stays in Lrny.
- **Find the right screen.** Open **Step guide** to search controls and approved lessons. Jump to the graph or copy a walkthrough request into your agent. [See how step guidance and feedback work](docs/REFERENCE.md#learn-from-documents-and-successful-runs).
- **Ask a question.** In **Project → Ask**, try “Why did we change the memory limit?” Inspect the cited facts and steps, any assumptions and what the project still can't answer.
- **Start with what the project already knows.** Open a workflow’s question count to see exact matches from approved project Q&A. Search a Markdown runbook locally or recheck one question against nearby speech and relevant facts. Review the excerpts and model destination first. You choose which answers become part of the skill.
- **Take remaining questions to your agent.** On an approved workflow, choose **Ask project agent**. Save selected questions and, optionally, individual screenshots in a private folder. Ask your agent to read `QUESTIONS.md` in its project, then paste its cited suggestions back for review. [See the walkthrough](docs/REFERENCE.md#check-questions-against-a-project).
- **Review a change.** If a later recording contradicts a rule, compare sources before deciding which version to keep. Review changed facts before sharing them.
- **Give the agent context.** When the workflow and project knowledge sync to the same agent folder, the workflow points to the project's knowledge skill. It asks the agent to check relevant rules and risks, cite fact IDs and pause on conflicts.

After approving the workflow and linking your workspace, paste the starter prompt into a new chat and add a case like this one.

> Build 511 timed out. Use the failed-build skill and the project rules. Explain which branch applies, cite the rule and list any missing access. Stop before changing settings, rerunning the job or posting a reply.

A useful answer should point to the test results, explain why a timeout alone does not justify a memory change, and ask for the log if the agent cannot read it.

## Bring it to your agent

**Already have skills or MCP tools?** Keep them. Lrny adds a separate skill for the procedure and another for approved project knowledge. It leaves your hand-written skills alone and reports name conflicts. With the optional Lrny MCP connection, an agent can use `report_gap` to send an unanswered question back to the workflow owner. When the owner answers, the next person gets that context with the workflow.

| Destination | How to connect |
| --- | --- |
| **Claude Code** | Open **Project → Agents → Add a folder** and select the workspace. Enable `.claude/skills`. |
| **Codex or Cursor** | Link the workspace and enable `.agents/skills`. Both clients can use the same local copy. |
| **ChatGPT or Claude Projects** | Preview a Markdown file of approved material, choose which source details to include, then save and upload it yourself. Replace it when the guidance changes. |
| **MCP clients** | Use **Settings → Agents & integrations** for setup. The local server can expose approved material across the library. Use a linked folder or file for narrower access. |

**Start in your own workspace.** From an approved workflow filed in a project, choose **Preview skill → Project agents**. Select the agent and skill in the linked folder, check the path and choose **Copy starter prompt**. Paste it into a new chat opened in that folder, then describe your case. Choose **Project knowledge only** to ask about rules and owners without selecting a procedure.

![The linked workspace lists a draft held for review and the selected Codex or Cursor workflow with project knowledge.](docs/guide/images/project.png)

**Files synced** means Lrny wrote files. Check the agent’s reply for the right branch, supporting fact IDs and missing access. For edited copies or a client that does not load a skill, see [handoff checks](docs/AGENT_COMPATIBILITY.md#choose-what-the-agent-should-receive).

**Meeting drafts stay private.** Use **Save and set aside** to pause an edited draft. Restore it when you have an answer, preview the handoff, then approve it for the destination project. To give it to an agent, use **Choose destination** on that handoff and check the exact file before copying. Linking a folder alone does not share your private review.

## Do I need another subscription?

**No. Lrny is free and open source.** Use approved skills with your existing agent account or subscription. Your agent’s usage limits and workspace policies still apply. In **Settings → Engines**, choose how Lrny processes recordings. Cloud providers may charge for this step.

| Processing option | Setup and billing |
| --- | --- |
| **On-device models** | Download a speech model if you need transcription. Point **Read screenshots** and **Write workflows** at compatible models running on your computer. Turn on **Keep everything on this computer** under **Settings → Privacy & data**. No cloud subscription is required. |
| **Your own model server** | Choose **Custom endpoint (OpenAI-compatible)** for either role. Enter the server URL and an API key if required. You can use different models for vision and reasoning. |
| **Codex** | Choose **Codex (your sign-in)** to use your installed Codex CLI. The CLI can use an eligible ChatGPT sign-in where your plan and workspace allow it. API usage is billed separately. |
| **Claude** | Choose **Anthropic API** with your own key or **Claude Code (cloud provider)** with a supported cloud account. You can use an exported skill in Claude Code with your existing subscription. Lrny does not use that subscription to process recordings. |

You can also review a VTT or SRT transcript manually without setting up a model. See [engine and account policies](docs/PROVIDER_POLICY.md) for provider requirements.

## Try the preview

With [Node.js 24 or later](https://nodejs.org/) installed, run these commands from the project root.

```sh
npm ci
npm run preview
```

Open [the local preview](http://127.0.0.1:5180/). Try **Triage a failed build → Trace path** to explore a screen demonstration, or **Meetings → Returns operations handover → Review next outcome** to review a spoken exception. The preview uses fictional data and a simulated backend. It needs no model account or recording permissions. Use the desktop app to process your own files.

Compare **Cause unclear** with **OOMKilled** using **Try another branch**. A read-only diagnosis needs no permission to change a job or send a reply. See the [workflow quality checks](docs/WORKFLOW_QUALITY.md) for release and refund examples.

In the Library, compare the branching map for **Triage a failed build** with the straight path for **Restart a stuck deploy**. Switch to **Compact list** to scan titles or filter by app. Choose **Dark** for true black, **Night** for warm charcoal, **Light** or **System** at the bottom of the sidebar. Turn on **Glass mode** below the theme menu and move **Transparency** right to reveal more of the background. The browser preview uses a sample backdrop. [See how Glass works on desktop](docs/REFERENCE.md#glass-mode).

![Lrny Library in Dark mode. The two workflow maps show where the build investigation branches and where the deployment restart follows a straight path.](docs/guide/images/library.png)

### Run the desktop app

Start with macOS 14+ or Windows 10+. After installing dependencies, run `npm run build`. The first build downloads and verifies the local media tool. Packaged apps already include it.

**macOS**

For everyday use, run `npm run dist:mac:local`, move **Lrny.app** from `release/mac-<arch>/` to Applications and launch it from Finder. Keep one copy there. A locally built app is signed ad hoc. Rebuilding it may require renewed permission. Development builds can appear as **Electron** in Privacy & Security.

For development, launch Electron from the project folder.

```sh
open -a "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD"
```

**Windows**

```powershell
npx electron .
```

Choose **Settings → Engines** before processing real material. Use **Read screenshots** for a vision model and **Write workflows** for a reasoning model. Test each role separately. For caption-free recordings, choose **Settings → Recording** to download Parakeet v3, Cohere Transcribe 2 Nano or Cohere Transcribe 2. Optional speaker separation estimates voice groups within one recording.

### Record in the background

Choose **Record → Link**, open the playback page and leave **Record silently** on. Confirm consent and start. The player can run hidden. Only that page’s picture and sound go into the recording. Other apps stay audible. On macOS 14.2 or later you can also silence a selected window’s **app**. That can include multiple tabs of the same app. If isolation fails, Lrny stops. **All computer audio** requires an explicit choice.

For live links or screen and window recordings with meeting audio, Lrny checks for 20 minutes of silence and a still picture on this device. It reminds you by default. Turn on **Auto-stop when idle** before recording to save after a one-minute countdown. **Keep recording** cancels automatic stopping for this session. [Check a long ending](docs/REFERENCE.md#when-a-meeting-goes-quiet) without trimming the original.

In **Library → Recordings**, follow the current task count, time in the stage, completed stages and overall estimate. A long reasoning call can take time between updates.

If processing stops, choose **Resume**. For example, if three of four tasks were drafted before a timeout, Lrny checks those drafts locally and requests only the missing one when the inputs still match. **Run summary** keeps the totals across retries. If a saved stage is missing or has changed, review the reason before choosing **Reprocess changes**. [What gets reused and when to reprocess](docs/REFERENCE.md#resuming-after-a-timeout).

Look for **Sound detected** during capture. After stopping, Lrny checks the saved video and samples the opening audio. If you need a speech model, you can download it beside the recording controls or save now and process later. Reopen an interrupted recording to check the result before processing. See [recording and recovery](docs/REFERENCE.md#recording-health-and-recovery).

**After a crash**, reopen Lrny and choose **Settings → Diagnostics → Preview report**. Leave **Include device details and exact times** off for the sanitized report. Review it, then choose **Save this report…**. Lrny saves a local JSON file and uploads nothing. Share only the reviewed file through a private channel if permitted. [Report guide](docs/REFERENCE.md#sharing-a-diagnostic-report) · [Privacy details](SECURITY.md#local-diagnostics)

## Privacy and control

- **Local library.** Recordings, procedures and project facts live in plain folders. No signup is required. Lrny includes no analytics.
- **Local processing.** Turn on **Keep everything on this computer**, select a trusted loopback model for both roles and use downloaded speech models. Verify that your model server itself runs locally. Downloads and playback links use the network.
- **Your choice of provider.** A cloud engine can receive selected screenshots and transcripts. Check the destination before processing and inspect **Sent to engines** afterward. An agent that reads a shared file can send it to its own provider.
- **Your own accounts.** The official CLIs manage their own sign-ins. Lrny never reads or stores your Claude.ai or ChatGPT login. See [model and account options](#do-i-need-another-subscription).
- **Consent and evidence.** Get permission before recording, processing or sharing meetings. Capture only material you have the right to use. A site’s terms and copyright still apply to anything you record from a link. Hide secrets on screen. Screenshots can capture visible text even with field capture disabled. Speaker estimates and model suggestions need human review.

## How we evaluate workflows

Try **Triage a failed build → Test skill** in the [preview](#try-the-preview). One recording teaches four paths. A confirmed memory failure calls for four actions to confirm. An unexplained exit code calls for reads and a question to the owner.

![The local check lists four routes through the CI workflow and shows the access and confirmation requirements of each.](docs/guide/images/skill-checks.png)

After approval, **Compare replies** lets you check the same new case with and without the skill. You choose the expected path, run the prompts in separate chats and paste the answers. Lrny checks the path and confirmation list locally. A match alone cannot establish whether the client discovered the skill or whether a real deployment would succeed.

After installing dependencies, run `npm run eval:skills` to reproduce the checks with fictional data. The [evaluation guide](docs/WORKFLOW_QUALITY.md) includes example replies, failure cases, project sync checks, a release across five systems and a refund with mismatched references. It also explains how to measure a model on a separate recording.

## Documentation

[Meeting walkthrough](docs/MEETINGS.md) · [Illustrated guide](docs/Lrny-User-Guide.pdf) (pages 19–22 cover runbooks and agent feedback, pages 30–31 cover questions and recovery) · [Technical reference and CLI](docs/REFERENCE.md) · [Engine and account policies](docs/PROVIDER_POLICY.md) · [Security model](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md)

## License

Created by **Rahul Sharma**. Copyright © 2026 Rahul Sharma.

Lrny is open source under the [MIT License](LICENSE). Personal use, company use, modification and commercial distribution are welcome. Include the copyright and permission notice with copies or substantial portions of Lrny. Contributions are welcome and entirely optional.

This repository distributes source. Lrny’s MIT license covers its original code and documentation. Third-party components retain their own terms. Before sharing a desktop build, [check its bundled libraries and notices for that platform](THIRD_PARTY.md#source-and-desktop-releases).

See [commercial use](COMMERCIAL.md) for examples and [third-party notices](THIRD_PARTY.md) for the separate terms that apply to bundled components and optional models.

Lrny is an independent project. Claude, Codex, ChatGPT, Cursor, Zoom, Microsoft Teams and other product names belong to their owners and appear here only to describe compatibility. No affiliation or endorsement is implied. The MIT License does not grant trademark rights in the Lrny name or logo.

## Contribute

Found a broken step or a confusing review screen? Describe the task and expected result using sample data. See [Contributing](CONTRIBUTING.md) for tests and contribution guidelines. [Report security issues privately](SECURITY.md#reporting-a-vulnerability).
