<p align="center">
  <img src="docs/media/jerico-logo.png" alt="メタリックな立体感のある Jerico の分岐ロゴ" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <strong>日本語</strong> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">CTO のように考え、チームのように成果を届ける。</h3>
<p align="center">すでに利用している AI エージェントを、手元の複数のマシンにまたがって統合管理。<br>
ひとつのワークスペースで作業を計画し、独立した調査結果を比較して判断を承認し、検証済みの変更をリリースできます。</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>ダウンロード</strong></a> ·
  <a href="#quick-start">クイックスタート</a> ·
  <a href="https://jerico.appnova.io">ホスト型アプリを開く</a> ·
  <a href="mailto:hello@appnova.io">ホスト型サービスの利用申請</a> ·
  <a href="docs/tutorials/README.md">17 本のチュートリアル</a> ·
  <a href="docs/client-reference.md">技術リファレンス</a> ·
  <a href="CONTRIBUTING.md">コントリビュート</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code、Codex、Antigravity が色分けされた接続線を通じて Jerico のコントロールセンターにつながる様子。">
</p>

**オープンクライアント + ホスト型コントロールプレーン。** ここは Jerico のオープンコア・クライアントリポジトリです。ローカルエージェント、デスクトップアプリケーション、MCP サーバー、共通ツールを公開しています。ホスト型 Web インターフェースと計画、キュー、タスクの割り当て、リレーサービスは引き続きクローズドソースで、招待制です。現時点ではセルフホスティングに対応していません。[ライセンス構成](LICENSE.md) と [アーキテクチャ](#what-runs-where) を参照してください。

**Jerico ビジョン映像（32 秒）**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[オリジナルの MP4 をダウンロード](docs/media/jerico-brand-film.mp4) · [メディアの出典](docs/media/CREDITS.md)

<sub>製品ビジョンを表現したイメージ映像です。実際の処理の実行や第三者による支持を示すものではありません。</sub>

<a name="why-jerico"></a>

## Jerico を選ぶ理由

小規模なソフトウェアチームに必要なのは、単に AI ターミナルの数を増やすことではありません。コンテキストと制御を失わずに、複数の作業を連携させる力です。

| 作業領域 | Jerico でできること |
|---|---|
| **ひとつのワークスペースで複数のエージェント** | インストール済みのコーディング CLI を起動し、マシンを接続し、並列セッションを監視して、個別のプロジェクトを管理できます。 |
| **独立した検証根拠** | Orchestration Clash で調査結果を比較し、意見の相違を検証して修正方針を合意できます。 |
| **計画 → 承認 → 実装** | 仕様を依存関係に沿った順序の作業に分解し、計画をレビューして、着手可能なタスクを割り当てられます。 |
| **繰り返し可能なワークフロー** | Automations、Duty Inbox、ペルソナ、再利用可能なチームスキーマを使って定期的な作業を連携できます。 |
| **共有コンテキスト** | Blueprint、チームルール、Event Log、プロジェクトのコンテキストで計画を保持し、Codegraph で呼び出し元や差分の影響を調査できます。 |
| **レビューと成果の提供** | ファイルの変更やセッション出力を確認し、人間の判断のもとでレビュー担当者、スモークテスト、プルリクエストを活用できます。 |

<a name="agents"></a>

Jerico はインストール済みの CLI を連携させます。対応するのは Claude Code、Codex、Antigravity、OpenCode、Qwen、Kimi、Forge、GitHub Copilot CLI、Aider、Ollama、通常のシェル、オプトインの Pi です。基本的に既存の CLI ログインを利用しますが、Pi では別途ワークスペースへのログインが必要です。[対応状況の一覧](docs/client-reference.md#agents)。

上記のワークフローにはホスト型サービスが関わります。オープンクライアント単体で提供される機能ではなく、エージェントが正しい結果を出すことを保証するものでもありません。

<a name="what-it-looks-like"></a>

<a name="see-it-in-action"></a>

## 実際の使い方を見る

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator が接続済みの 3 つのワーカーセッションに作業概要を割り当て、報告を監視する様子" width="860"></p>

<a name="how-a-run-works-hosted"></a>

この映像は作業概要の直接割り当てを示したもので、依存関係に沿って順序付けられた計画の承認を示したものではありません。[ホスト型サービスでの実行の仕組み](docs/client-reference.md#how-a-run-works-hosted)、[その他のホスト型ワークフローの録画](docs/client-reference.md#what-it-looks-like)、[チュートリアルの全一覧](docs/tutorials/README.md) もご覧ください。

<a name="get-started"></a>

<a name="quick-start"></a>

## クイックスタート

インストールする前に、[権限とデータフローに関する説明](#permissions-and-sandboxing) をお読みください。ローカルエージェントは独自のサンドボックスを持たず、ユーザーアカウントの権限で動作します。

1. [リリース](https://github.com/Appnova-EU-OU/jerico/releases/latest) をインストールするか、Node.js 20 以降で `npm install -g bridge-agent` を実行します。
2. [hello@appnova.io](mailto:hello@appnova.io) にホスト型サービスの利用を申請します。サインインしたら Web アプリの **Connect a machine**（マシンを接続）画面（[`/connect`](https://jerico.appnova.io/connect)）を開き、**Generate token**（トークンを生成）を選択します。
3. アプリにトークンを貼り付けるか、`bridge-agent auth` を実行してマシンを接続します。
4. プロジェクトを追加し、インストール済みのエージェントを起動してターミナルを開きます。初回に CLI の信頼確認や連携に関するダイアログが表示された場合は、続行する前に内容を確認してください。

| プラットフォーム | デスクトップ | ローカルエージェント |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | 署名・Apple の公証済み | フォアグラウンドまたはバックグラウンド |
| Linux | — | npm 経由でフォアグラウンド実行 |
| Windows 10 / 11 x64 | 署名なしのインストーラー。macOS よりリリースが遅れる場合があります | 同梱のバックグラウンドプロセス |

Windows インストーラーは発行元が不明であるという警告を表示する場合があります。インストールする前にリリースとファイルを確認してください。[インストールとプラットフォームの詳細](docs/client-reference.md#get-started) を参照してください。

**初回起動：** Claude Code がプロジェクトフォルダーを信頼するか確認したり、他の CLI が連携に関する確認を求めたりする場合があります。承認前にフォルダーと要求された権限を確認し、予期しない内容であればキャンセルしてください。確認プロンプトの表示は、エージェントの起動に失敗した証拠ではありません。初期設定を終えるためだけにセキュリティチェックを無効にしないでください。

<a name="17-guided-tutorials"></a>

## 17 本のガイド付きチュートリアル

GitHub から離れることなく、Jerico の使い方を段階的に学べます。チュートリアルのタイトルを選ぶと詳しい手順を読めます。アニメーションのプレビューをクリックすると GitHub 標準の動画プレーヤーが開きます。各チュートリアルでオリジナルの MP4 をダウンロードできます。詳細なチュートリアル本文は英語で提供され、一部の公式短編映像には英語・トルコ語字幕も用意されています。[チュートリアルの全一覧を見る](docs/tutorials/README.md)。

> これらは招待制のホスト型インターフェースの例示デモ（Orbit Studio のデモプロジェクトを含む）であり、ライブ実行ではありません。公式短編映像 6 本はそれぞれの詳細なチュートリアルの要約で、残る 11 本はインタラクティブなリプレイの録画です。

<a name="start-here--0104"></a>

### まずはここから · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · エージェントのターミナルを比較する</a></strong><br><br>
      Codex、Claude Code、Antigravity が同じ Issue を調査する様子を追います。<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:22 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="チュートリアル 01 を視聴：エージェントのターミナルを比較する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · ワークスペース・マシン・プロジェクトを接続する</a></strong><br><br>
      ワークスペースを作成し、デスクトップエージェントをペアリングして、プロジェクトフォルダーを選択します。<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:26 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="チュートリアル 02 を視聴：ワークスペース・マシン・プロジェクトを接続する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Orchestrator と Blueprint を初期化する</a></strong><br><br>
      Orchestrator のセッションを開始し、コンテキストを承認して、保存した Blueprint から作業を再開します。<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">GitHub で視聴 →</a> · 1:10 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="チュートリアル 03 を視聴：Orchestrator と Blueprint を初期化する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · ファイルの変更を確認する</a></strong><br><br>
      変更されたファイルをレビューし、作業中の差分を main ブランチと比較します。<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:14 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="チュートリアル 04 を視聴：ファイルの変更を確認する" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="investigate-fix--review--0510"></a>

### 調査・修正・レビュー · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      修正方針の合意前に、同じベースラインでの独立した調査結果を比較します。<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">GitHub で視聴 →</a> · 1:34 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="チュートリアル 05 を視聴：Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · 合意した修正を実装する</a></strong><br><br>
      検証済みの仕様を、別の worktree で動作する開発エージェントに引き渡します。<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">GitHub で視聴 →</a> · 1:19 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="チュートリアル 06 を視聴：合意した修正を実装する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · プルリクエストをレビューしてマージする</a></strong><br><br>
      同じコミットを独立してレビューし、人間によるマージの承認を求めます。<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:52 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="チュートリアル 07 を視聴：プルリクエストをレビューしてマージする" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Event Log から作業を再開する</a></strong><br><br>
      新しいセッションで過去の判断、根拠、次に実行することを合意したテストを復元します。<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:12 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="チュートリアル 08 を視聴：Event Log から作業を再開する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Codegraph でコードを追跡する</a></strong><br><br>
      すべてのファイルを読み直すことなく、インデックス化されたシンボルと呼び出し元を追跡します。<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:14 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="チュートリアル 09 を視聴：Codegraph でコードを追跡する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · 再接続時のリグレッションを検証する</a></strong><br><br>
      再接続テストを繰り返し、報告されたリスナー数と行数を確認します。<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:32 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="チュートリアル 10 を視聴：再接続時のリグレッションを検証する" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="automate--scale--1117"></a>

### 自動化・スケール · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Flow で GitHub Issue 対応を自動化する</a></strong><br><br>
      Issue の取り込み、検証、承認、スモークテスト、プルリクエストを連携させます。<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:30 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="チュートリアル 11 を視聴：Flow で GitHub Issue 対応を自動化する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Jira ペルソナをスケジュールする</a></strong><br><br>
      ペルソナと定期実行する Duty を設定し、朝の作業概要を確認します。<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:20 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="チュートリアル 12 を視聴：Jira ペルソナをスケジュールする" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · レビューチームのスキーマを再利用する</a></strong><br><br>
      エージェントとモデルの選択を保存し、そのチームを別の調査にも適用します。<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:34 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="チュートリアル 13 を視聴：レビューチームのスキーマを再利用する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · エージェント間で矛盾する報告を解決する</a></strong><br><br>
      対立する仮説を比較し、再現可能なテストで修正を確認します。<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:18 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="チュートリアル 14 を視聴：エージェント間で矛盾する報告を解決する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · プロジェクトチームを切り替える</a></strong><br><br>
      元のチームが作業を続けている間に、別のプロジェクトを確認します。<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:39 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="チュートリアル 15 を視聴：プロジェクトチームを切り替える" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · セッション出力を確認する</a></strong><br><br>
      セッション中に作成されたメディアやその他のファイルを検索・絞り込みし、確認します。<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:18 · 公式短編映像
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="チュートリアル 16 を視聴：セッション出力を確認する" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · iOS Simulator の操作を確認する</a></strong><br><br>
      シミュレータードックを開き、ギャラリーで両方向にスワイプする操作の録画を確認します。<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">GitHub で視聴 →</a> · 0:18 · インタラクティブリプレイ
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="チュートリアル 17 を視聴：iOS Simulator の操作を確認する" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## 各コンポーネントの実行環境

```mermaid
flowchart LR
  B["ブラウザー"] -- HTTPS / WSS --> UI
  subgraph H["ホスト型 Jerico サービス - クローズドソース"]
    UI["Web インターフェース"] --> O["計画・タスクキュー・割り当て"]
    O --> R["リレー"]
  end
  R -- アウトバウンド WSS --> A
  subgraph M["手元のマシン - オープンクライアント"]
    A["ローカルエージェント"] --> C["ローカルターミナルの AI CLI"]
    C --> P["MCP サーバーと Codegraph"]
    D["デスクトップアプリ"] -. 監視 .-> A
  end
```

<a name="whats-in-this-repository"></a>

| オープンクライアント / パッケージ | ライセンス |
|---|---|
| [ローカルエージェント](packages/daemon) (`bridge-agent`) | MIT |
| [MCP サーバー](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Inspect ランタイム](packages/inspect-runtime) | Apache-2.0 |
| [共通プロトコル](packages/shared) | Apache-2.0 |
| [デスクトップアプリ](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### 技術リファレンス

- <a name="deployment-options"></a>[デプロイの選択肢](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[エージェントを手動で実行する場合との比較](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[ソースからビルドする](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[ソースからビルドしたエージェントを実行する](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[テストを安全に実行する](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[署名なしのデスクトップアプリをパッケージ化する](docs/client-reference.md#package-the-desktop-app-unsigned).
- [ライセンスと商標の詳細](LICENSE.md) · [コントリビュート](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

<a name="security--privacy"></a>

### セキュリティとプライバシー

ローカルエージェントはサンドボックスを使用せず、ユーザーアカウントの権限で動作します。ホスト型サービスの承認機能は認識されたタスクのテキストを所定のゲートで一時停止するもので、CLI が実行するすべてのコマンドを検査するわけでは**ありません**。無人実行の CLI モードは確認プロンプトを無効にできる場合があります。ターミナル出力、関連するプロジェクトのメタデータ、およびブラウザーで要求したファイルやプレビューデータはホスト型サービスを経由することがあります。ローカルでの利用上限の確認時に、ベンダーのログイン認証情報が読み取られ、対象のベンダーへの問い合わせが行われる場合があります。

機密情報を扱うワークスペースを接続する前に、以下をお読みください。

- <a name="what-the-service-holds-back"></a>[サービスが制限する処理](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[ローカルエージェントの動作](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[エージェントが送信・読み取りするデータ](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[サービスに送信されるデータ](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[権限とサンドボックス](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[認証情報の使用](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

<a name="join-the-community"></a>

## コミュニティに参加する

- [ソースとコントリビュート](CONTRIBUTING.md) — 対象を絞った Issue と Signed-off-by を付けたプルリクエストから始めましょう。
- [Q&A、アイデア、お知らせ](https://github.com/Appnova-EU-OU/jerico/discussions) — プロジェクトでの活用パターン、フィードバック、質問を共有してください。
- [Issue](https://github.com/Appnova-EU-OU/jerico/issues) · [リリース](https://github.com/Appnova-EU-OU/jerico/releases) · [行動規範](CODE_OF_CONDUCT.md) · [セキュリティ](SECURITY.md)
- [プライバシー](https://jerico.appnova.io/privacy) · [商標ポリシー](TRADEMARKS.md) · <a name="faq"></a>[技術リファレンスと FAQ](docs/client-reference.md#faq)

<p align="center"><strong>AI があなたの手を増やし、Jerico が制御する力を届けます。</strong></p>
