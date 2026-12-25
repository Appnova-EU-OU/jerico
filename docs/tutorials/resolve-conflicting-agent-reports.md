# Resolve conflicting agent reports with Agent Clash

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 14 preview](../media/tutorials/14-resolve-conflicting-agent-reports.webp)](../media/tutorials/14-resolve-conflicting-agent-reports.mp4)

**[Watch / download the MP4](../media/tutorials/14-resolve-conflicting-agent-reports.mp4)** · 0:18 · Official short recording

[EN captions](../media/tutorials/14-resolve-conflicting-agent-reports.en.vtt) · [TR captions](../media/tutorials/14-resolve-conflicting-agent-reports.tr.vtt)

> Three agents disagree about a billing bug. Reproduce both failures on one revision, then hand two acceptance tests to a developer and verify the fix.

Source: https://jerico.appnova.io/guide/tutorials/resolve-conflicting-agent-reports
Tutorial 14 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

Three agents investigate the same invoice bug in separate worktrees and disagree: Claude finds duplicate invoices and Codex finds missing ones. Instead of choosing one report, Jerico reruns both scenarios on the same revision. A failed write followed by a retry leaves zero rows, and two overlapping writes leave two.

In a second round, each reviewer repeats the case it missed, which shows why their first reports disagreed: sequential deliveries leave one row, overlapping deliveries leave two. OpenCode then receives two acceptance tests that must both leave one row. Its fix saves the receipt and the invoice together, with a unique ID that prevents duplicates. Jerico reruns both tests, and each now leaves exactly one invoice.

## Steps

### 1. Compare the reports

Three agents test the same invoice in separate worktrees. Compare the number of rows each one finds.

### 2. Repeat both failures

Jerico reruns the two scenarios on the same revision. One leaves zero rows and the other leaves two.

### 3. Cross-check the evidence

Each reviewer now repeats a case they missed. They can see why their first reports disagreed.

### 4. Timing matters

Sol delivers the same invoice twice. Sequential deliveries leave one row. Overlapping deliveries leave two.

### 5. Set a clear target

OpenCode gets two acceptance tests. Both must leave one row before Jerico can accept the fix.

### 6. One fix for both

OpenCode saves the receipt and invoice together. A unique ID prevents duplicates.

### 7. One invoice, one row

Jerico reruns both tests. Each now leaves exactly one invoice.

## Transcript

Three agents investigate the same invoice bug. Claude finds duplicates. Codex finds missing invoices. Jerico reproduces both failures on the same version. The agents rerun the cases they missed. OpenCode gets two failing tests and a clear target. The fix saves the receipt and invoice together. Jerico retests both cases. Both pass. One row per invoice, every time.

## FAQ

### What happens when two agents disagree?

Agent Clash lets the Orchestrator replay each report against the same code. In the invoice demo, a failed write followed by a retry leaves zero rows. Two overlapping writes leave two. The fix passes only when both tests produce exactly one invoice.
