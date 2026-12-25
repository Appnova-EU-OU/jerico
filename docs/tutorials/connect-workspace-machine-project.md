# Create a workspace, connect a machine and add a project

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 02 preview](../media/tutorials/02-connect-workspace-machine-project.webp)](../media/tutorials/02-connect-workspace-machine-project.mp4)

**[Watch / download the MP4](../media/tutorials/02-connect-workspace-machine-project.mp4)** · 0:26 · Recorded interactive demo

> Create a Jerico workspace, add the machine that runs your agents, pair it with the desktop app using a token, and choose the project folder agents work in.

Source: https://jerico.appnova.io/guide/tutorials/connect-workspace-machine-project
Tutorial 02 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

Before agents can work on code, Jerico needs three things: a workspace that your team shares, a machine where the agents run, and a project folder on that machine. This tutorial sets up all three for the Orbit Studio demo project.

You create a workspace called Jerico Studio, give the machine that will run the agents a name (Studio Mac; this demo uses a Mac) and generate a pairing token. Entering that token in the Jerico desktop app connects the machine to the workspace. Finally you choose New project, enter a Name, select the Orbit Studio folder on the connected machine as the Working directory and click Create project. That folder is where the agents will work.

## Steps

### 1. Create a workspace

Jerico Studio will hold the machines and projects your team shares.

### 2. Add a machine

Name the machine that will run the agents (this demo uses a Mac), then generate a pairing token.

### 3. Pair the desktop app

Enter the token in the desktop app and finish setup to connect Studio Mac to the workspace.

### 4. Pick the project folder

Under New project, enter a Name, set the Orbit Studio folder as the Working directory and click Create project.

## Good to know

- A workspace links one or more of your machines running the Jerico daemon. A project points to a specific directory on one of those machines, and that directory is where its agents work.
- Jerico checks that the machine belongs to the workspace; it does not check the folder when the project is created.
- The desktop app runs on macOS (Apple silicon and Intel) and Windows x64; on Linux, install the npm bridge-agent package.

## FAQ

### Where do the agents run?

The bridge-agent daemon starts the agents on each connected machine. The desktop app runs on macOS (Apple silicon and Intel) and Windows x64; on Linux, install the npm bridge-agent package. Your configured Jerico server receives session data, including terminal output. You use the hosted console; enterprise self-hosting is available only under a commercial agreement. Review the privacy guide before connecting a machine.
