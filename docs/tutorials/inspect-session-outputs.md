# Inspect session outputs and compare files

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 16 preview](../media/tutorials/16-inspect-session-outputs.webp)](../media/tutorials/16-inspect-session-outputs.mp4)

**[Watch / download the MP4](../media/tutorials/16-inspect-session-outputs.mp4)** · 0:18 · Official short recording

[EN captions](../media/tutorials/16-inspect-session-outputs.en.vtt) · [TR captions](../media/tutorials/16-inspect-session-outputs.tr.vtt)

> Open a session’s Outputs, preview an image and a motion clip, and compare files with the same name from different agent sessions.

Source: https://jerico.appnova.io/guide/tutorials/inspect-session-outputs
Tutorial 16 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

Agents often produce files such as images and videos. This tutorial opens the Outputs of the Orchestrator session for scene 03, which holds four files. You select frame-03.jpg, a skyline with a warm orange sky, filter to the two videos and play the short motion preview inside the session. The larger master render offers only a poster image for preview.

Switching to Claude’s session shows a single output: its own frame-03.jpg, with cooler colors. Each session keeps its own copy, even when filenames match. Codex’s session lists an old reference whose file is missing from the machine, and Antigravity’s session has no outputs yet.

## Steps

### 1. Review the output

The main image and a video preview are ready.

### 2. Open Outputs

This session has four files. Select frame-03.jpg.

### 3. Remember the colors

The original skyline has a warm orange sky. Compare it with Claude’s version later.

### 4. Filter videos

Two of the four files are videos.

### 5. Play the preview

The short clip plays inside the session.

### 6. Poster only

The larger render offers a still image for preview.

### 7. Switch to Claude

Claude’s session has one output.

### 8. Same name, new image

Claude’s frame-03.jpg has cooler colors. Each session keeps its own copy.

### 9. Check references

Codex lists two files. One is an old reference.

### 10. File missing

The reference is listed, but its file is missing from the machine.

### 11. Empty session

Antigravity hasn’t produced any files yet.

### 12. Return to the original

Each session keeps its own outputs, even when filenames match.

## Transcript

The Orchestrator has four files for scene 03. The first frame uses a warm orange palette. Filter by video and play the motion preview. Only the poster is available for the master render. Claude saved a cooler version under the same filename. Codex’s reference is missing on the host machine. Each session keeps its own outputs.

## FAQ

### What carries over to the next session?

Project Memory and the Event Log keep project decisions and recent work available. An agent can pick up the next test after a merge. Outputs keeps each session’s files together, even when two agents use the same filename.
