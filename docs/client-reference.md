# Jerico client & hosted service reference

[Back to the main README](../README.md) · [Tutorials](tutorials/README.md)

Plan, dispatch and watch the AI coding agents already installed on your machines from one browser tab. Jerico drives Claude Code, Codex, Qwen, OpenCode, Kimi, Antigravity, Aider, Ollama, Forge, GitHub Copilot CLI and a plain shell with your own logins, and Pi as an opt-in with a separate workspace login (see [Agents](#agents)).

[Download for macOS or Windows](https://github.com/Appnova-EU-OU/jerico/releases/latest) · `npm install -g bridge-agent` (Node.js 20+) · [Open Jerico](https://jerico.appnova.io) · [Privacy](https://jerico.appnova.io/privacy)

> **This repository contains the parts that run on your machine:** the local agent, desktop app and MCP servers. Planning, dispatching and the web interface run on the closed-source Jerico service, whose code is not in this repository. The hosted service is the default and is currently invitation-only. Self-hosting is not available today.

<p align="center"><img src="media/orchestration-run.gif" alt="The orchestrator writes a brief, dispatches it to three local worker sessions, then monitors their reports" width="860"></p>

A Markdown spec can become a dependency-ordered plan. After you approve it, the service dispatches ready tasks to connected machines and streams their local terminals to your browser. The recording above shows an orchestrator dispatching a brief directly to a group; it does not show plan approval.

## What runs where

```mermaid
flowchart LR
  B[Your browser] -- HTTPS / WSS --> UI
  subgraph S[Jerico service - closed source]
    UI[Web interface] --> O[Plans, task queue and dispatch]
    O --> R[Relay]
  end
  R -- Outbound WSS --> A
  subgraph M[Your machine - this repository]
    A[Local agent] --> C[AI CLIs in local terminals<br>your logins]
    C --> P[MCP servers<br>project and code-graph tools]
    D[Desktop app] -. supervises .-> A
  end
```

| On your machine (this repository) | On the service (not in this repository) |
|---|---|
| Local agent and terminal sessions | Accounts, workspaces and web interface |
| Installed AI CLIs and their logins | Plans, task queues and dispatch |
| MCP servers and code graph | Browser-to-machine relay |
| Desktop app (macOS and Windows) | Invitation-only hosted access |

### Deployment options

| Option | Access |
|---|---|
| Hosted (default) | Currently invitation-only. The agent connects to `wss://lcars.jerico.appnova.io/ws/daemon` and signs in at `https://lcars.jerico.appnova.io`. |
| Self-hosted | Not available today. The server and web interface cannot be built from this repository. |

## Get started

1. Download the signed and notarized [macOS app](https://github.com/Appnova-EU-OU/jerico/releases/latest) (Apple silicon or Intel) or the unsigned [Windows installer](https://github.com/Appnova-EU-OU/jerico/releases/latest) (x64), or install the agent with `npm install -g bridge-agent` (Node.js 20 or later).
2. Request access to the invitation-only hosted service at [hello@appnova.io](mailto:hello@appnova.io), then sign in. Open **Connect a machine** in the web app (`/connect`) and choose **Generate token**.
3. Paste the token into the app or run `bridge-agent auth`, then connect your machine.

| Platform | Desktop app | Local agent |
|---|---|---|
| macOS 12 or later | Signed and notarized build, Apple silicon or Intel | Background service or foreground |
| Linux | None | Foreground process |
| Windows 10 or 11, x64 | Unsigned installer | Included in the installer; runs as a background process, not as a Windows service |

The Windows installer is not code-signed, so Windows may warn about an unknown publisher before it runs. Its version can be behind the macOS one; the number is in the file name. A separate, unsigned [0.26.64 preview daemon](https://github.com/Appnova-EU-OU/jerico/releases/tag/windows-daemon-preview-0.26.64) is also published and does not follow later releases.

## How a run works (hosted)

The planning and scheduling below happen in the service; their implementation is not in this repository.

1. **Spec:** Write the request in Markdown so every task starts with the same context.
2. **Plan:** A planner agent turns it into tasks with dependencies and roles.
3. **Approve:** Review the proposed plan before implementation tasks are dispatched. The planner may write planning files before approval.
4. **Dispatch:** Ready tasks go to available local sessions, including parallel sessions across connected machines. A finished task's context can be handed to its dependents.

| Role | Work in a run |
|---|---|
| Planner | Breaks the spec into a dependency-ordered task graph |
| Developer | Implements assigned tasks on a connected machine |
| Reviewer | Inspects work before dependent tasks unlock when the plan includes review tasks |

## What it looks like

These recordings show the hosted web interface driving agents on one machine.

**Adding an agent.** The menu offers locally installed CLIs; OpenCode also offers a model choice.

<p align="center"><img src="media/any-cli-agent.gif" alt="Agent menu opens; OpenCode and a model are selected before spawning a session" width="860"></p>

**Spawning agents by asking.** The orchestrator creates Claude Code, Codex and OpenCode developer sessions from one request.

<p align="center"><img src="media/nl-spawn.gif" alt="A request spawns three developer sessions and shows their panel status" width="860"></p>

**Handing work to a group.** The orchestrator writes a brief and dispatches it to three developer sessions.

<p align="center"><img src="media/todo-dispatch.gif" alt="An orchestrator writes a task brief and dispatches it to a developers group" width="860"></p>

## Agents

The local agent detects these installed binaries at a handshake and drives each through a PTY. MCP tools are wired for the supported CLIs where shown; availability depends on successful configuration. Usage reading refers to local vendor quota checks, not a Jerico billing meter.

| Agent | Binary | PTY | MCP tools | Vendor usage credential read |
|---|---|---|---|---|
| Shell | `sh` (PowerShell on Windows) | Yes | No | No |
| Claude Code | `claude` | Yes | Yes | Yes |
| Codex CLI | `codex` | Yes | Yes | Yes |
| Qwen CLI | `qwen` | Yes | Yes | No |
| Antigravity | `agy` | Yes | Yes | Yes |
| Ollama | `ollama` | Yes | No | No |
| Aider | `aider` | Yes | No | No |
| Kimi Code | `kimi` | Yes | Yes | Yes |
| Forge | `forge` | Yes | Yes | No |
| OpenCode | `opencode` | Yes | Yes | No |
| GitHub Copilot | `copilot` | Yes | Yes | Yes |
| Pi (opt-in) | `pi` | Yes | Managed mode only | No |

Pi is off by default and runs on macOS and Linux only. Managed Pi workers and a Pi project orchestrator need `"piGoverned": true` in the machine's profile settings, exactly Pi 1.7.0, Node.js 22.19 or newer and support from the hosted service. Pi started by Jerico uses a separate login for each workspace, kept in the agent's profile directory, not the login of your own Pi installation.

Usage endpoints are vendor-owned and some are undocumented, so readings can stop working when a vendor changes its service. Session token and context estimates are separate from these quota checks.

## Compared with running agents by hand

| Capability | Where | Jerico | Running agents by hand |
|---|---|---|---|
| One spec becomes a dependency graph | Hosted | Planner builds the task graph | You plan it |
| Independent tasks run together | Hosted | Service dispatches ready tasks | You schedule them |
| Plan approval before implementation | Hosted | Review and approve the plan | You decide when to start |
| Destructive task text held for confirmation | Hosted | Recognized instructions pause before dispatch | You monitor prompts and commands |
| Planner, developer and reviewer roles | Hosted | Roles route tasks | You assign work |
| Several machines in one view | Hosted | Connected agents appear together | You connect to each machine |
| Finished-task context handed to dependents | Hosted | Service passes task context | You copy context |
| Agent drives orchestration through MCP | Hosted | Connected orchestrator can call service tools | You copy prompts |
| Indexed symbols, callers and diff impact | Local | Code-graph MCP tools | Manual code search |
| Vendor usage readings | Local | Claude Code, Codex, Copilot, Kimi and Antigravity where available | Check each vendor |
| Existing agent subscriptions | Local | Uses your CLI logins (except opt-in Pi, which uses a separate workspace login) | Uses your CLI logins |
| AI CLIs and logins | Local | Stay on your machine | Stay on your machine |
| Terminal output and browser-opened files | Hosted | Pass through the service | Stay in your own workflow |

## Safety, stated both ways

### What the service holds back

The hosted service pauses after planning for human approval before dispatching implementation tasks. It also scans task text for recognized destructive commands such as `rm -rf`, `terraform destroy` and `git push -f`, holding a flagged task and its dependents for another confirmation. This is a pre-dispatch check on task text, not a check of every command an agent may later type.

### What the local agent does

See [Permissions and sandboxing](#permissions-and-sandboxing) for how local sessions run and the limits of service approval.

## What the agent sends and reads

### What the agent sends to the service

- **Terminal output** of the sessions you open.
- **Linked-project Git metadata:** when spawning a session for a linked project,
  if Git inspection succeeds, the daemon sends the project path, branch (if
  available), commit and dirty state to the service.
- **Agent metadata:** which AI CLIs are installed, whether they are signed in,
  their versions and the models they offer, and each session's state.
- **Usage readings:** per session, the context-window fill and token counts;
  per agent, prompt and token counts over the last five hours, estimated from
  that agent's own local session logs.
- **Machine readings:** CPU load, memory use and battery level.
- **What you ask for from the browser:** directory listings, file contents
  and edits, git status and diffs, and project file trees for folders you open;
  your Claude Code session titles when you pick one to resume; the pages of a
  local development server you preview; iOS Simulator frames when you open a
  simulator panel.

### Permissions and sandboxing

The agent runs as your user account, with no sandbox, and starts each AI CLI
with its configured execution behavior. Supported unattended modes can disable
confirmation prompts (for example Claude Code with
`--dangerously-skip-permissions`, Codex with
`--dangerously-bypass-approvals-and-sandbox`, and Qwen with `--yolo`); Aider
and Ollama receive no additional unattended-mode flag. Approval in the service
cannot prevent every action an unsandboxed CLI might take after dispatch.
`bridge-agent auth` prints this disclosure before it connects.

The packaged desktop app checks `https://lcars.jerico.appnova.io/updates` for
updates by default.

### Other AI tools' credentials

To show how much of each plan's usage limit is left, the agent **reads the
login credentials other AI CLIs have already stored on your machine** and asks
each vendor for your current usage:

| Agent | Credential read | Usage endpoint called |
|---|---|---|
| Claude Code | `~/.claude/.credentials.json`, or the macOS Keychain item `Claude Code-credentials` | `api.anthropic.com/api/oauth/usage` |
| Codex | `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`) | `chatgpt.com/backend-api/wham/usage` |
| GitHub Copilot | `GH_TOKEN` or `GITHUB_TOKEN` from the agent's environment, else `githubToken` in the agent's settings file, else the GitHub CLI's `~/.config/gh/hosts.yml` | `api.github.com/copilot_internal/user` |
| Kimi | `KIMI_CODE_API_KEY` or `KIMI_API_KEY` from the agent's environment, else `kimiApiKey` in the agent's settings file, else `~/.kimi-code/credentials/kimi-code.json` | `api.kimi.com/coding/v1/usages` |
| Antigravity | first the running `agy` process on localhost, which needs no credential; else `~/.gemini/antigravity-cli/antigravity-oauth-token`, or the Gemini CLI's `~/.gemini/oauth_creds.json`. Pressing Refresh may run `agy usage --json` on supported versions, or `agy -p /usage` on older or unknown versions | `cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`, or the local `agy` process |

These reads are read-only: the usage reader never writes, refreshes or rotates
another tool's stored credential, never reads browser cookies, and never shows
a Keychain prompt from a background refresh. The credentials go only to the
vendor they belong to. Jerico attempts usage refreshes for each supported
provider about once every five minutes; it may find no credential and make no
vendor request. Pressing Refresh may run `agy usage --json` on supported versions, or `agy -p /usage` on older or unknown versions.
Several of these endpoints are not documented public APIs, so a vendor change
can break a reading without notice. The readings themselves stay on your
machine: the agent serves them on its local health endpoint
(`127.0.0.1`), where the desktop app shows them.

## What's in this repository

| Path | What it is | Licence | Check it yourself |
|---|---|---|---|
| `packages/daemon` | Local agent (`bridge-agent` on npm): owns CLI terminals and connects to the service | MIT | [`packages/daemon/src/pty/agents.ts`](../packages/daemon/src/pty/agents.ts) |
| `packages/mcp-server` | Project tools exposed to agent sessions over MCP | Apache-2.0 | [`packages/mcp-server/src/index.ts`](../packages/mcp-server/src/index.ts) |
| `packages/codegraph` | Local indexed symbol, caller and diff-impact tools | Apache-2.0 | [`packages/codegraph/src/index.ts`](../packages/codegraph/src/index.ts) |
| `packages/inspect-runtime` | In-page runtime for click-to-inspect in previews | Apache-2.0 | [`packages/inspect-runtime`](../packages/inspect-runtime) |
| `packages/shared` | Protocol types and constants | Apache-2.0 | [`packages/shared`](../packages/shared) |
| `apps/desktop` | Desktop app (macOS menu bar, Windows notification area) that installs and supervises the local agent | Apache-2.0 | [`apps/desktop`](../apps/desktop) |

The service and web interface are closed source and have no source paths in this repository. [LICENSE.md](../LICENSE.md) has the full licence map.

## Build and run from source

A client built from source can connect to the invitation-only hosted service.

Requirements: macOS or Linux, Node.js 22 or newer, pnpm 10 (`npx -y pnpm@10 …`
works without a global install), and [Bun](https://bun.sh) 1.3 for the daemon
and shared tests. These steps have not been checked on Windows, and the desktop
packaging steps below are for macOS.

```bash
pnpm install --frozen-lockfile
pnpm -r typecheck

# Build order: codegraph and inspect-runtime first, the daemon bundles both.
pnpm --filter @jerico/codegraph build
pnpm --filter @jerico/inspect-runtime build
pnpm --filter @jerico/mcp-server build
(cd packages/daemon && node scripts/build.mjs)
node packages/daemon/dist/index.js --version
```

### Run the agent against the hosted service

Use a profile name of your own so a source build never shares configuration
with an installed copy of the agent (the default profile is the one the
desktop app and the npm package use). A new named profile has no endpoints
yet, so `auth` names all three. A successful `auth` saves the daemon endpoint
in the profile and `start` reads it from there; pass the same three flags if
you ever run `auth` again:

```bash
node packages/daemon/dist/index.js --profile src auth \
  --server https://lcars.jerico.appnova.io \
  --connect-page https://jerico.appnova.io/connect \
  --daemon-server wss://lcars.jerico.appnova.io/ws/daemon
# auth prints the connect page, then asks for the token it gives you
node packages/daemon/dist/index.js --profile src start
```

`start` registers the agent with launchd for that profile and keeps it
running; `node packages/daemon/dist/index.js --profile src uninstall` removes
it again. That background service is macOS-only. On Linux, or to debug, run
the agent in the foreground instead:

```bash
BRIDGE_DAEMON=1 node packages/daemon/dist/index.js --profile src start
```

Each profile keeps its settings in `~/.jerico/profiles/<name>/settings.json`.

### Run the tests safely

Some daemon tests exercise the install and uninstall code. They mock the
system calls, but run them the way CI does, with a throw-away home directory
and no profile, so nothing can reach your real configuration:

```bash
pnpm --filter @jerico/mcp-server test
node --test packages/codegraph/src/__tests__/*.test.mjs
(cd packages/shared && bun test)
(cd apps/desktop && node scripts/run-tests.mjs)
(cd packages/daemon && HOME="$(mktemp -d)" BRIDGE_PROFILE= bun test)
```

### Package the desktop app (unsigned)

After the source build above, run this on macOS from the repository root. It
uses a temporary builder configuration with no signing identity and replaces
the release hooks that otherwise consult the Keychain or notarize. Use this
for a local fork, not for an official release.

```bash
fork_tmp="$(mktemp -d)"
mkdir "$fork_tmp/home" "$fork_tmp/tmp"
printf 'module.exports = async () => {};\n' > "$fork_tmp/noop-hook.cjs"
node -e 'const fs=require("fs"),p=require("path"),d=process.argv[1]; fs.writeFileSync(p.join(d,"fork-builder.json"),JSON.stringify({extends:p.resolve("apps/desktop/electron-builder.yml"),mac:{identity:null},afterPack:p.join(d,"noop-hook.cjs"),afterSign:p.join(d,"noop-hook.cjs"),afterAllArtifactBuild:p.join(d,"noop-hook.cjs")}))' "$fork_tmp"
arch="$(node -p 'process.arch')"
(cd packages/daemon && node scripts/pkg-build.mjs --target="macos-$arch")
cp "packages/daemon/dist/bin/bridge-agent-macos-$arch" apps/desktop/resources/bridge-agent
node -e 'const fs=require("fs"),p=require("path"); const pkg=require.resolve("node-pty/package.json",{paths:[p.resolve("packages/daemon")]}); fs.copyFileSync(p.join(p.dirname(pkg),"prebuilds","darwin-"+process.arch,"spawn-helper"),"apps/desktop/resources/spawn-helper")'
(cd apps/desktop && pnpm build)
(cd apps/desktop && env -i HOME="$fork_tmp/home" TMPDIR="$fork_tmp/tmp" PATH="$PATH" CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --config "$fork_tmp/fork-builder.json" --mac --dir --publish never)
case "$arch" in arm64) app="apps/desktop/dist/mac-arm64/jerico.app" ;; x64) app="apps/desktop/dist/mac/jerico.app" ;; *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; esac
chmod +x "$app/Contents/Resources/bridge-agent" "$app/Contents/Resources/spawn-helper"
```

The app lands in `apps/desktop/dist/mac-arm64/` on Apple silicon and `apps/desktop/dist/mac/` on Intel. It is unsigned, so macOS will
only open it after you allow it in System Settings → Privacy & Security.

## FAQ

<details><summary>How is this different from running agents in tmux?</summary>

Tmux gives you terminal panes. The hosted service adds a dependency graph, role assignment, dispatch across connected machines and task-context handoff. The local agent still runs the CLIs in PTYs.

</details>

<details><summary>Can an agent drive Jerico?</summary>

Yes. An MCP-connected orchestrator can create tasks, spawn and assign workers, inspect output and report work complete through the hosted service. The local MCP server in this repository exposes project tools to compatible agents.

</details>

<details><summary>What if a machine disconnects or the service restarts?</summary>

For an approved run, the hosted service persists tasks and dependencies and can return the run to a paused state for resumption after reconnect. A live CLI session may need recovery; do not assume every in-flight command finished. An unapproved plan has no such run-recovery guarantee.

</details>

<details><summary>Can a run use several machines?</summary>

Yes. Run one connected local agent on each machine. The hosted service can dispatch independent ready tasks across them.

</details>

<details><summary>When do agents write files?</summary>

A planner may write planning artifacts while preparing the plan. Implementation tasks wait for your plan approval. Once dispatched, local agents run with your account's file permissions.

</details>

<details><summary>What stops an agent from running `rm -rf`?</summary>

The hosted service holds task text containing recognized destructive instructions before dispatch and asks for another confirmation. This does not inspect every later CLI command. The local agent runs without a sandbox and uses each CLI's configured execution behavior; supported unattended modes can disable confirmation prompts.

</details>

<details><summary>Is there a mobile app?</summary>

There is no native mobile app. The hosted web interface can be used from a phone to inspect a run or approve a plan.

</details>

<details><summary>Is the whole system open source?</summary>

No. This repository contains the local client packages listed above. The service and web interface are closed source.

</details>

<details><summary>Can I self-host?</summary>

Self-hosting is not available today. This repository does not contain the server or web interface needed to deploy it.

</details>

## More

[CONTRIBUTING.md](../CONTRIBUTING.md) — how to contribute ·
[SECURITY.md](../SECURITY.md) — reporting vulnerabilities ·
[LICENSE.md](../LICENSE.md) — the licence map ·
[TRADEMARKS.md](../TRADEMARKS.md) — the Jerico name and logo ·
[Privacy](https://jerico.appnova.io/privacy) ·
[Releases](https://github.com/Appnova-EU-OU/jerico/releases)

[Source and contributions](https://github.com/Appnova-EU-OU/jerico) · [Code issues and product support](https://github.com/Appnova-EU-OU/jerico/issues)
