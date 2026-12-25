# Compare Codex, Claude Code and Antigravity terminals

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 01 preview](../media/tutorials/01-compare-agent-terminals.webp)](../media/tutorials/01-compare-agent-terminals.mp4)

**[Watch / download the MP4](../media/tutorials/01-compare-agent-terminals.mp4)** · 0:22 · Recorded interactive demo

> Watch Codex, Claude Code and Antigravity work on the same replay bug in three recorded terminal sessions, each adding a different check.

Source: https://jerico.appnova.io/guide/tutorials/compare-agent-terminals
Tutorial 01 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

This tutorial plays three recorded terminal sessions from the Orbit Studio demo project. Each one shows a different command-line agent working on the same question: when a replay request arrives, which terminal pane should receive it?

Codex follows the request ID to see how a replay reaches a terminal pane. Claude Code suggests checking the pane ID before the replay is delivered. Antigravity then runs that check against two panes and confirms that only pane A receives the replay. Jerico shows the three sessions in one browser tab, so you can follow each agent without switching windows.

## Steps

### 1. Trace the replay

Codex follows the request ID to see how a replay reaches a terminal pane.

### 2. Check the target

Claude Code suggests checking the pane ID before delivering the replay.

### 3. Verify two panes

Antigravity runs the check. Only pane A should receive the replay.

## FAQ

### Which agents can I run together?

Jerico can coordinate Claude Code, Codex, Antigravity, OpenCode and other supported tools installed on your machines. Agents can work in separate Git worktrees and share a starting revision.
