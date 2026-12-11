# <img src="assets/lrny.svg" width="38" alt=""> Lrny

**Teach your AI agents how your work actually gets done.**

Lrny turns screen demonstrations and meeting transcripts into **interactive workflow maps, reusable agent skills and reviewed project knowledge**. Show the steps, explain the exceptions, then decide what your agent should learn.

[Try the preview](#try-the-preview) · [User guide (PDF)](docs/Lrny-User-Guide.pdf) · [Agent setup](docs/AGENT_COMPATIBILITY.md) · [Privacy](SECURITY.md) · [License](#license)

![Lrny’s workflow map showing the decision between a memory failure and a timeout, with the recorded evidence alongside it](docs/guide/images/trace.png)

*One failed build, two different fixes. Trace either path, check the original explanation and go back to try the other branch. The walkthrough runs no commands.*

## What one demonstration can teach

Imagine an engineer showing a teammate how to investigate a failed build. The most useful part of the demo might be a single sentence. **“If it timed out, check for a flaky test before you rerun it.”**

| What you keep | How it helps next time |
| --- | --- |
| **A visual workflow** | Follow the timeout branch to the Tests tab or inspect the memory limit on an out-of-memory failure. Check steps against screenshots and timestamps. |
| **An agent skill** | Preview the actual `SKILL.md`, check the inputs and approve the instructions. Supply a new build number each time you use it. |
| **Project knowledge** | Keep the reasoning behind the rule. If a later meeting contradicts it, compare both sources before changing the approved guidance. |
| **An access checklist** | See which steps need log access, a settings change or a message to the team. A recorded action grants no permission to repeat it. |

After linking the project, try this request.

> Use the failed-build skill to investigate this run. Show me the evidence for your diagnosis and tell me which tools you’re missing. Ask before changing settings, rerunning the job or posting a reply.

## From recording to reviewed skill

1. **Capture a task.** In **Library → Create skill**, record a window, import a video, use a recording link or choose a saved recording. Add a project and explain where the procedure branches.
2. **Check the draft.** Open **Trace path** to explore decisions. Inspect uncertain steps, the source material and **Automation → Required access**. Correct missing details or define when to ask a person.
3. **Approve and share.** Read **Preview skill → SKILL.md**, review the steps, then approve the workflow. Choose a personal install or link the project’s code folder. Drafts stay out of agent exports.

### Start with a meeting instead

Open **Meetings → Import transcript** with an authorized VTT or SRT file. Filter by speaker, select a passage and decide what belongs in a project. A returns team might keep a refund procedure, route an approval rule to a separate policy project and leave a one-time follow-up in the meeting.

![A returns procedure with two decision branches, timestamped quotations and a destination project](docs/guide/images/outcome.png)

*Review the evidence, add a stop condition and preview the handoff before saving it. Lrny can also prepare an automation proposal for a human to review.*

## Bring it to your agent

| Destination | How to connect |
| --- | --- |
| **Claude Code** | Open **Project → Agents → Add a folder** and select the workspace. Enable `.claude/skills`. |
| **Codex or Cursor** | Link the workspace and enable `.agents/skills`. Check the sync result and use **Copy starter prompt** in a new chat. |
| **ChatGPT or Claude Projects** | Preview a Markdown file of approved material, choose which source details to include, then save and upload it yourself. Replace it when the guidance changes. |
| **MCP clients** | Use **Settings → Agents & integrations** for setup. The local server can expose approved material across the library. Use a linked folder or file for narrower access. |

The receiving agent uses its own tools, permissions and model settings. Lrny helps identify missing access. It does not sign in to those services or execute the workflow for you.

## Try the preview

With [Node.js 24 or later](https://nodejs.org/) installed, run these commands from the project root.

```sh
npm ci
npm run preview
```

Open [the local preview](http://127.0.0.1:5180/) and select **Triage a failed build → Trace path**. The preview uses fictional data and a simulated backend. You can explore the workflow without a model account or recording permissions.

### Run the desktop app

Start with macOS 14+ or Windows 10+. After installing dependencies, run `npm run build`. The first build downloads and verifies the local media tool. Packaged apps already include it.

**macOS**

```sh
open -a "$PWD/node_modules/electron/dist/Electron.app" --args "$PWD"
```

**Windows**

```powershell
npx electron .
```

Choose **Settings → Engines** before processing real material. Use **Read screenshots** for a vision model and **Write workflows** for a reasoning model. Test each role separately. For caption-free recordings, choose **Settings → Recording** to download Parakeet v3, Cohere Transcribe 2 Nano or Cohere Transcribe 2. Optional speaker separation estimates voice groups within one recording.

## Privacy and control

- **Local library.** Recordings, procedures and project facts live in plain folders. No signup is required. Lrny includes no analytics.
- **Local processing.** Turn on **Keep everything on this computer**, select a trusted loopback model for both roles and use downloaded speech models. Verify that your model server itself runs locally. Downloads and playback links use the network.
- **Your choice of provider.** A cloud engine can receive selected screenshots and transcripts. Check the destination before processing and inspect **Sent to engines** afterward. An agent that reads a shared file can send it to its own provider.
- **Your own accounts.** Engines run on an API key you supply, Claude Code on your cloud provider account, the Codex CLI you signed in to, or a model on this computer. Lrny has no server of its own and never reads or stores a Claude.ai or ChatGPT sign-in. See [engine and account policies](docs/PROVIDER_POLICY.md).
- **Consent and evidence.** Get permission before recording, processing or sharing meetings. Capture only material you have the right to use. A site’s terms and copyright still apply to anything you record from a link. Hide secrets on screen. Screenshots can capture visible text even with field capture disabled. Speaker estimates and model suggestions need human review.

## Documentation

[Illustrated guide](docs/Lrny-User-Guide.pdf) · [Technical reference and CLI](docs/REFERENCE.md) · [Engine and account policies](docs/PROVIDER_POLICY.md) · [Security model](SECURITY.md) · [Architecture](docs/ARCHITECTURE.md)

## License

Created by **Rahul Sharma**. Copyright © 2026 Rahul Sharma.

Lrny is open source under the [MIT License](LICENSE). Personal use, company use, modification and commercial distribution are welcome. Include the copyright and permission notice with copies or substantial portions of Lrny. Contributions are welcome and entirely optional.

This release distributes source. The current desktop speech binary has an outstanding GPL redistribution requirement. See [the binary release finding](THIRD_PARTY.md#source-and-desktop-releases).

See [commercial use](COMMERCIAL.md) for examples and [third-party notices](THIRD_PARTY.md) for the separate terms that apply to bundled components and optional models.

Lrny is an independent project. Claude, Codex, ChatGPT, Cursor, Zoom, Microsoft Teams and other product names belong to their owners and appear here only to describe compatibility. No affiliation or endorsement is implied. The MIT License does not grant trademark rights in the Lrny name or logo.

## Contribute

Found a broken step or a confusing review screen? Describe the task and expected result using sample data. See [Contributing](CONTRIBUTING.md) for tests and contribution guidelines. [Report security issues privately](SECURITY.md#reporting-a-vulnerability).
