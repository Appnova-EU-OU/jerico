<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Jerico metallic 3D branching mark" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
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

**Jerico vision film (32 seconds)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Download the original MP4](docs/media/jerico-brand-film.mp4) · [Media credits](docs/media/CREDITS.md)

<sub>Illustrative brand film, not live execution or an endorsement by any third party.</sub>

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

Learn Jerico step by step without leaving GitHub. Choose a lesson title to read the steps, or click its animated preview to open the native GitHub video player. Original MP4 downloads are available in each lesson. [Browse the full tutorial library](docs/tutorials/README.md).

> These are illustrative demonstrations of the invitation-only hosted interface (including the Orbit Studio demo project), not live execution. Six official short clips summarize their full lessons; eleven are recordings of the interactive replay.

### Start here · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Compare agent terminals</a></strong><br><br>
      Follow Codex, Claude Code and Antigravity as they investigate the same issue.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">Watch on GitHub →</a> · 0:22 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Watch tutorial 01: Compare agent terminals" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Connect workspace, machine &amp; project</a></strong><br><br>
      Create a workspace, pair your desktop agent and choose a project folder.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">Watch on GitHub →</a> · 0:26 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Watch tutorial 02: Connect workspace, machine &amp; project" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Initialize the Orchestrator &amp; Blueprint</a></strong><br><br>
      Start an Orchestrator session, approve context and resume from a saved Blueprint.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">Watch on GitHub →</a> · 1:10 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Watch tutorial 03: Initialize the Orchestrator &amp; Blueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Inspect file changes</a></strong><br><br>
      Review modified files and compare a working diff with the main branch.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">Watch on GitHub →</a> · 0:14 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Watch tutorial 04: Inspect file changes" width="360"></picture></a>
    </td>
  </tr>
</table>

### Investigate, fix & review · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Compare independent findings on the same baseline before agreeing on a fix.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">Watch on GitHub →</a> · 1:34 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Watch tutorial 05: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Implement the agreed fix</a></strong><br><br>
      Hand the verified spec to a developer agent in a separate worktree.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">Watch on GitHub →</a> · 1:19 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Watch tutorial 06: Implement the agreed fix" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Review &amp; merge a pull request</a></strong><br><br>
      Review the same commit independently, then ask for human merge approval.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">Watch on GitHub →</a> · 0:52 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Watch tutorial 07: Review &amp; merge a pull request" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Resume from the Event Log</a></strong><br><br>
      Recover prior decisions, evidence and the next agreed test in a fresh session.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">Watch on GitHub →</a> · 0:12 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Watch tutorial 08: Resume from the Event Log" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Trace code with Codegraph</a></strong><br><br>
      Follow indexed symbols and callers without rereading every file.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">Watch on GitHub →</a> · 0:14 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Watch tutorial 09: Trace code with Codegraph" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Verify a reconnect regression</a></strong><br><br>
      Repeat a reconnect test and inspect its reported listener and row counts.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">Watch on GitHub →</a> · 0:32 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Watch tutorial 10: Verify a reconnect regression" width="360"></picture></a>
    </td>
  </tr>
</table>

### Automate & scale · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Automate GitHub issues with Flow</a></strong><br><br>
      Connect issue intake, verification, approval, smoke checks and a pull request.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">Watch on GitHub →</a> · 0:30 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Watch tutorial 11: Automate GitHub issues with Flow" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Schedule a Jira persona</a></strong><br><br>
      Configure a persona and recurring duty, then inspect its morning brief.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">Watch on GitHub →</a> · 0:20 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Watch tutorial 12: Schedule a Jira persona" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · Reuse a review team schema</a></strong><br><br>
      Save agent and model choices, then apply the team to a different investigation.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">Watch on GitHub →</a> · 0:34 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Watch tutorial 13: Reuse a review team schema" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Resolve conflicting agent reports</a></strong><br><br>
      Compare competing hypotheses and use reproducible tests to check the fix.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">Watch on GitHub →</a> · 0:18 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Watch tutorial 14: Resolve conflicting agent reports" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Switch between project teams</a></strong><br><br>
      Check another project while the original team continues its work.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">Watch on GitHub →</a> · 0:39 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Watch tutorial 15: Switch between project teams" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Inspect session outputs</a></strong><br><br>
      Find, filter and inspect media and other files produced during sessions.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">Watch on GitHub →</a> · 0:18 · Official clip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Watch tutorial 16: Inspect session outputs" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · Inspect an iOS Simulator interaction</a></strong><br><br>
      Open the simulator dock and follow a recorded gallery swipe in both directions.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">Watch on GitHub →</a> · 0:18 · Interactive replay
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Watch tutorial 17: Inspect an iOS Simulator interaction" width="360"></picture></a>
    </td>
  </tr>
</table>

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
