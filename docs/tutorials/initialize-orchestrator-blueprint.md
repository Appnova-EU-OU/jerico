# Initialize the Orchestrator and save a project Blueprint

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 03 preview](../media/tutorials/03-initialize-orchestrator-blueprint.webp)](../media/tutorials/03-initialize-orchestrator-blueprint.mp4)

**[Watch / download the MP4](../media/tutorials/03-initialize-orchestrator-blueprint.mp4)** · 1:10 · Recorded interactive demo

> Start an Orchestrator session, let it read the project through Bridge, approve the Blueprint it proposes and check that a fresh session reuses it.

Source: https://jerico.appnova.io/guide/tutorials/initialize-orchestrator-blueprint
Tutorial 03 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

The Orchestrator is the agent session that coordinates work in a Jerico project. In this tutorial you choose a model for it and start a session. The Orchestrator reads the project context through Bridge, the Jerico tools that agents use over MCP, and proposes a Blueprint: a saved record of the project’s architecture, decisions and working rules.

You answer Yes to save the Blueprint, open it and compare each section with the source it came from. Then you start another session and watch the Orchestrator pick up the saved context instead of rediscovering the project.

## Steps

### 1. Start a session

Choose the Orchestrator’s model. It reads the project context through Bridge.

### 2. Approve the Blueprint

Answer Yes to save the project’s architecture, decisions and working rules.

### 3. Check what was saved

Open the Blueprint and compare each section with its source.

### 4. Start fresh

Start another session. Watch how the Orchestrator picks up the saved context.

## Good to know

- The Orchestrator reads the Blueprint at the start of every session, before it plans or dispatches any work. That is why a fresh session already knows the project.
- When a feature ships, the Orchestrator asks before it updates the Blueprint.

## FAQ

### What carries over to the next session?

Project Memory and the Event Log keep project decisions and recent work available. An agent can pick up the next test after a merge. Outputs keeps each session’s files together, even when two agents use the same filename.
