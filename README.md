<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Jerico branching mark" width="72">
</p>
<h1 align="center">Jerico</h1>
<h3 align="center">Think like a CTO. Ship like a team.</h3>
<p align="center">Coordinate the AI agents you already use across your own machines.<br>
Plan work, compare independent findings, approve decisions and ship verified changes from one workspace.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>Download</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="https://jerico.appnova.io">Open hosted app</a> ·
  <a href="mailto:hello@appnova.io">Request hosted access</a> ·
  <a href="docs/tutorials/README.md">17 tutorials</a> ·
  <a href="docs/client-reference.md">Technical reference</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex and Antigravity connect through colored strands to the Jerico control center.">
</p>

**Open client + hosted control plane.** This is Jerico's open-core client repository: the local agent, desktop application, MCP servers and shared tooling are published here. The hosted web interface, planning, queue, dispatch and relay service remain closed source and invitation-only. Self-hosting is not available today. See the [licence map](LICENSE.md) and [architecture](#what-runs-where).

<p align="center">
  <a href="docs/media/jerico-brand-film.mp4"><img src="docs/media/jerico-brand-film.jpg" alt="Watch the 32-second Jerico vision film" width="700"></a><br>
  <a href="docs/media/jerico-brand-film.mp4"><strong>Watch / download the 32-second vision film (MP4)</strong></a> · <a href="docs/media/CREDITS.md">Media credits</a>
</p>
<p align="center"><sub>Illustrative brand film, not live execution or an endorsement by any third party. If GitHub shows the file page, select <strong>Download raw file</strong> to play locally.</sub></p>

## Why Jerico?

The future of small software teams is not just more AI terminals. It's the ability to coordinate work without losing context or control.

| Workstream | What Jerico helps you do |
|---|---|
| **One workspace, many agents** | Open installed coding CLIs, connect machines, watch parallel sessions and manage distinct projects. |
| **Independent evidence** | Use Orchestration Clash to compare findings, investigate disagreements and agree on a fix. |
| **Plan → approve → implement** | Turn a spec into dependency-ordered work, review the plan and dispatch ready tasks. |
| **Repeatable workflows** | Use Automations, Duty Inbox, personas and reusable team schemas to coordinate recurring work. |
| **Shared context** | Preserve plans with Blueprints, team rules, Event Log and project context; investigate callers and diff impact with Codegraph. |
| **Review and delivery** | Inspect file changes and session outputs; use reviewers, smoke checks and pull requests with a human decision. |

<a name="agents"></a>

Jerico coordinates your installed CLIs: Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, plain shell and opt-in Pi. It generally uses your existing CLI logins; Pi uses a separate workspace login. [Full compatibility matrix](docs/client-reference.md#agents).

The workflows above involve the hosted service. They are not standalone features of the open client, nor a guarantee that agents will produce correct output.

<a name="what-it-looks-like"></a>

## See it in action

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator dispatches a brief to three connected worker sessions and monitors reports" width="860"></p>

<a name="how-a-run-works-hosted"></a>

The recording shows direct brief dispatch, not approval of a dependency-ordered plan. Read [how a hosted run works](docs/client-reference.md#how-a-run-works-hosted). Explore [more hosted workflow recordings](docs/client-reference.md#what-it-looks-like) and the [complete tutorial library](docs/tutorials/README.md).

<a name="get-started"></a>

## Quick start

Before installing, read the [permissions and data-flow disclosure](#permissions-and-sandboxing): the local agent runs with your account's permissions, without its own sandbox.

1. Install a [release](https://github.com/Appnova-EU-OU/jerico/releases/latest) or, with Node.js 20 or later, run `npm install -g bridge-agent`.
2. Request hosted access at [hello@appnova.io](mailto:hello@appnova.io). Sign in, open **Connect a machine** in the web app ([`/connect`](https://jerico.appnova.io/connect)) and choose **Generate token**.
3. Paste the token into the app or run `bridge-agent auth` and connect your machine.
4. Add a project, start an installed agent and open its terminal. Review any first-run CLI trust or integration dialog before proceeding.

| Platform | Desktop | Local agent |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | Signed and notarized | Foreground or background |
| Linux | — | Foreground via npm |
| Windows 10 / 11 x64 | Unsigned installer; release can lag macOS | Bundled background process |

The Windows installer may display an unknown-publisher warning; inspect the release and file before installation. See [install and platform details](docs/client-reference.md#get-started).

**First run:** Claude Code may ask you to trust the project folder, and other CLIs may ask about integrations. Check the folder and requested permissions before accepting; cancel if unexpected. A prompt is not proof that the agent failed to launch. Don't disable security checks just to complete onboarding.

## 17 guided tutorials

Read all 17 complete step-by-step lessons here on GitHub, with corresponding MP4 video files in the [tutorial library](docs/tutorials/README.md). These are recorded demonstrations of the hosted interface using an illustrative project (Orbit Studio), not live evidence of current execution.

| Start here | Investigate, fix & review | Automate & scale |
|---|---|---|
| [01 · Compare agent terminals](docs/tutorials/compare-agent-terminals.md) | [05 · Orchestration Clash](docs/tutorials/orchestration-clash-compare-findings.md) | [11 · Automate GitHub issues](docs/tutorials/automate-github-issue-fixes.md) |
| [02 · Workspace, machine, project](docs/tutorials/connect-workspace-machine-project.md) | [06 · Implement agreed fix](docs/tutorials/implement-the-agreed-fix.md) | [12 · Scheduled Jira persona](docs/tutorials/prioritize-jira-with-persona.md) |
| [03 · Blueprint](docs/tutorials/initialize-orchestrator-blueprint.md) | [07 · Review and merge PR](docs/tutorials/review-and-merge-pull-request.md) | [13 · Reusable team schema](docs/tutorials/reuse-review-team-schema.md) |
| [04 · Inspect file changes](docs/tutorials/inspect-file-changes.md) | [08 · Event Log](docs/tutorials/resume-from-event-log.md) | [14 · Agent Clash](docs/tutorials/resolve-conflicting-agent-reports.md) |
| | [09 · Codegraph](docs/tutorials/trace-code-with-codegraph.md) | [15 · Switch project teams](docs/tutorials/switch-between-project-teams.md) |
| | [10 · Reconnect regression](docs/tutorials/verify-reconnect-regression.md) | [16 · Session outputs](docs/tutorials/inspect-session-outputs.md) |
| | | [17 · iOS Simulator](docs/tutorials/control-ios-simulator.md) |

## What runs where

```mermaid
flowchart LR
  B[Browser] -- HTTPS / WSS --> UI
  subgraph H[Hosted Jerico service - closed source]
    UI[Web interface] --> O[Plans, task queue and dispatch]
    O --> R[Relay]
  end
  R -- Outbound WSS --> A
  subgraph M[Your machine - open client]
    A[Local agent] --> C[AI CLIs in local terminals]
    C --> P[MCP servers and codegraph]
    D[Desktop app] -. supervises .-> A
  end
```

<a name="whats-in-this-repository"></a>

| Open client / package | Licence |
|---|---|
| [Local agent](packages/daemon) (`bridge-agent`) | MIT |
| [MCP server](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Inspect runtime](packages/inspect-runtime) | Apache-2.0 |
| [Shared protocol](packages/shared) | Apache-2.0 |
| [Desktop app](apps/desktop) | Apache-2.0 |

### Technical reference

- <a name="deployment-options"></a>[Deployment options](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Compared with running agents by hand](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Build from source](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Run a source-built agent](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Run tests safely](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[Package the unsigned desktop app](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Exact licensing and trademarks](LICENSE.md) · [Contributing](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

### Security & privacy

The local agent runs as your user account without a sandbox. Hosted approvals pause recognized task text at defined gates; they **do not** inspect every command a CLI executes. Unattended CLI modes can disable their confirmation prompts. Terminal output, linked project metadata, and files or preview data you request in the browser can pass through the hosted service. Local quota checks may read vendor login credentials and query the relevant vendor.

Read these before connecting sensitive workspaces:

- <a name="what-the-service-holds-back"></a>[What the service holds back](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[What the local agent does](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[What the agent sends and reads](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[Data sent to the service](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[Permissions and sandboxing](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Credential usage](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

## Join the community

- [Source and contributions](CONTRIBUTING.md) — start with a focused issue and signed-off pull request.
- [Q&A, ideas and announcements](https://github.com/Appnova-EU-OU/jerico/discussions) — share project patterns, feedback and questions.
- [Issues](https://github.com/Appnova-EU-OU/jerico/issues) · [Releases](https://github.com/Appnova-EU-OU/jerico/releases) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md)
- [Privacy](https://jerico.appnova.io/privacy) · [Trademark policy](TRADEMARKS.md) · <a name="faq"></a>[Technical reference & FAQ](docs/client-reference.md#faq)

<p align="center"><strong>AI gave you more hands. Jerico gives you control.</strong></p>
