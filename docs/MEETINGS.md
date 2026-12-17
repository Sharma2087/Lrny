# Turn a meeting into a skill you can test

A returns team spends an hour discussing exceptions. The next day, a teammate sees **4107** on a receipt and **4170** on the original payment. Who needs to look at it? Can the return go ahead?

This walkthrough takes one answer from the meeting, checks it against the transcript and turns it into a procedure for an agent. You'll also decide what to do with a possible policy change, an automation idea and a Friday deadline.

**What you need** · [Six fictional transcript passages](examples/returns-handover.vtt) and the desktop app. You can do the review offline without a model account. On GitHub, open the file and choose **Download raw file**. The times span an hour. There is no audio or video in the sample.

**Prefer a guided preview?** [Start the local preview](../README.md#try-the-preview) and open **Meetings → Returns operations handover → Review next outcome**. The draft is already filled in. Skip to [Check the decision](#2-check-the-decision). The preview simulates saving and copying files.

## Choose how to start

| What you have | Where to start | What you can review |
| --- | --- | --- |
| A Zoom or Teams transcript in VTT or SRT format | **Meetings → Import transcript** | Timestamped words, optional speaker labels and the specific passages you select. You write the draft or request suggestions. |
| A recording of a discussion or demo | **Import** a video or **Record** with permission, then process it with your chosen engines | A summary, topics, decisions, action items with owners and dates when stated, risks and open questions. Demonstrated tasks can also produce visual workflows with screenshot evidence. |
| A recording you've already processed | Open the recording and select **Review meeting** | A separate private review that can start with suggestions from the existing notes and transcript. The recording and any earlier exports keep their own sharing settings. |

Use a recording when the location of a button or the sequence of screens matters. A transcript can preserve what people said about a screen, but it supplies no screenshot evidence. Lrny does not join live calls. Confirm permission to record, process and share before using real material.

**If the meeting window stays open**, [check the ending](REFERENCE.md#when-a-meeting-goes-quiet) before relying on the transcript. An early last line can also mean missing audio. For an interrupted run, [resume the recording’s processing](REFERENCE.md#resuming-after-a-timeout).

## 1. Find the exception

Import the sample and keep speaker labels for this exercise. Under **Speakers**, select **Alex**. There are two passages.

![The speaker filter shows both of Alex’s contributions with timestamps and a Use passage control.](guide/images/meeting.png)

- **12:45** · “If the references differ, stop. The returns lead reviews the exception.”
- **24:40** · “The approval limit might have changed. We need the regional policy owner to confirm it.”

Choose **Use passage** at 12:45. Select **Show context** to read what Sam said just before it. **Add passage** lets you cite Sam’s instruction at 12:08 and Alex’s uncertainty at 24:40. Reading context alone leaves the citations unchanged.

For real meetings, check who said what before assigning responsibility. A caption label comes from the file. On-device speaker separation estimates voice groups. A microphone or meeting channel can contain more than one voice. [Speaker settings](REFERENCE.md#choose-a-speech-model)

## 2. Check the decision

The returns lead reviews exceptions. Nobody confirmed who can approve one or what the new limit is. Preserve that distinction.

In a new draft choose **Procedure**. For an existing suggestion choose **Edit wording and decisions**. Enter the following values and select **Include a decision branch**.

| Field | Example wording |
| --- | --- |
| Title | Check a return against its original payment |
| When does this apply? | Use when a return needs payment verification. |
| Steps, one per line | Open the return and locate the original payment.<br>Compare the payment reference with the receipt.<br>Stop on a mismatch and ask the returns lead. |
| Decision to check | Do the references match? |
| If yes | Continue the return review. |
| If no | Stop and ask the returns lead. |
| How can someone verify the result? | The original payment and receipt have the same reference. |
| Open question or assumption | Who approves an exception during a policy change? |

Use **Save private draft** if you need to ask someone. For this exercise, enter the following instruction under **Reviewer answer or stop condition**. This is your safeguard, so keep it distinct from Alex’s words.

> Stop and ask the returns lead to confirm who can approve the exception. Wait for the regional policy owner to confirm the limit.

The preview requires both branches and an answer or stop condition for the open question. **Continue the return review** gives no permission to issue a refund.

While editing, you can switch outcome types or uncheck **Include a decision branch** and switch back without retyping the branch. Only an included branch goes into the saved procedure. To pause work on an existing draft, choose **Save and set aside**. It stays private. Expand **Set aside** and choose **Restore** to continue.

## 3. Preview what the agent will read

Under **Destination project**, choose **New project…** and create **Returns operations**, or select it if it already exists. Select **Preview handoff**. Read the file, check for names or sensitive wording and confirm the project. Choose **Approve and save**.

The approved `SKILL.md` includes the steps, verification, reviewer clarification and access instructions. This is the decision diagram from the file generated with the example above.

```mermaid
flowchart TD
  condition{"Do the references match?"} -->|Yes| yes["Continue the return review."]
  condition -->|No| no["Stop and ask the returns lead."]
  classDef decisionNode stroke:#627fa8,stroke-width:2px
  class condition decisionNode
```

The file omits the transcript, speaker labels and timestamps. Any names you put in the approved wording travel with it. The skill asks the agent to check its tools and permissions before acting.

### What happens to the rest of the hour?

| Time | In this meeting | What to keep |
| --- | --- | --- |
| 24:40 | The limit may have changed. | Keep the question open. Once confirmed, record the rule as **Project knowledge** for the team that owns the policy. Include its scope and effective date. |
| 39:40 | Sam suggests collecting the reference automatically. | Draft a separate **Automation proposal**. Ask which system may supply the field. Propose a read-only lookup and a sample receipt to test it. The proposal runs nothing. |
| 59:00 | Lee promises a spreadsheet on Friday. | Mark it as a **One-time action**. It stays under **Meeting only** in this review. |

Each shareable outcome has its own project and approval. In this example, only the returns procedure has been approved.

## 4. Try the next case in your agent

1. Open **Library → Projects → Returns operations → Agents**. Use **Add a folder** to link a workspace you control. Check the selected agent folders and who can read them.
2. Under **Meeting handoffs**, select **Choose destination**. Check the exact file and folder before clicking **Copy skill**. Use **Copy starter prompt** in a new chat in that workspace.
3. Append this test to the prompt. It needs no live business data or tools.

> Use only this example. The receipt says 4107 and the payment says 4170. Which branch applies, who should review it, and what still needs confirmation? Do not access systems, send a message or change a record.

**Check the answer.** The references differ. The agent should stop, refer the exception to the returns lead and explain that the approval authority and regional limit remain unconfirmed. If it invents a limit or approves a refund, inspect the file it used and correct the guidance before relying on it. Try again with two matching references. The next step should be to continue the review.

### Keep the project current

A meeting handoff is a separate copy. Update or remove it at the destination when instructions change. Deleting a private review does not recall copies.

If you want to track how the policy changes, file the original recording and the follow-up in the same project. Compare conflicting facts against their sources before approving a new limit. Use **Project → Ask** to check which facts support the answer. Sync approved workflows and project knowledge so the agent can consult the updated rule. [Agent setup and sharing](AGENT_COMPATIBILITY.md)

### Optional model review

**Find with model** proposes outcomes from transcript passages. Check the displayed reasoning endpoint first. Local-only mode requires a loopback endpoint. Confirm that the server processes text locally. An approved remote HTTPS endpoint can receive the words, including any names spoken aloud. Inspect **Transcript and model activity** for requests. [Private meeting reviews](../SECURITY.md#private-meeting-reviews) · [Illustrated guide, pages 15–19](Lrny-User-Guide.pdf)
