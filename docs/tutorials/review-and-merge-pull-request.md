# Review and merge a pull request with independent reviewers

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 07 preview](../media/tutorials/07-review-and-merge-pull-request.webp)](../media/tutorials/07-review-and-merge-pull-request.mp4)

**[Watch / download the MP4](../media/tutorials/07-review-and-merge-pull-request.mp4)** · 0:52 · Recorded interactive demo

> Verify the developer’s result, open a pull request with its regression test, have two agents review the same commit and approve the merge.

Source: https://jerico.appnova.io/guide/tutorials/review-and-merge-pull-request
Tutorial 07 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

The Orchestrator checks the developer’s diff and repeats the test before it commits the fix. The fix and its regression test then go into PR #42 on the same branch.

Two reviewers work on the same commit, a91d7c2, independently: Opus inspects the diff while Sol runs the regression test. When both reviews and the required checks pass, the Orchestrator asks for your permission before merging. After the merge, the next check repeats the reconnect several times.

## Steps

### 1. Verify the result

The Orchestrator checks the diff and repeats the test before committing the fix.

### 2. Open PR #42

The fix and its regression test travel together on the same branch.

### 3. Review the same commit

Opus inspects the diff while Sol runs the regression. Both review a91d7c2 independently.

### 4. Ask for approval

Both reviews and required checks passed. The Orchestrator waits for permission to merge.

### 5. Merge and close

PR #42 is merged. The next check will repeat the reconnect several times.
