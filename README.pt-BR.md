<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Símbolo ramificado metálico 3D do Jerico" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <strong>Português (Brasil)</strong> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">Pense como um CTO. Entregue como uma equipe.</h3>
<p align="center">Coordene os agentes de IA que você já usa nas suas próprias máquinas.<br>
Planeje o trabalho, compare conclusões independentes, aprove decisões e entregue alterações verificadas em um único espaço de trabalho.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>Baixar</strong></a> ·
  <a href="#quick-start">Início rápido</a> ·
  <a href="https://jerico.appnova.io">Abrir o app hospedado</a> ·
  <a href="mailto:hello@appnova.io">Solicitar acesso ao serviço hospedado</a> ·
  <a href="docs/tutorials/README.md">17 tutoriais</a> ·
  <a href="docs/client-reference.md">Referência técnica</a> ·
  <a href="CONTRIBUTING.md">Contribuir</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex e Antigravity se conectam ao centro de controle do Jerico por fios coloridos.">
</p>

**Cliente aberto + plano de controle hospedado.** Este é o repositório do cliente open-core do Jerico: o agente local, o aplicativo desktop, os servidores MCP e as ferramentas compartilhadas são publicados aqui. A interface web hospedada, o planejamento, a fila, a distribuição de tarefas e o serviço de retransmissão continuam com código fechado e acesso somente por convite. No momento, não há opção de auto-hospedagem. Consulte o [mapa de licenças](LICENSE.md) e a [arquitetura](#what-runs-where).

**Vídeo da visão do Jerico (32 segundos)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Baixar o MP4 original](docs/media/jerico-brand-film.mp4) · [Créditos de mídia](docs/media/CREDITS.md)

<sub>Vídeo ilustrativo da marca; não representa uma execução real nem o endosso de terceiros.</sub>

<a name="why-jerico"></a>

## Por que Jerico?

O futuro das pequenas equipes de software não se resume a ter mais terminais de IA. Trata-se de conseguir coordenar o trabalho sem perder contexto nem controle.

| Área de trabalho | O que o Jerico ajuda você a fazer |
|---|---|
| **Um espaço de trabalho, vários agentes** | Abra as CLIs de programação instaladas, conecte máquinas, acompanhe sessões em paralelo e gerencie projetos distintos. |
| **Evidências independentes** | Use o Orchestration Clash para comparar conclusões, investigar divergências e chegar a um acordo sobre a correção. |
| **Planejar → aprovar → implementar** | Transforme uma especificação em tarefas ordenadas por dependências, revise o plano e distribua as tarefas prontas para execução. |
| **Fluxos de trabalho repetíveis** | Use Automations, Duty Inbox, personas e esquemas de equipe reutilizáveis para coordenar tarefas recorrentes. |
| **Contexto compartilhado** | Preserve planos com Blueprints, regras da equipe, Event Log e contexto do projeto; use Codegraph para investigar chamadas de código e o impacto de diffs. |
| **Revisão e entrega** | Inspecione alterações em arquivos e resultados das sessões; use revisores, testes de fumaça (smoke tests) e pull requests com decisão humana. |

<a name="agents"></a>

O Jerico coordena as CLIs que você já tem instaladas: Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, um shell convencional e Pi (opcional). Em geral, usa os logins já existentes nas suas CLIs; o Pi usa um login separado para o espaço de trabalho. [Matriz de compatibilidade completa](docs/client-reference.md#agents).

Os fluxos de trabalho acima envolvem o serviço hospedado. Não são funcionalidades independentes do cliente aberto, nem garantem que os agentes produzam resultados corretos.

<a name="what-it-looks-like"></a>
<a name="see-it-in-action"></a>

## Veja em ação

<p align="center"><img src="docs/media/orchestration-run.gif" alt="O Orchestrator envia instruções a três sessões de agentes executores conectadas e acompanha seus relatórios" width="860"></p>

<a name="how-a-run-works-hosted"></a>

A gravação mostra o envio direto de instruções, não a aprovação de um plano ordenado por dependências. Leia [como funciona uma execução no serviço hospedado](docs/client-reference.md#how-a-run-works-hosted). Explore [mais gravações de fluxos no serviço hospedado](docs/client-reference.md#what-it-looks-like) e a [biblioteca completa de tutoriais](docs/tutorials/README.md).

<a name="get-started"></a>
<a name="quick-start"></a>

## Início rápido

Antes de instalar, leia as [informações sobre permissões e fluxo de dados](#permissions-and-sandboxing): o agente local é executado com as permissões da sua conta, sem um sandbox próprio.

1. Instale uma [versão publicada](https://github.com/Appnova-EU-OU/jerico/releases/latest) ou, com Node.js 20 ou superior, execute `npm install -g bridge-agent`.
2. Solicite acesso ao serviço hospedado pelo e-mail [hello@appnova.io](mailto:hello@appnova.io). Faça login, abra **Connect a machine** (conectar uma máquina) no aplicativo web ([`/connect`](https://jerico.appnova.io/connect)) e escolha **Generate token** (gerar token).
3. Cole o token no app ou execute `bridge-agent auth` e conecte sua máquina.
4. Adicione um projeto, inicie um agente instalado e abra seu terminal. Antes de prosseguir, revise quaisquer caixas de diálogo de confiança ou integração exibidas pela CLI na primeira execução.

| Plataforma | Desktop | Agente local |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | Assinado e notarizado | Em primeiro ou segundo plano |
| Linux | — | Em primeiro plano via npm |
| Windows 10 / 11 x64 | Instalador sem assinatura; a versão pode ser lançada depois da versão para macOS | Processo em segundo plano incluído |

O instalador do Windows pode exibir um aviso de editor desconhecido; confira a versão publicada e o arquivo antes de instalar. Consulte os [detalhes de instalação e plataformas](docs/client-reference.md#get-started).

**Primeira execução:** o Claude Code pode pedir que você confirme a confiança na pasta do projeto, e outras CLIs podem perguntar sobre integrações. Confira a pasta e as permissões solicitadas antes de aceitar; cancele caso não esperasse essa solicitação. Uma mensagem de confirmação não prova que o agente falhou ao iniciar. Não desative verificações de segurança apenas para concluir a configuração inicial.

<a name="17-guided-tutorials"></a>

## 17 tutoriais guiados

Aprenda a usar o Jerico passo a passo sem sair do GitHub. Escolha o título de uma lição para ler as etapas ou clique na prévia animada para abrir o player de vídeo nativo do GitHub. O MP4 original está disponível para download em cada lição. Os tutoriais detalhados estão em inglês; os seis vídeos oficiais têm legendas em inglês e turco. [Explore a biblioteca completa de tutoriais](docs/tutorials/README.md).

> Estas são demonstrações ilustrativas da interface hospedada, disponível somente por convite (incluindo o projeto de exemplo Orbit Studio), e não execuções reais. Seis clipes oficiais curtos resumem as lições completas; os outros onze são gravações de replays interativos.

<a name="start-here--0104"></a>

### Comece aqui · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Compare os terminais dos agentes</a></strong><br><br>
      Acompanhe Codex, Claude Code e Antigravity enquanto investigam a mesma questão.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">Assista no GitHub →</a> · 0:22 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Assista ao tutorial 01: Compare os terminais dos agentes" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Conecte espaço de trabalho, máquina e projeto</a></strong><br><br>
      Crie um espaço de trabalho, pareie seu agente desktop e escolha uma pasta de projeto.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">Assista no GitHub →</a> · 0:26 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Assista ao tutorial 02: Conecte espaço de trabalho, máquina e projeto" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Inicialize o Orchestrator e o Blueprint</a></strong><br><br>
      Inicie uma sessão do Orchestrator, aprove o contexto e retome o trabalho a partir de um Blueprint salvo.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">Assista no GitHub →</a> · 1:10 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Assista ao tutorial 03: Inicialize o Orchestrator e o Blueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Inspecione alterações em arquivos</a></strong><br><br>
      Revise os arquivos modificados e compare o diff de trabalho com a branch main.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">Assista no GitHub →</a> · 0:14 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Assista ao tutorial 04: Inspecione alterações em arquivos" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="investigate-fix--review--0510"></a>

### Investigue, corrija e revise · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Compare conclusões independentes sobre a mesma versão de referência antes de chegar a um acordo sobre a correção.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">Assista no GitHub →</a> · 1:34 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Assista ao tutorial 05: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Implemente a correção acordada</a></strong><br><br>
      Entregue a especificação verificada a um agente desenvolvedor em uma worktree separada.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">Assista no GitHub →</a> · 1:19 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Assista ao tutorial 06: Implemente a correção acordada" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Revise e faça o merge de um pull request</a></strong><br><br>
      Revise o mesmo commit de forma independente e, depois, solicite a aprovação humana para o merge.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">Assista no GitHub →</a> · 0:52 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Assista ao tutorial 07: Revise e faça o merge de um pull request" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Retome o trabalho pelo Event Log</a></strong><br><br>
      Recupere decisões anteriores, evidências e o próximo teste acordado em uma nova sessão.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">Assista no GitHub →</a> · 0:12 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Assista ao tutorial 08: Retome o trabalho pelo Event Log" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Rastreie o código com Codegraph</a></strong><br><br>
      Acompanhe símbolos indexados e seus chamadores sem reler todos os arquivos.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">Assista no GitHub →</a> · 0:14 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Assista ao tutorial 09: Rastreie o código com Codegraph" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Verifique uma regressão de reconexão</a></strong><br><br>
      Repita um teste de reconexão e inspecione as contagens de listeners e linhas reportadas.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">Assista no GitHub →</a> · 0:32 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Assista ao tutorial 10: Verifique uma regressão de reconexão" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="automate--scale--1117"></a>

### Automatize e ganhe escala · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Automatize issues do GitHub com Flow</a></strong><br><br>
      Conecte a recepção de issues, a verificação, a aprovação, os testes de fumaça e um pull request.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">Assista no GitHub →</a> · 0:30 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Assista ao tutorial 11: Automatize issues do GitHub com Flow" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Agende uma persona do Jira</a></strong><br><br>
      Configure uma persona e uma tarefa recorrente, depois examine seu relatório matinal.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">Assista no GitHub →</a> · 0:20 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Assista ao tutorial 12: Agende uma persona do Jira" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · Reutilize um esquema de equipe de revisão</a></strong><br><br>
      Salve as escolhas de agentes e modelos e aplique a equipe em outra investigação.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">Assista no GitHub →</a> · 0:34 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Assista ao tutorial 13: Reutilize um esquema de equipe de revisão" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Resolva divergências nos relatórios dos agentes</a></strong><br><br>
      Compare hipóteses concorrentes e use testes reproduzíveis para verificar a correção.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">Assista no GitHub →</a> · 0:18 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Assista ao tutorial 14: Resolva divergências nos relatórios dos agentes" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Alterne entre equipes de projetos</a></strong><br><br>
      Confira outro projeto enquanto a equipe original continua trabalhando.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">Assista no GitHub →</a> · 0:39 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Assista ao tutorial 15: Alterne entre equipes de projetos" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Inspecione os resultados das sessões</a></strong><br><br>
      Encontre, filtre e inspecione arquivos de mídia e outros arquivos gerados durante as sessões.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">Assista no GitHub →</a> · 0:18 · Clipe oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Assista ao tutorial 16: Inspecione os resultados das sessões" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · Inspecione uma interação no iOS Simulator</a></strong><br><br>
      Abra o dock do simulador e acompanhe uma gravação do gesto de deslizar a galeria nos dois sentidos.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">Assista no GitHub →</a> · 0:18 · Replay interativo
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Assista ao tutorial 17: Inspecione uma interação no iOS Simulator" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## O que roda e onde?

```mermaid
flowchart LR
  B["Navegador"] -- HTTPS / WSS --> UI
  subgraph H["Serviço hospedado do Jerico - código fechado"]
    UI["Interface web"] --> O["Planos, fila de tarefas e distribuição"]
    O --> R["Retransmissão"]
  end
  R -- WSS de saída --> A
  subgraph M["Sua máquina - cliente aberto"]
    A["Agente local"] --> C["CLIs de IA em terminais locais"]
    C --> P["Servidores MCP e Codegraph"]
    D["Aplicativo desktop"] -. supervisiona .-> A
  end
```

<a name="whats-in-this-repository"></a>

| Cliente aberto / pacote | Licença |
|---|---|
| [Agente local](packages/daemon) (`bridge-agent`) | MIT |
| [Servidor MCP](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Runtime de inspeção](packages/inspect-runtime) | Apache-2.0 |
| [Protocolo compartilhado](packages/shared) | Apache-2.0 |
| [Aplicativo desktop](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### Referência técnica

- <a name="deployment-options"></a>[Opções de implantação](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Comparação com a execução manual de agentes](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Compile a partir do código-fonte](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Execute um agente compilado a partir do código-fonte](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Execute os testes com segurança](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[Empacote o aplicativo desktop sem assinatura](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Licenciamento e marcas registradas em detalhe](LICENSE.md) · [Contribuindo](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>
<a name="security--privacy"></a>

### Segurança e privacidade

O agente local é executado com as permissões da sua conta de usuário e sem sandbox. As aprovações no serviço hospedado pausam tarefas cujo texto é reconhecido nos pontos de controle definidos; elas **não** inspecionam cada comando executado por uma CLI. Modos de execução sem supervisão da CLI podem desativar seus avisos de confirmação. A saída dos terminais, os metadados dos projetos vinculados e os arquivos ou dados de prévia solicitados no navegador podem passar pelo serviço hospedado. As verificações locais de cotas podem ler credenciais de login dos provedores e consultar o provedor correspondente.

Leia os documentos a seguir antes de conectar espaços de trabalho sensíveis:

- <a name="what-the-service-holds-back"></a>[O que o serviço retém antes da execução](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[O que o agente local faz](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[O que o agente envia e lê](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[Dados enviados ao serviço](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[Permissões e isolamento (sandbox)](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Uso de credenciais](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>
<a name="join-the-community"></a>

## Participe da comunidade

- [Código-fonte e contribuições](CONTRIBUTING.md) — comece com uma issue de escopo bem definido e um pull request com sign-off (Signed-off-by).
- [Perguntas e respostas, ideias e anúncios](https://github.com/Appnova-EU-OU/jerico/discussions) — compartilhe padrões de projetos, feedback e dúvidas.
- [Issues](https://github.com/Appnova-EU-OU/jerico/issues) · [Releases](https://github.com/Appnova-EU-OU/jerico/releases) · [Código de conduta](CODE_OF_CONDUCT.md) · [Segurança](SECURITY.md)
- [Privacidade](https://jerico.appnova.io/privacy) · [Política de marcas registradas](TRADEMARKS.md) · <a name="faq"></a>[Referência técnica e perguntas frequentes](docs/client-reference.md#faq)

<p align="center"><strong>A IA deu a você mais mãos. O Jerico dá a você o controle.</strong></p>
