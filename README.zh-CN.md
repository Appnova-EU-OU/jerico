<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Jerico 金属质感 3D 分支标志" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">像 CTO 一样思考，像团队一样交付。</h3>
<p align="center">在自己的多台设备上协调你已经在使用的 AI 智能体。<br>
在同一个工作区规划工作、对比独立调查结果、审批决策并交付经过验证的变更。</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>下载</strong></a> ·
  <a href="#quick-start">快速入门</a> ·
  <a href="https://jerico.appnova.io">打开托管应用</a> ·
  <a href="mailto:hello@appnova.io">申请托管服务访问权限</a> ·
  <a href="docs/tutorials/README.md">17 个教程</a> ·
  <a href="docs/client-reference.md">技术参考</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code、Codex 和 Antigravity 通过彩色线束连接到 Jerico 控制中心。">
</p>

**开放客户端 + 托管控制平面。** 这是 Jerico 的开放核心（open-core）客户端仓库：本地智能体、桌面应用、MCP 服务器和共享工具均在此发布。托管 Web 界面、规划、队列、任务分发和中继服务仍为闭源，并且仅限受邀用户使用。目前不支持自托管。参见[许可证一览](LICENSE.md)和[架构](#what-runs-where)。

**Jerico 愿景短片（32 秒）**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[下载原始 MP4](docs/media/jerico-brand-film.mp4) · [媒体素材鸣谢](docs/media/CREDITS.md)

<sub>本品牌短片仅为示意，并非实时执行演示，也不代表任何第三方的背书。</sub>

## 为什么选择 Jerico？

小型软件团队的未来，不仅意味着拥有更多 AI 终端，更意味着能够在不丢失上下文、不失去控制的前提下协调工作。

| 工作流程 | Jerico 能帮你做什么 |
|---|---|
| **一个工作区，多个智能体** | 启动已安装的编程 CLI、连接多台设备、查看并行会话并管理不同项目。 |
| **独立证据** | 使用 Orchestration Clash（编排交叉核验）对比调查结果、探究分歧，并就修复方案达成一致。 |
| **规划 → 审批 → 实施** | 将规范拆解为按依赖关系排序的任务，审核计划并分发已就绪的任务。 |
| **可重复的工作流** | 使用 Automations（自动化）、Duty Inbox（职责收件箱）、角色（Persona）和可复用的团队配置协调周期性工作。 |
| **共享上下文** | 借助 Blueprints（蓝图）、团队规则、Event Log（事件日志）及项目上下文保留计划；使用 Codegraph 分析调用方和代码差异的影响范围。 |
| **审查与交付** | 检查文件变更和会话产出；结合审查智能体、冒烟检查与 Pull Request，由人做出最终决策。 |

<a name="agents"></a>

Jerico 可以协调你已安装的 CLI：Claude Code、Codex、Antigravity、OpenCode、Qwen、Kimi、Forge、GitHub Copilot CLI、Aider、Ollama、普通 Shell，以及可选择启用的 Pi。通常使用现有的 CLI 登录状态；Pi 则使用单独的工作区登录。[完整兼容性矩阵](docs/client-reference.md#agents)。

上述工作流均涉及托管服务，并非开放客户端的独立功能，也不保证智能体始终产生正确的输出。

<a name="what-it-looks-like"></a>

## 实际演示

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator 向三个已连接的工作智能体会话分发任务简报并监控报告" width="860"></p>

<a name="how-a-run-works-hosted"></a>

该录像展示的是直接分发任务简报，而不是审批按依赖关系排序的计划。阅读[托管工作流的运行方式](docs/client-reference.md#how-a-run-works-hosted)，浏览[更多托管工作流录像](docs/client-reference.md#what-it-looks-like)和[完整教程库](docs/tutorials/README.md)。

<a name="get-started"></a>

<a name="quick-start"></a>

## 快速入门

安装前，请阅读[权限与数据流说明](#permissions-and-sandboxing)：本地智能体以你的账户权限运行，没有自己的沙箱。

1. 安装[发布版本](https://github.com/Appnova-EU-OU/jerico/releases/latest)，或在 Node.js 20 及以上版本的环境中运行 `npm install -g bridge-agent`。
2. 通过 [hello@appnova.io](mailto:hello@appnova.io) 申请托管服务访问权限。登录后，在 Web 应用中打开 **Connect a machine（连接设备）**（[`/connect`](https://jerico.appnova.io/connect)），并选择 **Generate token（生成令牌）**。
3. 将令牌粘贴到应用中，或运行 `bridge-agent auth`，连接你的设备。
4. 添加项目，启动已安装的智能体并打开其终端。首次运行 CLI 时，如果出现信任或集成对话框，请先仔细检查再继续。

| 平台 | 桌面应用 | 本地智能体 |
|---|---|---|
| macOS 12+（Apple 芯片 / Intel） | 已签名及公证 | 前台或后台运行 |
| Linux | — | 通过 npm 在前台运行 |
| Windows 10 / 11 x64 | 未签名的安装程序；版本发布可能晚于 macOS | 内置后台进程 |

Windows 安装程序可能显示未知发布者警告；安装前请检查发布版本及相应文件。参见[安装与平台详情](docs/client-reference.md#get-started)。

**首次运行：** Claude Code 可能要求你信任项目文件夹，其他 CLI 也可能询问集成权限。接受前请检查文件夹及请求的权限；若与预期不符，请取消。出现提示并不意味着智能体启动失败。不要仅为了完成初始设置而关闭安全检查。

## 17 个循序渐进的教程

无需离开 GitHub，即可逐步学习 Jerico。点击课程标题阅读步骤，或点击动态预览，在 GitHub 原生视频播放器中观看。每个课程均提供原始 MP4 下载。[浏览完整教程库](docs/tutorials/README.md)。详细教程仍为英文，并提供已有字幕（以各课程所列为准）。

> 这些是仅限受邀用户使用的托管界面的示意演示（包含 Orbit Studio 演示项目），并非实时执行。六个官方短片是完整课程的摘要，另外十一个则是交互式回放的录像。

### 从这里开始 · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · 对比智能体终端</a></strong><br><br>
      跟随 Codex、Claude Code 和 Antigravity 排查同一个问题。<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:22 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="观看教程 01：对比智能体终端" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · 连接工作区、设备与项目</a></strong><br><br>
      创建工作区，配对桌面智能体，并选择项目文件夹。<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:26 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="观看教程 02：连接工作区、设备与项目" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · 初始化 Orchestrator 与 Blueprint</a></strong><br><br>
      启动 Orchestrator（编排器）会话，审批上下文，并通过已保存的 Blueprint（蓝图）恢复会话。<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 1:10 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="观看教程 03：初始化 Orchestrator 与 Blueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · 检查文件变更</a></strong><br><br>
      审查修改过的文件，并将工作区差异与 main 分支进行比较。<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:14 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="观看教程 04：检查文件变更" width="360"></picture></a>
    </td>
  </tr>
</table>

### 排查、修复与审查 · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash（编排交叉核验）</a></strong><br><br>
      在同一基线之上对比独立调查结果，再就修复方案达成一致。<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 1:34 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="观看教程 05：Orchestration Clash（编排交叉核验）" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · 实施已达成一致的修复方案</a></strong><br><br>
      将验证过的规范交给独立 Git worktree 中的开发智能体。<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 1:19 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="观看教程 06：实施已达成一致的修复方案" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · 审查并合并 Pull Request</a></strong><br><br>
      独立审查同一个提交，然后请求人工审批合并。<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:52 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="观看教程 07：审查并合并 Pull Request" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · 通过 Event Log 恢复会话</a></strong><br><br>
      在新会话中恢复此前的决策、证据及下一项已商定的测试。<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:12 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="观看教程 08：通过 Event Log 恢复会话" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · 使用 Codegraph 追踪代码</a></strong><br><br>
      追踪已索引的符号及调用方，无需重新读取每个文件。<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:14 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="观看教程 09：使用 Codegraph 追踪代码" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · 验证重新连接回归问题</a></strong><br><br>
      重复运行重新连接测试，检查其中报告的监听器数量和行数。<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:32 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="观看教程 10：验证重新连接回归问题" width="360"></picture></a>
    </td>
  </tr>
</table>

### 自动化与规模化 · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · 使用 Flow 自动处理 GitHub Issue</a></strong><br><br>
      串联 Issue 接收、验证、审批、冒烟检查和 Pull Request。<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:30 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="观看教程 11：使用 Flow 自动处理 GitHub Issue" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · 为 Jira Persona 设置定时任务</a></strong><br><br>
      配置角色（Persona）和周期性职责，再查看其晨间简报。<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:20 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="观看教程 12：为 Jira Persona 设置定时任务" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · 复用审查团队配置</a></strong><br><br>
      保存智能体与模型的选择，将该团队配置应用于另一项排查任务。<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:34 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="观看教程 13：复用审查团队配置" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · 解决智能体报告之间的分歧</a></strong><br><br>
      比较不同假设，并通过可复现的测试检验修复方案。<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:18 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="观看教程 14：解决智能体报告之间的分歧" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · 在项目团队之间切换</a></strong><br><br>
      在原团队继续工作的同时，检查另一个项目。<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:39 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="观看教程 15：在项目团队之间切换" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · 检查会话产出</a></strong><br><br>
      查找、筛选并检查会话中产生的媒体及其他文件。<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:18 · 官方短片
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="观看教程 16：检查会话产出" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · 查看 iOS 模拟器交互</a></strong><br><br>
      打开模拟器面板，观看已录制的相册双向滑动操作。<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">在 GitHub 上观看 →</a> · 0:18 · 交互式回放
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="观看教程 17：查看 iOS 模拟器交互" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## 各组件在哪里运行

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

| 开放客户端 / 软件包 | 许可证 |
|---|---|
| [本地智能体](packages/daemon) (`bridge-agent`) | MIT |
| [MCP 服务器](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [检查运行时](packages/inspect-runtime) | Apache-2.0 |
| [共享协议](packages/shared) | Apache-2.0 |
| [桌面应用](apps/desktop) | Apache-2.0 |

### 技术参考

- <a name="deployment-options"></a>[部署选项](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[与手动运行智能体的比较](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[从源码构建](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[运行从源码构建的智能体](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[安全地运行测试](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[打包未签名的桌面应用](docs/client-reference.md#package-the-desktop-app-unsigned).
- [详细许可证与商标说明](LICENSE.md) · [参与贡献](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

### 安全与隐私

本地智能体以你的用户账户运行，不受沙箱隔离。托管审批会在预设的审批节点暂停已识别的任务文本，但**不会**检查 CLI 执行的每条命令。CLI 的无人值守模式可能关闭其确认提示。终端输出、关联项目元数据，以及你在浏览器中请求的文件或预览数据，都可能经过托管服务。本地配额检查可能读取供应商的登录凭据，并向相应供应商发起查询。

连接包含敏感信息的工作区前，请阅读以下内容：

- <a name="what-the-service-holds-back"></a>[服务端会暂停哪些任务](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[本地智能体的职责](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[智能体发送和读取的内容](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[发送至服务端的数据](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[权限与沙箱](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[凭据使用](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

## 加入社区

- [源码与贡献](CONTRIBUTING.md) — 从范围明确的 Issue 和带有签署声明（signed-off）的 Pull Request 开始。
- [问答、想法与公告](https://github.com/Appnova-EU-OU/jerico/discussions) — 分享项目模式、反馈和问题。
- [问题追踪](https://github.com/Appnova-EU-OU/jerico/issues) · [发布版本](https://github.com/Appnova-EU-OU/jerico/releases) · [行为准则](CODE_OF_CONDUCT.md) · [安全](SECURITY.md)
- [隐私](https://jerico.appnova.io/privacy) · [商标政策](TRADEMARKS.md) · <a name="faq"></a>[技术参考与常见问题](docs/client-reference.md#faq)

<p align="center"><strong>AI 给你更多帮手，Jerico 让你掌握全局。</strong></p>
