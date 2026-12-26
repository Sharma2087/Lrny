# Using approved Lrny material in existing projects

Local skill locations reviewed against official documentation on 13 December 2026. The receiving client controls which skills it loads, which tools it can use and where it sends context. Earlier client rehearsals are recorded below.

| Destination | How the person and agent use the material |
| --- | --- |
| Codex working in a local project | Open the linked project folder. Codex discovers `.agents/skills/<name>/SKILL.md` from its working directory up to the repository root. The name and description support automatic selection. Use `$skill-name` or the skill selector to request it explicitly. Personal skills use `~/.agents/skills`. Workspace policy can restrict skills. [OpenAI agent skills](https://developers.openai.com/codex/skills) |
| Claude Code working in a local project | Open the linked folder and ask for the reviewed task, or use `/skill-name`. Claude loads the description for matching and reads the instructions on use. The project directory is `.claude/skills/<name>/SKILL.md`. Managed policy can restrict visibility and invocation. [Claude Code skills](https://code.claude.com/docs/en/skills) |
| Cursor Agent working in a local project | Open the linked project and start Agent. Cursor discovers `.agents/skills` and `.cursor/skills`, and reads Claude-compatible paths too. Type `/` and search for the skill to attach it to a message. Local personal folders do not automatically appear in cloud sessions. A remote agent needs its own authorized copy or distribution route. [Cursor skills and scopes](https://cursor.com/docs/skills) |
| ChatGPT Projects and Work | Add the approved Markdown to the intended hosted project’s sources, then ask a new project chat to use it. A downloaded Markdown snapshot needs replacing after a change. In Work, an explicitly attached local project folder can supply files under the active permissions. Continuing a conversation across devices does not upload the whole folder. Tenant policy controls remote access to local equipment. [OpenAI Projects](https://learn.chatgpt.com/docs/projects) · [Workspace control boundaries](https://learn.chatgpt.com/docs/enterprise/roles-and-workspace-permissions) |
| Claude Projects | Add the reviewed Markdown to *Project knowledge*. New chats in that project can use those sources. The creator controls the project audience subject to the organization’s settings. A file added to knowledge supplies context. Installing a custom skill in Claude is a separate user action. [Claude project knowledge and sharing](https://support.claude.com/en/articles/9519177-how-can-i-create-and-manage-projects) · [Custom Claude skills](https://support.claude.com/en/articles/12512198-how-to-create-custom-skills) |

Use your existing account in the agent where you work. Linking a folder writes local files. The agent decides what it loads and what it sends to its model. Lrny can process the original recording with a different engine, including local models. Review [processing and account options](../README.md#do-i-need-another-subscription) before choosing.

### Choose what the agent should receive

- **A workflow and the rules behind it.** Use **Project → Agents → Sync now**. Check for skipped items. When both skills sync to the same agent folder, the workflow names the project knowledge skill’s `SKILL.md`. That file links to `references/KNOWLEDGE.md` for the full set of approved facts, risks and sources. Ask the agent to cite relevant fact IDs, flag conflicting rules and check access for the chosen steps. Later approvals can update linked skills.
- **One decision from a meeting.** Choose a project during review, preview the file and approve it. Under **Meeting handoffs**, use **Choose destination…**, inspect the folder and choose **Copy skill**. A procedure can include a decision diagram, a verification check and your stop condition. The single `SKILL.md` omits the original transcript, speaker fields and screenshots. Check the wording for private details before sharing. [Try the returns example](MEETINGS.md#4-try-the-next-case-in-your-agent)
- **A point-in-time copy.** Meeting skills, exported decision records and uploaded project files need replacing or removing at their destinations when guidance changes. Unlinking a workspace does not recall a copied file.

#### Start a chat with the right copy

1. Open **Preview skill → Project agents** on an approved workflow. Lrny keeps that workflow selected. You can also go directly to **Project → Agents**. Check that the linked path is the folder you opened in your agent.
2. The checkboxes control which folders receive files. The selectors below them choose what to reference in this prompt. Select **Claude Code** or **Codex or Cursor**, then a workflow or **Project knowledge only**. A single available option appears as text. Check the path and whether the project rules are included.
3. Choose **Copy starter prompt**. Lrny checks the selected files, workflow version, source membership and any included knowledge against the project. If it cannot verify the copy, use **Sync now** and inspect the skipped items. Keep a teammate’s edits and resolve them together before retrying. Check the destination again if files changed after copying.
4. Paste into a new chat in that folder and add an example. The prompt names the exact relative file and asks for a plan without calling an external service. It omits the absolute path and recording text. The files the agent reads may still contain quoted evidence. Ask which file it read and check the answer.

If a skill folder becomes unavailable, Lrny leaves it out of new starter prompts. Restore the original folder and use **Sync now**. Lrny rechecks which copies it owns and whether they were edited before updating them. Review anything skipped.

**Files synced** confirms the last write. Skill discovery, tool access and execution happen in the client. When two skills share a name, an explicit file path can disambiguate them if your client permits workspace reads. Follow workspace policy if the skill or file is disabled. [Claude Code skill precedence](https://code.claude.com/docs/en/skills) · [Codex skill scopes](https://learn.chatgpt.com/docs/build-skills)

### Ask the agent about gaps in an approved workflow

Open the workflow’s question count and select **Ask project agent**. Save just the questions the agent should investigate. Keep screenshots off unless they are necessary and safe to share. The export is a separate copy and can be indexed by tools that watch its folder.

Ask the agent to read `QUESTIONS.md`, cite current project sources, request permission before using connections and return the requested JSON. In the same workflow version, choose **Paste agent reply** and verify each proposed answer. Lrny does not connect to the chat or grant the agent access. [Review steps and limits](REFERENCE.md#check-questions-against-a-project)

### Checking the receiving agent’s access

1. Open the approved project's linked workspace and use **Copy starter prompt**. Read the selected workflow's **Service access** section and `references/access.json`. The project knowledge skill also indexes identities used by approved workflows in the project. MCP clients can request the same project index with `get_project_knowledge({project, includeServices: true})`.
2. Inspect the current session's tool inventory. Map the actual service, operation and resource, and establish which account, environment, cluster or namespace applies. Seeing `kubectl` in a recording provides evidence about the demonstrated tool. The receiving agent might instead have a Kubernetes MCP server or require a person to provide the logs.
3. With Lrny MCP enabled, call `check_workflow_access` with the workflow slug and the linked manifest’s project identifier. Both calls check that the source recordings still belong to the requested project. The result includes the version and step requirements. For the comparison, pass the returned version and bounded capability descriptions. For a full path, read `get_workflow` with `format: "json"` and pass ordered `edgeIds` from start to end. Before a decision, check just the needed `stepIds`. Use one selector per call. A full path returns `selection.confirmSteps` for consequential actions and `selection.clarifySteps` for unresolved requirements. Mark the inventory complete only after checking the available tools. A capability's `targetConfirmed` describes its verified binding for this run. When the recording omitted a component or scope, also name the specific steps the user or trusted configuration bound to that target in `confirmedSteps`. Send names and operations only.
4. Present the checks and the outstanding question. **Available** identifies a matching capability. **Missing** identifies a capability absent from a complete inventory. **Unverified** covers incomplete information, conflicts and ambiguous bindings. Recheck authorization for a new read scope and confirm the exact target and effect before changing, sending or running anything. When the owner can clarify something reusable, the agent can file a workflow question with `report_gap`. Runtime access results stay in the receiving session.

Exact web origins identify custom deployments. Gmail's documented public web origin and API endpoint share a provider identity, with account and operation checks still required. A second origin, a recording of a sign-in, or a tool with a similar name does not establish a binding. [Google Gmail API](https://developers.google.com/workspace/gmail/api/reference/rest) · [Gmail web sign-in](https://support.google.com/mail/answer/8494)

The local rehearsal exposed two synthetic read tools to Codex and Claude Code. Both clients discovered three required operations and reached the same comparison: Gmail message read available, Kubernetes log read available, Kubernetes deployment write missing. Codex used its app-server tool registry and call interface. Claude Code used a scripted loopback model and its actual MCP tool loop. Neither test contacted Gmail, Kubernetes or a hosted model.

### Step guidance and feedback

For “Where do I check this?”, open **Step guide → Copy prompt** in Lrny. Paste it into the agent chat for the linked workspace. Even before you approve any project facts, a synced workflow has `SKILL.md`, `workflow.json` and `references/access.json`. Check the project, revision, step and branch. If the copy is unavailable or mismatched, sync again before following it.

When the project also has an approved knowledge skill, use that for rules and exceptions. Its `references/GUIDE.md` lists approved steps, branches, controls, expected results, access requirements and links by fact ID to `references/KNOWLEDGE.md`. It appears on sync when the project has an approved fact and eligible steps. Verify the branch against the current workflow graph. A folder-only agent can read those files. It cannot submit a report through the folder.

With the optional local Lrny MCP server, use `get_project_knowledge` with `project`, `includeGuide: true` and optional search words in `query`. The index returns up to 40 matching steps. For one step, pass the exact identifiers from the approved workflow. This example uses fictional IDs.

```json
{"project":"build-team","guideStep":{"workflow":"triage-a-failed-build","version":1,"node":"n2"}}
```

This focused lookup returns the step and its approved lessons. It rejects a different version or project. Check project-wide rules separately. Use `check_workflow_access` with the session’s actual capabilities. Ask which connection and scope to use if they are unclear. A walkthrough should explain what to do without performing the action.

For an unanswered workflow question, use `report_gap` with permission. In Lrny, check what is missing and answer the workflow question. To keep an answer as a project rule, use **Approve my answer** on an open question in **Project → Ask**. These are separate ways to contribute.

After a successful run, ask the user before submitting a short lesson through `report_workflow_result`. Keep tool approval enabled in the host. Example arguments follow.

```json
{"project":"build-team","slug":"triage-a-failed-build","version":1,"stepId":"n2","outcome":"success","lesson":"Match the job ID before reading the failure log.","observation":"The job ID on the log matched the selected build."}
```

Omit logs, sensitive identifiers and credentials. The owner can dismiss the proposal or turn it into a draft. Approval is a separate step in Lrny. Without MCP, enter the lesson under **Project → Knowledge → Add knowledge → Successful run**.

### Model availability

Use the receiving client’s model picker to check what your plan and organization allow. Skill files can stay in the project when you change models. Retest the same exception when you switch, since tool access and the chosen action can change. See the provider catalogs for [OpenAI](https://developers.openai.com/codex/models), [Anthropic](https://platform.claude.com/docs/en/models/overview) and [Cursor](https://cursor.com/docs/models-and-pricing).

### Processing and permissions

The December 1 review distinguishes local, CLI-managed authentication from third-party product sign-in and identifies the agreements to verify before a rollout. [Provider policy review](PROVIDER_POLICY.md)

Publishing a skill writes approved files into the selected folder. Workspace knowledge can include in-project speakers and cited passages. The hosted-file preview offers independent switches for assigned task owners and source attribution, both initially off. Names in the approved wording itself are visible in the preview. A teammate’s edited skill is preserved and excluded from the suggested starter prompt until the conflict is resolved. A receiving agent may transmit material when it reads, indexes or uses that folder. Use a project with the right audience. Granting permission to generate a local file does not itself grant permission to record a meeting, upload files, or execute a procedure in another application.

- For background Claude processing, choose the direct Anthropic API with a Console key, or the official Claude Code CLI with a configured cloud provider. The CLI adapter uses bare mode, disables tools, checks for one recognized cloud route, and strips direct Anthropic key/token overrides. Legacy configurations that only have a Claude.ai subscription login require a new explicit processing choice. People can continue using their own subscriptions inside Claude Code to consume approved skills. [Anthropic credential policy](https://code.claude.com/docs/en/legal-and-compliance) · [Supported programmatic authentication](https://code.claude.com/docs/en/headless) · [Cloud routing](https://code.claude.com/docs/en/env-vars)
- For an OpenAI-compatible or Anthropic API connection, choose the intended server, then save its key beside that server’s address in **Settings → Engines → Connections**. Screenshot reading and workflow writing can each use a different server and credential. Keys stay outside skill files and project exports. Older saved provider keys work at the vendor’s official API origin. Hosted servers require HTTPS.
- Codex documents `codex exec` for scripted use and CLI-managed ChatGPT or API authentication. Each user configures access on their own computer. For unattended service or CI deployments, select the documented automation credential appropriate to the organization. Tenant login, workspace restrictions and provider billing apply. [Codex authentication](https://developers.openai.com/codex/auth) · [Noninteractive mode](https://developers.openai.com/codex/noninteractive)
- Cursor consumes the project files under the user’s own account and organization policy. Cursor documents backend processing even for bring-your-own-key usage. Privacy Mode affects retention and training, with stated investigation and model-specific exceptions. [Cursor data use](https://cursor.com/data-use)
- Automated coverage can establish file layout, approval checks, private-source exclusion, routing and structured replies with synthetic clients. A tenant administrator controls accepted providers, sharing, identity, model access and retention. A rehearsal in an authorized client should verify that the agent selects the intended skill, cites the correct reviewed rule and stops when an exception requires a person.

### What a consuming agent received in the local rehearsal

The fictional support team approved a refund exception rule. A matching receipt follows the normal review. A mismatch pauses for the duty lead. A private meeting passage stayed in the review. The linked project also held a build-triage workflow with a graph and a separate project knowledge skill.

| Check | Observed result |
| --- | --- |
| Codex CLI 0.166.0, clean project and disposable profile | The official app server listed all three exported skills. Selecting the meeting skill put the approved mismatch branch and verification step in a request to a loopback test receiver. The private passage was absent. |
| Claude Code 2.1.318, clean project and disposable profile | Initialization with the test project explicitly attached listed all three skills. Invoking the meeting skill by its slash command expanded the approved branch and verification step into a request to a loopback receiver. The private passage was absent. |
| Cursor CLI, disposable workspace | The client required approval for its optional local MCP connection. After approval, it enumerated workflow search, workflow detail, project knowledge and the owner-question tool. These tools cover reviewed workflow and fact data across the selected library. Private meeting handoffs only reach a linked workspace via their separate copy action. Native Cursor skill discovery is documented; live Cursor agent selection and execution were outside this rehearsal. |
| ChatGPT and Claude hosted projects | A real local Markdown file was generated and the app's project-source and starter-prompt flows were exercised with fixtures. Upload and model behavior inside a signed-in tenant remain unverified. |

Both clients also loaded the complete build-triage skill (including its Mermaid graph, conditional branch and low-confidence stop) and the project knowledge skill (including the rule, duty lead and references file).

All six request checks used local simulated model replies to verify exactly what each client placed in context. Model judgment, team-specific permission enforcement and execution in a live business system require separate acceptance testing. The skill files grant no permission to modify an external system.

In that earlier rehearsal, the signed Mac app and restored development build each passed 30 checks with 15 screenshots, including byte-for-byte verification of the hosted-file preview. The complete test suite passed 531 tests and skipped one optional speech-model test in the isolated profile. Cursor enumerated tools from the signed app. A separate local client read the approved workflow branch and the duty-lead rule through its packaged connection.
