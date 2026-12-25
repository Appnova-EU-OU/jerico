# Automate GitHub issue fixes with Automations (Flow)

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 11 preview](../media/tutorials/11-automate-github-issue-fixes.webp)](../media/tutorials/11-automate-github-issue-fixes.mp4)

**[Watch / download the MP4](../media/tutorials/11-automate-github-issue-fixes.mp4)** · 0:30 · Official short recording

[EN captions](../media/tutorials/11-automate-github-issue-fixes.en.vtt) · [TR captions](../media/tutorials/11-automate-github-issue-fixes.tr.vtt)

> Turn a Duty Inbox finding into a Flow: three agents verify the bug, you approve the fix, and a reviewed pull request waits for your merge.

Source: https://jerico.appnova.io/guide/tutorials/automate-github-issue-fixes
Tutorial 11 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

This tutorial follows GitHub issue #43 from the Duty Inbox to a pull request. The Orchestrator first schedules a daily check for open GitHub issues, so new issues appear in the Duty Inbox. Issue #43 reports that a project still shows the previous project’s activity after a switch.

In Automations, you open the Templates tab and use the “Fix, then ask me” template. You enter the Duty Inbox finding’s ID in the Trigger step, pick a review team for Verification Clash and choose a fixer and a repository for the Fix step. Simulate traces the route without starting workers and stops at the Human decision step, before any code is edited. Publish revision then saves version one without starting it, and you preview that version and click Run once for issue #43.

Opus checks the rule, Sol traces the cache key and Neon reproduces the bug: two projects share one cache key. The run then waits at Human decision until you approve it under Runs, before any code is edited; rejecting it ends the run with no changes. After approval, Issue Fixer gives each project its own cache key, two reviewers check the same revision, and a smoke check switches to an empty project and back while the row count goes from 1 to 0 to 1. PR #44 opens, and you decide when to merge.

## Steps

### 1. From issue to PR

Three agents verify the bug. You approve the fix before anyone edits code.

### 2. Load the project

Jerico reads the project plan and recent activity before setting up the automation.

### 3. Schedule a daily check

The Orchestrator sets up a daily GitHub check. New issues will appear in the Duty Inbox.

### 4. Pick issue #43

The previous project’s activity is still visible after a switch. This report will start the flow.

### 5. Choose a template

Under Templates, use “Fix, then ask me”: verification, your decision, review, smoke check and pull request.

### 6. Choose the trigger

Enter the Duty Inbox finding’s ID in the Trigger step.

### 7. Pick a review team

Choose a review team for Verification Clash. Its readers check the report independently and a lead judges.

### 8. Assign the fix

Choose a fixer and a repository for the Fix step. It only starts after your approval.

### 9. Simulate first

Click Simulate. The trace should stop at the Human decision step, before any code is edited.

### 10. Run version one

Click Publish revision, then Preview v1 to run and Run once for issue #43.

### 11. Find the cause

Opus checks the rule, Sol traces the cache key and Neon reproduces the bug. Two projects share one key.

### 12. You control the edit

Under Runs, click Approve decision to start the fix. Reject ends this run with no code changes.

### 13. Isolate project data

Issue Fixer gives each project a separate cache key. Two reviewers check the same revision.

### 14. Watch the row count

Switch to an empty project and back. The count changes from 1 to 0 and back to 1.

### 15. PR #44 is ready

Both reviews and the smoke check passed on the same revision. You decide when to merge.

## Transcript

Follow issue #43 from the inbox to a pull request. The flow needs your approval to edit code. Schedule a daily check for open GitHub issues. Issue #43 shows the previous project’s data. Start with “Fix, then ask me” and select the finding. Choose a review team, a developer and a repository. Simulate the approval step before publishing. Publish v1, preview it and run it once. Three reviewers trace the bug to a shared cache key. The flow waits for approval before any edits. Each project gets its own cache key. Switching projects now shows 1 → 0 → 1 rows. PR #44 is open. You decide when to merge.

## FAQ

### Can I require approval before an agent edits code?

Yes. In Automations (Flow), the “Fix, then ask me” template puts a Human decision step before the fix. In the GitHub issue demo, three agents verify the finding. Your approval starts the fix, followed by independent review and a smoke check. You still decide when to merge the pull request.
