# Verify a reconnect regression test

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 10 preview](../media/tutorials/10-verify-reconnect-regression.webp)](../media/tutorials/10-verify-reconnect-regression.mp4)

**[Watch / download the MP4](../media/tutorials/10-verify-reconnect-regression.mp4)** · 0:32 · Recorded interactive demo

> Ask for three reconnects followed by a single event, follow the Codex worker in its worktree, and confirm that one event creates one Activity row.

Source: https://jerico.appnova.io/guide/tutorials/verify-reconnect-regression
Tutorial 10 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

A fix only counts if it holds up. This tutorial repeats the reconnect three times in a row and then sends a single event. If an old listener were left behind, that event would create a duplicate row.

You open the Codex worker in its own worktree to watch the regression test run, check that exactly one listener is active after each reconnect, and read the verdict in the terminal: one delivery of evt-17 creates one Activity row.

## Steps

### 1. Repeat the reconnect

Ask for three reconnects followed by a single event. A leftover listener would duplicate the row.

### 2. Follow Codex

Open the worker in its own worktree to see the regression test run.

### 3. Count the listeners

After each reconnect, there should still be exactly one active listener.

### 4. Check the result

One delivery of evt-17 should create one Activity row. Check the verdict in the terminal.
