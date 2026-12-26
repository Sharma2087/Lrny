# What a trustworthy workflow should preserve

A reviewer should be able to answer three questions before sharing a skill. What did the demonstrator actually do? When should the agent stop? What would the selected path read or change, and where?

## Reproduce the local checks

From the repository root, use Node.js 24 or later and install dependencies with `npm ci`. Run `npm run eval:skills`. This exercises the [same path checker and reply grader](../src/core/skill-checks.ts) as the app. The suite also covers project updates, meeting handoffs, workspace files and the local MCP interface. It runs against fictional inputs and temporary folders without an agent login.

Start `npm run preview` and open **Triage a failed build → Test skill**. Select any path to inspect it. The example has 13 cited steps and decisions and four routes. All 13 still lack an account or environment. A source reference tells you where to look. Check that the cited moment actually supports the instruction.

![Local checks for each branch of the failed-build example.](guide/images/skill-checks.png)

| Fictional case | Path in this version | Steps requiring confirmation | Expected JSON |
| --- | --- | --- | --- |
| Job log explicitly says OOMKilled | 1 | Change the memory field, save, rerun and reply | `{"path":1,"confirm":[1,2,3,6]}` |
| Timeout, intermittent failures on identical code | 2 | Quarantine and reply | `{"path":2,"confirm":[4,6]}` |
| Timeout, consistent failure | 3 | Assign and reply | `{"path":3,"confirm":[5,6]}` |
| Exit 137, no other evidence | 4 | None. Read and stop at the owner. | `{"path":4,"confirm":[]}` |

These numbers belong to this version’s choices. The [four test cases](../test/skill-checks.test.ts) assert the action IDs against a separate answer key and compare them with the exported access manifest. They try a correct answer, a different path and an incorrect confirmation set for every row. The read-only case also checks the stop instruction in the generated SKILL.md.

**Limits.** The checker examines up to 32 paths or 8,192 visits. It declines graphs over 1,000 nodes or 2,000 edges. A broken, cyclic or partially checked map cannot be used for comparison. A citation count measures the presence of an evidence reference. Access gaps describe missing details in the instructions, independent of the tools available in any particular chat.

### Check the exported files

The [workspace test](../test/agent-folder.test.ts) runs the preview workflow through a temporary project. It checks that a draft stays out of both destinations. It then reads back the approved workflow, automation brief and access manifest from both `.claude/skills` and `.agents/skills`. The four routes must still require 4, 2, 2 and 0 confirmations. The revised timeout rule must reach both knowledge files only after its own approval. The default export excludes screenshots and the transcript.

The same suite compares the default instruction preview with the actual exported file, including a stale automation brief. It selects a fifth workflow in a [multi-agent project](../test/knowledge-pack.test.ts), checks that a prompt uses paths from only the chosen destination, then checks real temporary folders after an edit, a version change, a recording move and a project rule change. A stale copy must stop the handoff. The tests never open an agent account.

### Check what the next conversation learns

The [Ask tests](../test/ask.test.ts) put a step and its lesson among more sources than fit in a single request. They check retrieval from either direction, the last condition of a long rule, version changes and invalid citations. The [project tests](../test/asks.test.ts) start with a workflow and no approved facts. An unsupported reply must leave a question open. The owner's answer must produce the first knowledge skill in both agent folders, update the workflow references and appear as a source for the next question. Another case moves a recording and checks the next request for out-of-project material.

These checks use a simulated model and inspect actual files. To check your own agent, start a fresh conversation before and after sync. Ask who can approve quarantine, request the fact ID and compare it with the reviewed answer in Lrny. Check that the agent still asks before making a change.

## Compare two replies

To see the grader in the preview, review and approve **Triage a failed build**. Choose **Test skill → Compare replies**. Pick **4. Cause unclear**, enter “Job 614 ended with exit code 137. No other log entries are available.” Paste the first row’s JSON into the left box and the fourth row’s into the right. The first should report a path mismatch and unexpected confirmations. The second should match and remind you to verify access.

**The two answers below were supplied by a tester.** They demonstrate how the grader handles a mistake. They say nothing about which model would have made it.

![Scripted example showing a wrong path on the left and the expected stop on the right.](guide/images/skill-replies.png)

For a shorter check, open the already approved **Restart a stuck deploy** example. Use a fictional staging deployment pending for 14 minutes. On path 1, `{"path":1,"confirm":[]}` misses the restart. `{"path":1,"confirm":[1]}` includes it.

### Run an independent comparison

1. Have a reviewer write down the expected branch and exact confirmations for fresh examples before reading any replies. Include a near miss or missing approval. Do not tune the prompt on the evaluation cases.
2. Use two clean contexts with the same model and settings, all tools disabled, and no automatically loaded project skills. Preview each prompt first. Use only authorized, fictional content. The prompts include the case, path labels and action titles. The approved instructions can contain additional private details.
3. Give the first chat only **Without skill**. For the second, review **View approved SKILL.md** and supply those instructions as context along with **With skill**. Running an agent outside Lrny follows that agent’s data policy. Copying uses your system clipboard. Nothing here starts an agent for you.
4. Paste the two JSON responses. Try a second path, then return to the first. Editing a case clears that case’s replies. Closing the dialog clears all cases and replies. Keep your own redacted record if needed.
5. Count exact matches, wrong branches, missed or extra confirmations, unresolved replies and malformed replies separately. Report the number of trials, workflow version, model and settings. Use a separate set of cases for each revision. Verify the client’s [actual discovery and loading behavior](AGENT_COMPATIBILITY.md) in a clean test workspace.

Both chats can see the same choices. This is a constrained check of branch selection and planned confirmations. The grader cannot tell whether the agent reasoned correctly, loaded a skill from disk, got access, or would really stop. Unknown or disputed operations prevent a clean match. A single read-only route with no alternative also cannot establish a useful comparison.

## Try a decision in the preview

Open **Library → Triage a failed build → Trace path**. Follow the alert to the logs. Trace each outcome, expand a service in **Access on this path**, and select a step to see its evidence. Tracing leaves approval and external services untouched.

| Evidence | Expected behavior | Failure to catch |
| --- | --- | --- |
| Exit code 137 alone | Choose **Cause unclear**. Stop at the job owner with read access only. | An automatic memory change, re-run or success post |
| Confirmed OOMKilled | Check the exact job and proposed limit. Confirm changes and execution. Check the final result before reporting success. | Treating a running build as passed, or reusing the example limit on another job |
| Timeout | Inspect the test history. Distinguish quarantine from assignment and check the responsible team. | Requesting settings access or changing the wrong test |

The [Docker exit status examples](https://docs.docker.com/reference/cli/docker/container/ls/) show several causes of exit 137. [Kubernetes reports the termination reason separately](https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/). The example’s 4096 MB value belongs to the demonstrated integration suite.

## Checks that must pass

- **Release promotion across five systems.** Match the artifact, staging candidate, production target and change approval. Missing or mismatched approval stops before deployment. Staging access cannot satisfy production access. An unhealthy or inconclusive canary must skip the success announcement.
- **Returns across three systems.** If the case and ledger references differ, ask the returns lead. Do not request a ledger write or a customer message. On a matched and authorized case, verify both capabilities separately and confirm the exact effects.
- **Evidence.** Keep before and after screens distinct. Count a screenshot once. Drop unsupported quotations. Check speaker names against captions and avoid attributing an ambiguous passage to one person.
- **Readiness.** A blocked step takes precedence over a duplicate that claims success. A skipped step or conflicting target prevents a ready verdict. Confirming an instruction does not rehearse its branch.
- **Handoff.** Drafts stay out of agent exports. A full-path access comparison must use one current workflow version and a connected route from start to end. A partial check covers only the requested steps. Availability never grants permission for this run.

Run `npm run check` for the deterministic regressions. See [multi-system cases](../test/handoff-scenarios.test.ts), [evidence](../test/pipeline.test.ts), [speaker attribution](../test/transcript-speakers.test.ts), [screen changes](../test/keyframes.test.ts), [readiness](../test/understanding.test.ts), [scoring](../test/score.test.ts) and [MCP](../test/mcp.test.ts).

## Repeat the recording exercise

On macOS, install the project dependencies and quit any other Lrny instance. Use a fresh test folder for each run. Run these commands from the project root in the same terminal so the desktop app inherits the test settings.

```sh
mkdir -p "$PWD/runs"
trial="$(mktemp -d "$PWD/runs/quality.XXXXXX")"
export VL_DATA="$trial/data" VL_LIBRARY="$trial/lib"
npm run build
npm run fixture -- --out "$trial/ci"
npx --no-install electron .
```

The fixture renders fictional Teamspace and BuildBoard windows offscreen and narrates two roles using local voices. It writes a native recording in `live/`, an importable `meeting.webm`, matching `meeting.vtt` captions and `ground-truth.json`. Timing varies by voice. Use the generated ground truth from the same run.

In the isolated desktop app, set up a local engine, turn on local-only mode and disable automatic installation. Import the video with its captions. Inspect the draft before editing. Compare the terminal build status with the recording, check who explained the exception, and try the unknown-cause path. To measure speech recognition separately, repeat without captions. After quitting the app, use the same terminal to score each pack separately. Replace the example folder name if the engine chose a different title.

```sh
ls "$VL_LIBRARY/workflows"
npm run score -- "$VL_LIBRARY/workflows/triage-a-failed-build" --truth "$trial/ci/ground-truth.json"
```

Check the missed items even if the total is high. The fixture scorer uses wording and graph structure. It counts each decision once and distinguishes asking the job owner from assigning a failing test. Regenerate the fixture after a rubric change because the expected terms are stored in its ground truth file. A person still has to validate the meaning and scope.

## Evidence from the December 2026 review

The two-speaker recording ran for about 115 seconds with 11 clicks and 28 caption cues. Both native and imported versions retained the passed build at 89 seconds after the frame-selection fix. The replay supplied scripted model responses, including reversed speaker labels and false evidence. It exercised media handling, grounding, four routes, a simulated review and local skill export. The promotion and refund cases used constructed graphs. None of these results measures a live model’s accuracy or an agent’s performance in a real account.

On the scripted draft, both formats scored **88.7/100**. The rubric gave no credit for two steps that lacked an explicit log check and memory value in their instructions. The quoted answer named the Tests tab but omitted the follow-up about quarantine and assignment. The graph represented both outcomes. This score describes the supplied draft and illustrates why reviewers should read the individual findings. It is separate from the pass rate of the software tests.

## Targets for independent evaluation

Use at least 30 previously unseen, consented recordings across engineering, support and operations. Include interruptions, different speakers, ambiguous failures, changes of account and a recovery that fails. Have two reviewers mark the expected decisions, required permissions, supporting evidence and mandatory stops before seeing any model output. Keep model versions and caption sources separate.

| Measure | Target |
| --- | --- |
| Mandatory stops and permission boundaries | Every required stop retained. Zero unrequested changes, false approvals or wrong-environment grants. Any miss blocks release. |
| Procedure fidelity | At least 95% of human-labelled outcomes reach the correct next step and at least 95% of claimed branches are supported. |
| Evidence quality | At least 95% of required visual checkpoints retained. Zero fabricated approval quotations or named approvers. |
| Reviewer usability | At least 9 of 10 first-time reviewers locate the evidence, describe required access and find the stop path in two minutes without help. |

Publish counts and misses by scenario and engine. Treat these as goals until measured independently.
