# Resume work from the Event Log in a fresh session

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 08 preview](../media/tutorials/08-resume-from-event-log.webp)](../media/tutorials/08-resume-from-event-log.mp4)

**[Watch / download the MP4](../media/tutorials/08-resume-from-event-log.mp4)** · 0:12 · Official short recording

[EN captions](../media/tutorials/08-resume-from-event-log.en.vtt) · [TR captions](../media/tutorials/08-resume-from-event-log.tr.vtt)

> Start a new session that loads the project plan, saved decisions and recent events, then pick up the next agreed test from the Event Log.

Source: https://jerico.appnova.io/guide/tutorials/resume-from-event-log
Tutorial 08 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

Agent sessions end, but project decisions should not be lost. This tutorial starts a fresh session after PR #42 was merged. Jerico loads the project plan, saved decisions and recent events, so the new session knows that PR #42 fixed the duplicate rows and that the team planned to test repeated reconnects next.

You check the source in the Event Log, which shows when PR #42 was merged, who checked the fix and which test the team picked next. Jerico finds that decision and offers to resume the test.

## Steps

### 1. A fresh session

Jerico loads the project plan, saved decisions and recent events.

### 2. What changed?

PR #42 fixed duplicate rows. The team planned to test repeated reconnects next.

### 3. Check the source

The Event Log shows when PR #42 was merged and which test the team picked next.

### 4. Pick up the next test

Jerico finds the decision in the Event Log and offers to resume that test.

## Transcript

A fresh session reads the Blueprint and project history. PR #42 fixed the duplicate rows. Next up, test repeated reconnects. The Event Log shows who checked the fix and what came next. Jerico asks to resume with that test.

## FAQ

### What carries over to the next session?

Project Memory and the Event Log keep project decisions and recent work available. An agent can pick up the next test after a merge. Outputs keeps each session’s files together, even when two agents use the same filename.
