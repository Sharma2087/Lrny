# <img src="assets/lrny.svg" width="38" alt=""> Lrny

**Teach your agents how this project works.**

Lrny turns screen demos and meetings into **visual workflows and reusable skills** for Codex, Claude Code and Cursor. Build a **project knowledge base** from the decisions people explain, the rules in your runbooks and the fixes you verify. Approve a lesson once and your agents can use it in the next conversation, even if you switch tools.

**Keep using Codex or Claude Code on your existing plan.** Link your working folder once, then ask questions or plan an automation in your usual agent chat. Lrny needs no account or subscription of its own. Recording analysis is separate. [Run it on device with local models or choose a provider](#do-i-need-another-subscription).

[MIT licensed](LICENSE) · macOS and Windows · Local files

[Try the preview](#try-the-preview) · [Connect a project](#bring-it-to-your-agent) · [Test a skill](#how-we-evaluate-workflows) · [User guide (PDF)](docs/Lrny-User-Guide.pdf) · [Privacy](SECURITY.md)

## What changes the next time you ask?

A teammate shows you how to fix a failed build by raising its memory limit. In a meeting, the team adds a constraint. **Only change memory when the log confirms an out-of-memory failure.** A timeout takes a different path.

![A failed build branches into a confirmed memory failure, a timeout and an unclear cause. Each path has its own access requirements.](docs/guide/images/trace.png)

Now try a new case in the chat where you work on that repository.

> Build 511 timed out. Use our triage skill and project rules. Where should I look, what would you need to check it for me, and who can approve a change? Only explain the next step.

With the workflow and rule in the project, look for a reply that explains the decision and identifies missing access.

> Open the failed job in BuildBoard, then **Tests**. Check which test timed out. The memory rule requires a confirmed memory failure. I’d need read access to this job to check it for you. I can’t find a rule naming who approves quarantine. Who owns that decision?

**Save the answer for the next case.** Ask “Who approves quarantine?” in **Project → Ask** in Lrny. When it comes back as an open question, confirm the rule with the team, enter “The test suite owner approves quarantine” and choose **Approve my answer**. Check the sync in **Agents**.

**Try a different agent.** If you started in Codex, open the same linked folder in Claude Code. Ask “Who approves quarantine? Cite the project fact.” Check that the answer names the suite owner and the fact ID matches Lrny. Neither agent needs the other’s chat history.

*This is an illustrative exchange. [Compare replies](#how-we-evaluate-workflows) to test your own agent.*

## Why use Lrny if your agent already records skills?

A recording captures one route through a task. The person explaining the exception, the runbook defining access and the agent handling the next case may all be in different places. Lrny keeps those pieces together in your project.

| What you need | What you can do |
| --- | --- |
| **Explain a decision** | Ask in Lrny and open the cited step, speaker or passage when available. In your agent, ask for the approved project fact IDs behind its answer. |
| **Guide someone through a screen** | Search **Step guide** by app, control or lesson. Open the graph or copy a request for your agent to walk you through that step. |
| **Automate the right branch** | Trace a new case, compare required access with the tools available in your agent session, and identify which actions need confirmation. Your agent handles execution under its own permissions. |
| **Keep a fix across chats and tools** | Review a lesson from a successful run or a changed rule from a document. Sync the approved files to the workspaces you choose. The project gains context without retraining a model. |

Lrny can [record a permitted playback link in the background](#record-in-the-background). You decide when to capture, what to approve and where to share it. Scheduling and unattended execution belong to the tools you use to run the workflow.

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

1. **Show the task.** Start in **Project → Add recording** to keep the project selected, or choose **Create skill** in Library. If you see your recordings or projects, select **Workflows** first. Record a window, import a video, capture a permitted playback link in the background or use an existing recording. Explain why you choose a branch and when you stop. A VTT or SRT transcript opens a separate meeting review.
2. **Test the exceptions.** Open **Test skill** to see the paths, cited steps and missing access details. Select a path to trace it on the map. Compare its instructions with screenshots and spoken explanations. Expand **Access on this path** to see which actions require confirmation.
3. **Fill the gaps.** Open **Automation** to see what the agent knows, what it assumes and where it needs your input. Check **Required access** for the systems and operations behind each step. A dry run can flag gaps without touching those systems.
4. **Review the actual instructions.** Open **Preview skill → SKILL.md**. Check the trigger, inputs, verification steps and approval rules. Approve the workflow for a personal install or a linked project. Drafts stay out of agent exports.

## How a project gets more useful over time

Start with the material you already have. A project can have approved knowledge before you record its first workflow.

1. **Bring in a runbook.** In **Project → Knowledge → Add knowledge**, select passages from Markdown or text. Apply a rule to the whole project or to a step in an approved workflow. Lrny keeps the source location for review.
2. **Capture what changed.** Process a recording in the project. It can propose a fact, add evidence to an existing rule or flag a disagreement. Open **Project facts** on the recording to check the wording against the source. When a document changes, select it again and compare revisions.
3. **Close a gap.** In **Project → Ask**, check the cited evidence. If you know the missing rule, **Approve my answer** saves it as project knowledge. For workflow questions, check existing Q&A or recheck just one question. **Ask project agent** lets you take a selected set to your own agent with optional screenshots, then bring cited suggestions back for review. [Review workflow questions](docs/REFERENCE.md#check-questions-against-a-project).
4. **Keep what worked.** A green status might belong to the previous deployment. Save “Match the deployment ID before trusting the status” on the verification step under **Successful run**. With the optional local MCP connection, an agent can propose a lesson under **Agent reports**. Check the observation, add a draft and approve the lesson. The private verification note stays in Lrny.

![The step guide connects the deployment check to a reviewed lesson and offers a walkthrough in the current agent.](docs/guide/images/stepguide.png)

A lesson belongs to a specific workflow version and step. When a workflow changes, review the lesson before applying it to the new version. [Learn how step guidance and feedback work](docs/REFERENCE.md#learn-from-documents-and-successful-runs).

## Bring it to your agent

**Use the folder where you already work.** Lrny writes a separate skill for each approved workflow and a knowledge skill when you have approved project facts. The workflow points to the project rules when both sync to the same destination. Existing skills stay in place. Lrny reports name conflicts and skips copies you edited.

| Destination | How to connect |
| --- | --- |
| **[Claude Code](https://code.claude.com/docs/en/skills)** | Open **Project → Agents → Add a folder** and select the workspace. Enable `.claude/skills`. |
| **[Codex](https://developers.openai.com/codex/skills) or Cursor** | Link the workspace and enable `.agents/skills`. Both clients can use the same local copy. |
| **ChatGPT or Claude Projects** | Preview a Markdown file of approved material, choose which source details to include, then save and upload it yourself. Replace it when the guidance changes. |
| **MCP clients** | Connect under **Settings → Agents & integrations**. With your permission, an agent can send missing workflow questions back with `report_gap` or [propose a lesson](docs/AGENT_COMPATIBILITY.md#step-guidance-and-feedback). The local server can expose approved material across the library. Use a linked folder or file for narrower access. |

**Try it in a fresh chat.** From an approved workflow filed in a project, choose **Preview skill → Project agents**. Select the agent and skill in the linked folder, check the path and choose **Copy starter prompt**. Paste it into a new chat opened in that folder, then describe your case. Choose **Project knowledge only** to ask about rules and owners without selecting a procedure.

![The linked workspace lists a draft held for review and the selected Codex or Cursor workflow with project knowledge.](docs/guide/images/project.png)

**Files synced** means Lrny wrote files. Check the agent’s reply for the right branch, supporting fact IDs and missing access. For edited copies or a client that does not load a skill, see [handoff checks](docs/AGENT_COMPATIBILITY.md#choose-what-the-agent-should-receive).

**Meeting drafts stay private.** Use **Save and set aside** to pause an edited draft. Restore it when you have an answer, preview the handoff, then approve it for the destination project. To give it to an agent, use **Choose destination** on that handoff and check the exact file before copying. Linking a folder alone does not share your private review.

## Do I need another subscription?

**No Lrny subscription is required.** Use approved skills with your existing agent account or subscription. Your agent’s usage limits and workspace policies still apply. In **Settings → Engines**, choose how Lrny processes recordings. Cloud providers may charge for this step.

| Processing option | Setup and billing |
| --- | --- |
| **On-device models** | Download a speech model if you need transcription. Point **Read screenshots** and **Write workflows** at compatible models running on your computer. Turn on **Keep everything on this computer** under **Settings → Privacy & data**. No cloud subscription is required. |
| **Your own model server** | Choose **Custom endpoint** for either role. Enter the OpenAI-compatible base URL and an API key if required. You can use different models for vision and reasoning. |
| **Codex** | Choose **Codex (your sign-in)** to use your installed Codex CLI. The [Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) can reuse its saved sign-in where your plan and workspace allow it. OpenAI recommends [API keys for programmatic use](https://learn.chatgpt.com/docs/auth). API usage is billed separately. |
| **Claude** | Choose **Anthropic API** with your own key or **Claude Code (cloud provider)** with a supported cloud account. You can use an exported skill in Claude Code with your existing subscription. Lrny does not use Claude subscription credentials to process recordings. See [Anthropic’s credential guidance](https://code.claude.com/docs/en/legal-and-compliance). |

Local-only mode applies to processing in Lrny. An agent that reads approved files follows its own data settings and may send context to its provider. You can also review a VTT or SRT transcript manually without setting up a model. See [engine and account policies](docs/PROVIDER_POLICY.md) for provider requirements.

## Try the preview

With [Node.js 24 or later](https://nodejs.org/) installed, run these commands from the project root.

```sh
npm ci
npm run preview
```

Open [the local preview](http://127.0.0.1:5180/). Try **Triage a failed build → Trace path** to explore a screen demonstration, or **Meetings → Returns operations handover → Review next outcome** to review a spoken exception. The preview uses fictional data and a simulated backend. It needs no model account or recording permissions. Use the desktop app to process your own files.

Try **Build reliability → Ask**. Open the cited answer about timeouts. Add a fictional approver to the open question and choose **Approve my answer**. Open the new fact and check **Agents** to see where it would go. The preview writes no files to your workspace.

Compare **Cause unclear** with **OOMKilled** using **Try another branch**. A read-only diagnosis needs no permission to change a job or send a reply. See the [workflow quality checks](docs/WORKFLOW_QUALITY.md) for release and refund examples.

In Library, open a review under **Waiting for you** or expand the list to see the remaining groups. In **Workflows**, compare the branching map for **Triage a failed build** with the straight path for **Restart a stuck deploy**. Switch to **Compact list** to scan titles or filter by app. Choose **Dark** for true black, **Night** for warm charcoal, **Light** or **System** at the bottom of the sidebar. Turn on **Glass mode** below the theme menu and move **Transparency** right to reveal more of the background. The browser preview uses a sample backdrop. [See how Glass works on desktop](docs/REFERENCE.md#glass-mode).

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

If processing stops, choose **Resume**. For example, if three of four tasks were drafted before a timeout, Lrny checks those drafts locally and requests only the missing one when the inputs still match. Under **Recording details**, **Run summary** keeps the totals across retries. If a saved stage is missing or has changed, review the reason before choosing **Reprocess changes**. [What gets reused and when to reprocess](docs/REFERENCE.md#resuming-after-a-timeout).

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
