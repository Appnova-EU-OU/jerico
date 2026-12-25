# Hand the agreed fix to a developer agent

[All tutorials](README.md) · [Back to Jerico](../../README.md)

*Repository video is being prepared; the complete written tutorial is below.*

> Close the investigation, let the Orchestrator assign the approved spec to an OpenCode developer, and follow the fix from failing test to passing handoff.

Source: https://jerico.appnova.io/guide/tutorials/implement-the-agreed-fix
Tutorial 06 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

This tutorial continues from the Orchestration Clash. With the fix agreed in SPEC-R2, you start PR-A. The Orchestrator closes the finished investigation groups before it assigns the work, then creates an implementation group and selects OpenCode with the DeepSeek Flash model as the developer.

The developer receives SPEC-R2 and first runs the reconnect test against the broken code to reproduce the failure. It then removes the old listener when the panel closes and runs the test again. When the developer reports a passing test, the Orchestrator still verifies the change itself before opening a pull request.

## Steps

### 1. Hand off the spec

Start PR-A. The Orchestrator closes the finished groups before assigning the fix.

### 2. Assign a developer

The Orchestrator creates an implementation group and selects OpenCode with DeepSeek Flash.

### 3. Reproduce the failure

The developer gets SPEC-R2 and first runs the reconnect test against the broken code.

### 4. Clean up the listener

The developer removes the old listener when the panel closes and reruns the test.

### 5. Check the handoff

The developer reports a passing test. The Orchestrator will verify the change before opening a PR.
