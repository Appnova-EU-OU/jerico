# Compare independent agent findings with Orchestration Clash

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 05 preview](../media/tutorials/05-orchestration-clash-compare-findings.webp)](../media/tutorials/05-orchestration-clash-compare-findings.mp4)

**[Watch / download the MP4](../media/tutorials/05-orchestration-clash-compare-findings.mp4)** · 1:34 · Recorded interactive demo

> Give three agents the same bug in separate worktrees, collect their independent reports, compare the evidence and agree on one fix.

Source: https://jerico.appnova.io/guide/tutorials/orchestration-clash-compare-findings
Tutorial 05 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

In the Orbit Studio demo, the Activity feed shows one event twice after a reconnect. Instead of asking a single agent, the Orchestrator starts an Orchestration Clash: three agents start from the same commit, each in its own Git worktree, and investigate independently.

Each worker traces event evt-17 from the server to the Activity feed. You read the group recap, inspect the terminals one at a time and then side by side, and count sends and listeners separately. Removing the old listener leaves one row per event. The agreed fix and its acceptance test are recorded as SPEC-R2.

## Steps

### 1. One event, two rows

The Activity feed repeats an event after reconnecting. Where does the duplicate come from?

### 2. Separate the work

Three agents start from the same commit in separate worktrees.

### 3. Collect independent reports

Each worker traces evt-17 from the server to the Activity feed.

### 4. Compare the evidence

Inspect individual terminals, then compare them side by side. Count sends and listeners separately.

### 5. Agree on the fix

Removing the old listener leaves one row per event. SPEC-R2 records the fix and its acceptance test.

## FAQ

### What happens when two agents disagree?

Agent Clash lets the Orchestrator replay each report against the same code. In the invoice demo, a failed write followed by a retry leaves zero rows. Two overlapping writes leave two. The fix passes only when both tests produce exactly one invoice.

### Which agents can I run together?

Jerico can coordinate Claude Code, Codex, Antigravity, OpenCode and other supported tools installed on your machines. Agents can work in separate Git worktrees and share a starting revision.
