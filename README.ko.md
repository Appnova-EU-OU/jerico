<p align="center">
  <img src="docs/media/jerico-logo.png" alt="금속 질감의 Jerico 3D 분기 로고" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <strong>한국어</strong> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">CTO처럼 생각하고, 팀처럼 결과물을 내세요.</h3>
<p align="center">이미 사용 중인 AI 에이전트를 여러 대의 자신의 머신에서 통합 관리하세요.<br>
하나의 워크스페이스에서 작업을 계획하고, 독립적인 조사 결과를 비교하고, 결정을 승인한 뒤 검증된 변경 사항을 반영하세요.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>다운로드</strong></a> ·
  <a href="#quick-start">빠른 시작</a> ·
  <a href="https://jerico.appnova.io">호스팅 앱 열기</a> ·
  <a href="mailto:hello@appnova.io">호스팅 이용 신청</a> ·
  <a href="docs/tutorials/README.md">17개 튜토리얼</a> ·
  <a href="docs/client-reference.md">기술 레퍼런스</a> ·
  <a href="CONTRIBUTING.md">기여하기</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex, Antigravity가 각기 다른 색의 연결선을 통해 Jerico 제어 센터로 연결되는 모습">
</p>

**오픈 클라이언트 + 호스팅 제어 플레인.** 이곳은 Jerico의 오픈 코어 클라이언트 저장소입니다. 로컬 에이전트, 데스크톱 애플리케이션, MCP 서버 및 공용 도구가 공개되어 있습니다. 호스팅 웹 인터페이스와 계획 수립, 작업 큐, 작업 배정 및 릴레이 서비스는 비공개 소스이며 현재 초대제로만 이용할 수 있습니다. 현재 자체 호스팅은 지원하지 않습니다. [라이선스 구성](LICENSE.md) 및 [아키텍처](#what-runs-where)를 참조하세요.

**Jerico 비전 영상 (32초)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[원본 MP4 다운로드](docs/media/jerico-brand-film.mp4) · [미디어 출처](docs/media/CREDITS.md)

<sub>제품의 비전을 표현한 예시 영상입니다. 실제 실행 장면이나 제3자의 지지를 의미하지 않습니다.</sub>

<a name="why-jerico"></a>

## 왜 Jerico인가요?

소규모 소프트웨어 팀의 미래는 단순히 더 많은 AI 터미널에 있지 않습니다. 중요한 것은 작업의 맥락과 제어권을 잃지 않으면서 여러 작업을 조율하는 능력입니다.

| 작업 영역 | Jerico로 할 수 있는 일 |
|---|---|
| **하나의 워크스페이스, 여러 에이전트** | 설치된 코딩 CLI를 열고 머신을 연결하여 병렬 세션을 모니터링하고 개별 프로젝트를 관리합니다. |
| **독립적인 검증 근거** | Orchestration Clash로 조사 결과를 비교하고 의견 차이를 분석하여 수정 방향을 합의합니다. |
| **계획 → 승인 → 구현** | 명세를 의존성 순서에 따른 작업으로 나누고 계획을 검토한 뒤 실행 가능한 작업을 배정합니다. |
| **반복 가능한 워크플로** | Automations, Duty Inbox, 페르소나 및 재사용 가능한 팀 스키마로 반복되는 작업을 조율합니다. |
| **공유 맥락** | Blueprint, 팀 규칙, Event Log, 프로젝트 맥락으로 계획을 유지하고, Codegraph로 호출 관계와 diff의 영향을 조사합니다. |
| **검토 및 결과물 반영** | 변경된 파일과 세션 결과물을 확인하고, 리뷰어, 스모크 테스트, 풀 리퀘스트를 활용하면서 최종 결정은 사람이 내립니다. |

<a name="agents"></a>

Jerico는 이미 설치된 CLI를 조율합니다. Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, 일반 셸 및 선택적으로 활성화하는 Pi를 지원합니다. 일반적으로 기존 CLI 로그인 정보를 이용하지만, Pi는 별도의 워크스페이스 로그인을 사용합니다. [전체 호환성 표](docs/client-reference.md#agents).

위 워크플로에는 호스팅 서비스가 필요합니다. 오픈 클라이언트 단독으로 제공되는 기능이 아니며, 에이전트가 올바른 결과물을 생성한다는 보장도 아닙니다.

<a name="what-it-looks-like"></a>
<a name="see-it-in-action"></a>

## 실제 사용 모습

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator가 연결된 세 개의 작업자 세션에 작업 지시를 배정하고 결과 보고서를 확인하는 모습" width="860"></p>

<a name="how-a-run-works-hosted"></a>

이 녹화 영상은 작업 지시를 직접 배정하는 모습을 보여 주며, 의존성 순서에 따라 구성된 계획의 승인 과정을 보여 주는 것은 아닙니다. [호스팅 환경의 실행 방식](docs/client-reference.md#how-a-run-works-hosted)을 읽어 보세요. [추가 호스팅 워크플로 녹화 영상](docs/client-reference.md#what-it-looks-like)과 [전체 튜토리얼 라이브러리](docs/tutorials/README.md)도 확인할 수 있습니다.

<a name="get-started"></a>
<a name="quick-start"></a>

## 빠른 시작

설치 전에 [권한 및 데이터 흐름 안내](#permissions-and-sandboxing)를 확인하세요. 로컬 에이전트는 자체 샌드박스 없이 사용자 계정의 권한으로 실행됩니다.

1. [릴리스](https://github.com/Appnova-EU-OU/jerico/releases/latest)를 설치하거나 Node.js 20 이상에서 `npm install -g bridge-agent`를 실행하세요.
2. [hello@appnova.io](mailto:hello@appnova.io)로 호스팅 서비스 이용을 신청하세요. 로그인한 뒤 웹 앱([`/connect`](https://jerico.appnova.io/connect))에서 **Connect a machine**을 열고 **Generate token**을 선택하세요.
3. 토큰을 앱에 붙여넣거나 `bridge-agent auth`를 실행하여 머신을 연결하세요.
4. 프로젝트를 추가하고 설치된 에이전트를 실행하여 터미널을 여세요. CLI를 처음 실행할 때 표시되는 신뢰 또는 연동 관련 대화 상자를 확인한 뒤 진행하세요.

| 플랫폼 | 데스크톱 | 로컬 에이전트 |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | 코드 서명 및 공증 완료 | 포그라운드 또는 백그라운드 실행 |
| Linux | — | npm을 통한 포그라운드 실행 |
| Windows 10 / 11 x64 | 서명되지 않은 설치 파일; macOS보다 릴리스가 늦을 수 있음 | 함께 제공되는 백그라운드 프로세스 |

Windows 설치 파일은 알 수 없는 게시자에 대한 경고를 표시할 수 있습니다. 설치하기 전에 릴리스와 파일을 검토하세요. [설치 및 플랫폼 세부 정보](docs/client-reference.md#get-started)를 참조하세요.

**첫 실행:** Claude Code는 프로젝트 폴더를 신뢰할지 확인할 수 있으며, 다른 CLI도 연동 여부를 물을 수 있습니다. 승인하기 전에 폴더와 요청된 권한을 확인하고, 예상치 못한 요청이라면 취소하세요. 확인 창이 표시되었다고 해서 에이전트 실행에 실패했다는 뜻은 아닙니다. 초기 설정을 완료하기 위해 보안 검사를 비활성화하지 마세요.

<a name="17-guided-tutorials"></a>

## 17개 가이드 튜토리얼

GitHub를 떠나지 않고 Jerico를 단계별로 배워 보세요. 제목을 선택하면 전체 학습 단계를 읽을 수 있고, 애니메이션 미리 보기를 클릭하면 GitHub 기본 동영상 플레이어가 열립니다. 각 튜토리얼에서 원본 MP4를 다운로드할 수 있습니다. 상세 튜토리얼 본문은 영어로 제공되며, 일부 공식 영상에는 영어와 튀르키예어 자막이 준비되어 있습니다. [전체 튜토리얼 라이브러리 둘러보기](docs/tutorials/README.md).

> 이 영상들은 초대제로 운영되는 호스팅 인터페이스를 Orbit Studio 등의 데모 프로젝트로 설명한 예시일 뿐, 실제 실행을 기록한 것이 아닙니다. 공식 짧은 영상 6개는 전체 튜토리얼을 요약하며, 나머지 11개는 인터랙티브 리플레이를 녹화한 영상입니다.

<a name="start-here--0104"></a>

### 시작하기 · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · 에이전트 터미널 비교</a></strong><br><br>
      Codex, Claude Code, Antigravity가 동일한 이슈를 조사하는 과정을 살펴봅니다.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:22 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="튜토리얼 01 시청: 에이전트 터미널 비교" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · 워크스페이스, 머신, 프로젝트 연결</a></strong><br><br>
      워크스페이스를 생성하고 데스크톱 에이전트를 연결한 뒤 프로젝트 폴더를 선택합니다.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:26 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="튜토리얼 02 시청: 워크스페이스, 머신, 프로젝트 연결" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Orchestrator 및 Blueprint 초기화</a></strong><br><br>
      Orchestrator 세션을 시작하고 맥락을 승인한 뒤 저장된 Blueprint에서 세션을 다시 시작합니다.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">GitHub에서 시청 →</a> · 1:10 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="튜토리얼 03 시청: Orchestrator 및 Blueprint 초기화" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · 파일 변경 사항 확인</a></strong><br><br>
      수정된 파일을 검토하고 작업 중인 diff를 main 브랜치와 비교합니다.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:14 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="튜토리얼 04 시청: 파일 변경 사항 확인" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="investigate-fix--review--0510"></a>

### 조사, 수정 및 검토 · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      수정 방향을 합의하기 전에 동일한 기준 버전에서 얻은 독립적인 조사 결과를 비교합니다.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">GitHub에서 시청 →</a> · 1:34 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="튜토리얼 05 시청: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · 합의된 수정 사항 구현</a></strong><br><br>
      검증된 명세를 별도의 worktree에서 작업하는 개발자 에이전트에게 전달합니다.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">GitHub에서 시청 →</a> · 1:19 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="튜토리얼 06 시청: 합의된 수정 사항 구현" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · 풀 리퀘스트 검토 및 병합</a></strong><br><br>
      동일한 커밋을 독립적으로 검토한 후 사람에게 병합 승인을 요청합니다.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:52 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="튜토리얼 07 시청: 풀 리퀘스트 검토 및 병합" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Event Log에서 작업 재개</a></strong><br><br>
      새 세션에서 이전 결정, 검증 근거 및 다음으로 합의한 테스트를 복원합니다.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:12 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="튜토리얼 08 시청: Event Log에서 작업 재개" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Codegraph로 코드 추적</a></strong><br><br>
      모든 파일을 다시 읽지 않고 인덱싱된 심볼과 호출 관계를 추적합니다.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:14 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="튜토리얼 09 시청: Codegraph로 코드 추적" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · 재연결 회귀 테스트 검증</a></strong><br><br>
      재연결 테스트를 반복하고 보고된 리스너 수와 데이터 행 수를 확인합니다.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:32 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="튜토리얼 10 시청: 재연결 회귀 테스트 검증" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="automate--scale--1117"></a>

### 자동화 및 확장 · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Flow로 GitHub 이슈 자동화</a></strong><br><br>
      이슈 접수, 검증, 승인, 스모크 테스트, 풀 리퀘스트를 하나의 흐름으로 연결합니다.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:30 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="튜토리얼 11 시청: Flow로 GitHub 이슈 자동화" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Jira 페르소나 스케줄링</a></strong><br><br>
      페르소나와 반복 작업을 설정한 뒤 아침 브리핑을 확인합니다.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:20 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="튜토리얼 12 시청: Jira 페르소나 스케줄링" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · 리뷰 팀 스키마 재사용</a></strong><br><br>
      에이전트와 모델의 선택 사항을 저장한 뒤 다른 조사 작업에 같은 팀을 적용합니다.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:34 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="튜토리얼 13 시청: 리뷰 팀 스키마 재사용" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · 상충하는 에이전트 보고서 검증</a></strong><br><br>
      서로 다른 가설을 비교하고 재현 가능한 테스트로 수정 사항을 검증합니다.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:18 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="튜토리얼 14 시청: 상충하는 에이전트 보고서 검증" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · 프로젝트 팀 간 전환</a></strong><br><br>
      기존 팀이 계속 작업하는 동안 다른 프로젝트를 확인합니다.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:39 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="튜토리얼 15 시청: 프로젝트 팀 간 전환" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · 세션 결과물 확인</a></strong><br><br>
      세션 중 생성된 미디어와 기타 파일을 검색하고 필터링하여 검토합니다.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:18 · 공식 영상
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="튜토리얼 16 시청: 세션 결과물 확인" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · iOS Simulator 상호작용 확인</a></strong><br><br>
      시뮬레이터 도크를 열고 갤러리를 양방향으로 스와이프하는 녹화 장면을 살펴봅니다.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">GitHub에서 시청 →</a> · 0:18 · 인터랙티브 리플레이
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="튜토리얼 17 시청: iOS Simulator 상호작용 확인" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## 어디서 무엇이 실행되나요?

```mermaid
flowchart LR
  B["브라우저"] -- HTTPS / WSS --> UI
  subgraph H["호스팅 Jerico 서비스 - 비공개 소스"]
    UI["웹 인터페이스"] --> O["계획, 작업 큐 및 작업 배정"]
    O --> R["릴레이"]
  end
  R -- 아웃바운드 WSS --> A
  subgraph M["사용자 머신 - 오픈 클라이언트"]
    A["로컬 에이전트"] --> C["로컬 터미널의 AI CLI"]
    C --> P["MCP 서버 및 Codegraph"]
    D["데스크톱 앱"] -. 관리 .-> A
  end
```

<a name="whats-in-this-repository"></a>

| 오픈 클라이언트 / 패키지 | 라이선스 |
|---|---|
| [로컬 에이전트](packages/daemon) (`bridge-agent`) | MIT |
| [MCP 서버](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Inspect runtime](packages/inspect-runtime) | Apache-2.0 |
| [공용 프로토콜](packages/shared) | Apache-2.0 |
| [데스크톱 앱](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### 기술 레퍼런스

- <a name="deployment-options"></a>[배포 옵션](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[에이전트를 직접 실행하는 방식과 비교](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[소스에서 빌드하기](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[소스에서 빌드한 에이전트 실행](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[안전하게 테스트 실행](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[서명되지 않은 데스크톱 앱 패키징](docs/client-reference.md#package-the-desktop-app-unsigned).
- [정확한 라이선스 및 상표 정책](LICENSE.md) · [기여하기](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>
<a name="security--privacy"></a>

### 보안 및 개인정보 보호

로컬 에이전트는 샌드박스 없이 사용자의 계정 권한으로 실행됩니다. 호스팅 서비스의 승인 절차는 정해진 승인 지점에서 인식된 작업 텍스트를 일시 중지할 뿐, CLI에서 실행하는 모든 명령을 **검사하지는 않습니다**. 무인 실행 CLI 모드는 명령 실행에 대한 자체 확인 프롬프트를 비활성화할 수 있습니다. 터미널 출력, 연결된 프로젝트의 메타데이터, 브라우저에서 요청한 파일이나 미리 보기 데이터는 호스팅 서비스를 거쳐 전달될 수 있습니다. 로컬 사용량 한도를 확인하는 과정에서 제공업체의 로그인 자격 증명을 읽고 해당 제공업체에 조회 요청을 보낼 수 있습니다.

민감한 워크스페이스를 연결하기 전에 다음 내용을 읽어 보세요.

- <a name="what-the-service-holds-back"></a>[서비스에서 실행을 보류하는 항목](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[로컬 에이전트의 동작](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[에이전트가 전송하고 읽는 정보](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[서비스로 전송되는 데이터](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[권한 및 샌드박스](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[자격 증명 사용](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>
<a name="join-the-community"></a>

## 커뮤니티에 참여하세요

- [소스 코드 및 기여](CONTRIBUTING.md) — 범위가 명확한 이슈와 Signed-off-by가 포함된 풀 리퀘스트부터 시작하세요.
- [질문과 답변, 아이디어 및 공지](https://github.com/Appnova-EU-OU/jerico/discussions) — 프로젝트 활용 방식, 피드백, 질문을 공유하세요.
- [이슈](https://github.com/Appnova-EU-OU/jerico/issues) · [릴리스](https://github.com/Appnova-EU-OU/jerico/releases) · [행동 강령](CODE_OF_CONDUCT.md) · [보안](SECURITY.md)
- [개인정보 보호](https://jerico.appnova.io/privacy) · [상표 정책](TRADEMARKS.md) · <a name="faq"></a>[기술 레퍼런스 및 FAQ](docs/client-reference.md#faq)

<p align="center"><strong>AI가 더 많은 일손을 제공합니다. Jerico는 제어권을 제공합니다.</strong></p>
