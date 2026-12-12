# What a trustworthy workflow should preserve

A reviewer should be able to answer three questions before sharing a skill. What did the demonstrator actually do? When should the agent stop? What would the selected path read or change, and where?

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
