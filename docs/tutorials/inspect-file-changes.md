# Inspect file changes before accepting an agent’s work

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 04 preview](../media/tutorials/04-inspect-file-changes.webp)](../media/tutorials/04-inspect-file-changes.mp4)

**[Watch / download the MP4](../media/tutorials/04-inspect-file-changes.mp4)** · 0:14 · Recorded interactive demo

> Open Changes to review the files an agent edited, read the working-copy diff, compare the branch with main and check the new test.

Source: https://jerico.appnova.io/guide/tutorials/inspect-file-changes
Tutorial 04 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

In the Orbit Studio demo, Codex has edited the Activity filter. This tutorial shows how to review that work in Jerico before you accept it.

The Changes sidebar lists modified files and new files that are not tracked yet. Selecting filter.ts shows which lines changed in the working copy. Switching the comparison to main shows everything the branch would introduce. The last step opens the new test file to see which events the filter is expected to keep.

## Steps

### 1. Inspect the work

Codex has edited the Activity filter. Check the changes before accepting them.

### 2. Open Changes

The sidebar lists modified files and new files waiting to be tracked.

### 3. Read the diff

Select filter.ts to see which lines changed in the working copy.

### 4. Compare with main

Switch the comparison to main to see what this branch would introduce.

### 5. Inspect the test

Open the new test file and check which events the filter should keep.
