<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Emblème ramifié métallique en 3D de Jerico" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <strong>Français</strong> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">Pensez comme un CTO. Livrez comme une équipe.</h3>
<p align="center">Coordonnez les agents IA que vous utilisez déjà sur vos propres machines.<br>
Planifiez le travail, comparez des conclusions indépendantes, validez les décisions et livrez des modifications vérifiées depuis un seul espace de travail.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>Télécharger</strong></a> ·
  <a href="#quick-start">Démarrage rapide</a> ·
  <a href="https://jerico.appnova.io">Ouvrir l’application hébergée</a> ·
  <a href="mailto:hello@appnova.io">Demander l’accès au service hébergé</a> ·
  <a href="docs/tutorials/README.md">17 tutoriels</a> ·
  <a href="docs/client-reference.md">Référence technique</a> ·
  <a href="CONTRIBUTING.md">Contribuer</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex et Antigravity reliés par des filaments colorés au centre de contrôle Jerico.">
</p>

**Client ouvert + plan de contrôle hébergé.** Voici le dépôt du client open core de Jerico : l’agent local, l’application de bureau, les serveurs MCP et les outils partagés y sont publiés. L’interface web hébergée, la planification, la file d’attente, la distribution des tâches et le service de relais restent propriétaires et accessibles uniquement sur invitation. L’auto-hébergement n’est pas disponible actuellement. Consultez la [répartition des licences](LICENSE.md) et l’[architecture](#what-runs-where).

**Film de présentation de la vision Jerico (32 secondes)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Télécharger le MP4 original](docs/media/jerico-brand-film.mp4) · [Crédits des médias](docs/media/CREDITS.md)

<sub>Film de marque illustratif : il ne montre pas une exécution en direct et n’implique aucune approbation par un tiers.</sub>

<a name="why-jerico"></a>

## Pourquoi Jerico ?

L’avenir des petites équipes de développement ne se résume pas à multiplier les terminaux IA. Il s’agit de coordonner le travail sans perdre le contexte ni le contrôle.

| Domaine de travail | Ce que Jerico vous permet de faire |
|---|---|
| **Un espace de travail, plusieurs agents** | Lancez les CLI de développement installées, connectez vos machines, suivez des sessions en parallèle et gérez des projets distincts. |
| **Éléments de preuve indépendants** | Utilisez Orchestration Clash pour comparer les conclusions, examiner les divergences et convenir d’un correctif. |
| **Planifier → valider → implémenter** | Transformez une spécification en tâches ordonnées selon leurs dépendances, examinez le plan et distribuez les tâches prêtes. |
| **Workflows reproductibles** | Utilisez Automations, Duty Inbox, les personas et les schémas d’équipe réutilisables pour coordonner le travail récurrent. |
| **Contexte partagé** | Conservez les plans grâce aux Blueprints, aux règles d’équipe, à l’Event Log et au contexte du projet ; examinez les sites d’appel et l’impact des diffs avec Codegraph. |
| **Revue et livraison** | Inspectez les modifications de fichiers et les résultats de session ; faites appel à des agents de revue, aux smoke tests et aux pull requests, avec une décision humaine. |

<a name="agents"></a>

Jerico coordonne les CLI déjà installées : Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, un shell standard et Pi sur activation explicite. Il utilise généralement vos sessions CLI existantes ; Pi dispose d’une connexion distincte à l’espace de travail. [Matrice de compatibilité complète](docs/client-reference.md#agents).

Les workflows ci-dessus font intervenir le service hébergé. Ils ne constituent ni des fonctionnalités autonomes du client ouvert, ni une garantie que les agents produiront des résultats corrects.

<a name="what-it-looks-like"></a>

<a name="see-it-in-action"></a>

## Découvrez Jerico en action

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator transmet des consignes à trois sessions d’agents connectées et suit leurs rapports" width="860"></p>

<a name="how-a-run-works-hosted"></a>

L’enregistrement illustre l’envoi direct de consignes, et non la validation d’un plan ordonné selon les dépendances. Découvrez [comment fonctionne une exécution hébergée](docs/client-reference.md#how-a-run-works-hosted). Explorez [d’autres enregistrements de workflows hébergés](docs/client-reference.md#what-it-looks-like) et la [bibliothèque complète de tutoriels](docs/tutorials/README.md).

<a name="get-started"></a>

<a name="quick-start"></a>

## Démarrage rapide

Avant l’installation, consultez les [informations relatives aux permissions et aux flux de données](#permissions-and-sandboxing) : l’agent local s’exécute avec les permissions de votre compte, sans sandbox propre.

1. Installez une [version publiée](https://github.com/Appnova-EU-OU/jerico/releases/latest) ou, avec Node.js 20 ou une version ultérieure, exécutez `npm install -g bridge-agent`.
2. Demandez l’accès au service hébergé à [hello@appnova.io](mailto:hello@appnova.io). Connectez-vous, ouvrez **Connect a machine** dans l’application web ([`/connect`](https://jerico.appnova.io/connect)) et choisissez **Generate token**.
3. Collez le jeton dans l’application ou exécutez `bridge-agent auth` et connectez votre machine.
4. Ajoutez un projet, lancez un agent installé et ouvrez son terminal. Examinez toute demande de confiance ou d’intégration émise par la CLI au premier démarrage avant de poursuivre.

| Plateforme | Application de bureau | Agent local |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | Signée et notariée | Au premier plan ou en arrière-plan |
| Linux | — | Au premier plan via npm |
| Windows 10 / 11 x64 | Programme d’installation non signé ; la version peut arriver après celle de macOS | Processus d’arrière-plan inclus |

Le programme d’installation Windows peut afficher un avertissement concernant un éditeur inconnu ; vérifiez la version publiée et le fichier avant l’installation. Consultez les [détails d’installation et de compatibilité](docs/client-reference.md#get-started).

**Premier lancement :** Claude Code peut vous demander de déclarer le dossier du projet comme fiable, et d’autres CLI peuvent demander l’autorisation d’intégrations. Vérifiez le dossier et les permissions demandées avant d’accepter ; annulez toute demande inattendue. Une demande de confirmation ne signifie pas que le lancement de l’agent a échoué. Ne désactivez pas les contrôles de sécurité simplement pour terminer la configuration initiale.

<a name="17-guided-tutorials"></a>

## 17 tutoriels guidés

Apprenez à utiliser Jerico pas à pas sans quitter GitHub. Sélectionnez le titre d’une leçon pour lire les étapes, ou cliquez sur son aperçu animé pour ouvrir le lecteur vidéo natif de GitHub. Les MP4 originaux sont téléchargeables dans chaque leçon. Les leçons détaillées restent en anglais ; les sous-titres sont disponibles lorsqu’ils sont proposés. [Parcourir la bibliothèque complète de tutoriels](docs/tutorials/README.md).

> Il s’agit de démonstrations illustratives de l’interface hébergée, accessible uniquement sur invitation (notamment avec le projet de démonstration Orbit Studio), et non d’exécutions en direct. Six courts extraits officiels résument leur leçon complète ; onze sont des enregistrements de la rediffusion interactive.

### Pour commencer · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Comparer les terminaux des agents</a></strong><br><br>
      Suivez Codex, Claude Code et Antigravity pendant qu’ils analysent la même issue.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:22 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Regarder le tutoriel 01 : Comparer les terminaux des agents" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Connecter l’espace de travail, la machine et le projet</a></strong><br><br>
      Créez un espace de travail, associez votre agent de bureau et choisissez un dossier de projet.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:26 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Regarder le tutoriel 02 : Connecter l’espace de travail, la machine et le projet" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Initialiser Orchestrator et Blueprint</a></strong><br><br>
      Lancez une session Orchestrator, validez le contexte et reprenez depuis un Blueprint enregistré.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">Regarder sur GitHub →</a> · 1:10 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Regarder le tutoriel 03 : Initialiser Orchestrator et Blueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Inspecter les modifications de fichiers</a></strong><br><br>
      Examinez les fichiers modifiés et comparez le diff de travail à la branche principale.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:14 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Regarder le tutoriel 04 : Inspecter les modifications de fichiers" width="360"></picture></a>
    </td>
  </tr>
</table>

### Investiguer, corriger et passer en revue · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Comparez des conclusions indépendantes à partir de la même référence avant de convenir d’un correctif.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">Regarder sur GitHub →</a> · 1:34 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Regarder le tutoriel 05 : Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Implémenter le correctif convenu</a></strong><br><br>
      Confiez la spécification vérifiée à un agent développeur dans un worktree distinct.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">Regarder sur GitHub →</a> · 1:19 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Regarder le tutoriel 06 : Implémenter le correctif convenu" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Passer en revue et fusionner une pull request</a></strong><br><br>
      Examinez indépendamment le même commit, puis demandez à une personne de valider la fusion.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:52 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Regarder le tutoriel 07 : Passer en revue et fusionner une pull request" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Reprendre depuis l’Event Log</a></strong><br><br>
      Retrouvez les décisions précédentes, les éléments de preuve et le prochain test convenu dans une nouvelle session.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:12 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Regarder le tutoriel 08 : Reprendre depuis l’Event Log" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Suivre le code avec Codegraph</a></strong><br><br>
      Suivez les symboles indexés et leurs sites d’appel sans relire chaque fichier.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:14 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Regarder le tutoriel 09 : Suivre le code avec Codegraph" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Vérifier une régression de reconnexion</a></strong><br><br>
      Répétez un test de reconnexion et examinez les nombres d’écouteurs et de lignes rapportés.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:32 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Regarder le tutoriel 10 : Vérifier une régression de reconnexion" width="360"></picture></a>
    </td>
  </tr>
</table>

### Automatiser et passer à l’échelle · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Automatiser les issues GitHub avec Flow</a></strong><br><br>
      Reliez la prise en charge des issues, la vérification, la validation, les smoke tests et une pull request.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:30 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Regarder le tutoriel 11 : Automatiser les issues GitHub avec Flow" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Planifier une persona Jira</a></strong><br><br>
      Configurez une persona et une tâche récurrente, puis examinez son compte rendu matinal.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:20 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Regarder le tutoriel 12 : Planifier une persona Jira" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · Réutiliser un schéma d’équipe de revue</a></strong><br><br>
      Enregistrez les choix d’agents et de modèles, puis mobilisez l’équipe pour une autre investigation.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:34 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Regarder le tutoriel 13 : Réutiliser un schéma d’équipe de revue" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Résoudre les contradictions entre rapports d’agents</a></strong><br><br>
      Comparez les hypothèses divergentes et vérifiez le correctif à l’aide de tests reproductibles.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:18 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Regarder le tutoriel 14 : Résoudre les contradictions entre rapports d’agents" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Passer d’une équipe de projet à une autre</a></strong><br><br>
      Consultez un autre projet pendant que l’équipe initiale poursuit son travail.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:39 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Regarder le tutoriel 15 : Passer d’une équipe de projet à une autre" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Inspecter les résultats de session</a></strong><br><br>
      Recherchez, filtrez et inspectez les médias et autres fichiers produits pendant les sessions.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:18 · Extrait officiel
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Regarder le tutoriel 16 : Inspecter les résultats de session" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · Inspecter une interaction dans iOS Simulator</a></strong><br><br>
      Ouvrez le dock du simulateur et suivez un balayage enregistré dans la galerie, dans les deux sens.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">Regarder sur GitHub →</a> · 0:18 · Rediffusion interactive
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Regarder le tutoriel 17 : Inspecter une interaction dans iOS Simulator" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## Où s’exécute chaque composant ?

```mermaid
flowchart LR
  B[Navigateur] -- HTTPS / WSS --> UI
  subgraph H[Service hébergé Jerico - code propriétaire]
    UI[Interface web] --> O[Plans, file de tâches et distribution]
    O --> R[Relais]
  end
  R -- WSS sortant --> A
  subgraph M[Votre machine - client ouvert]
    A[Agent local] --> C[CLI IA dans les terminaux locaux]
    C --> P[Serveurs MCP et Codegraph]
    D[Application de bureau] -. supervise .-> A
  end
```

<a name="whats-in-this-repository"></a>

| Client ouvert / paquet | Licence |
|---|---|
| [Agent local](packages/daemon) (`bridge-agent`) | MIT |
| [Serveur MCP](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Runtime Inspect](packages/inspect-runtime) | Apache-2.0 |
| [Protocole partagé](packages/shared) | Apache-2.0 |
| [Application de bureau](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### Référence technique

- <a name="deployment-options"></a>[Options de déploiement](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Comparaison avec l’exécution manuelle des agents](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Compiler à partir des sources](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Exécuter un agent compilé à partir des sources](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Exécuter les tests en toute sécurité](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[Créer le paquet non signé de l’application de bureau](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Licences exactes et marques](LICENSE.md) · [Contribuer](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

<a name="security--privacy"></a>

### Sécurité et confidentialité

L’agent local s’exécute sous votre compte utilisateur, sans sandbox. Les validations côté service hébergé suspendent le traitement du texte de tâche reconnu aux points de contrôle définis ; elles **n’inspectent pas** chaque commande exécutée par une CLI. Les modes CLI sans surveillance peuvent désactiver leurs demandes de confirmation. Les sorties du terminal, les métadonnées des projets associés ainsi que les fichiers ou les données d’aperçu que vous demandez dans le navigateur peuvent transiter par le service hébergé. Les vérifications locales de quotas peuvent lire les identifiants d’authentification des fournisseurs et interroger le fournisseur concerné.

Consultez ces informations avant de connecter des espaces de travail sensibles :

- <a name="what-the-service-holds-back"></a>[Ce que le service met en attente](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[Ce que fait l’agent local](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[Ce que l’agent envoie et lit](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[Données envoyées au service](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[Permissions et isolation en sandbox](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Utilisation des identifiants d’authentification](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

<a name="join-the-community"></a>

## Rejoignez la communauté

- [Code source et contributions](CONTRIBUTING.md) — commencez par une issue bien délimitée et une pull request avec sign-off.
- [Questions-réponses, idées et annonces](https://github.com/Appnova-EU-OU/jerico/discussions) — partagez vos pratiques de projet, vos retours et vos questions.
- [Issues](https://github.com/Appnova-EU-OU/jerico/issues) · [Versions publiées](https://github.com/Appnova-EU-OU/jerico/releases) · [Code de conduite](CODE_OF_CONDUCT.md) · [Sécurité](SECURITY.md)
- [Confidentialité](https://jerico.appnova.io/privacy) · [Politique relative aux marques](TRADEMARKS.md) · <a name="faq"></a>[Référence technique et FAQ](docs/client-reference.md#faq)

<p align="center"><strong>L’IA vous a donné plus de bras. Jerico vous donne le contrôle.</strong></p>
