<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Metallisches, verzweigtes 3D-Logo von Jerico" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <strong>Deutsch</strong> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">Denk wie ein CTO. Liefere wie ein Team.</h3>
<p align="center">Koordiniere die KI-Agenten, die du bereits nutzt, auf deinen eigenen Rechnern.<br>
Plane deine Arbeit, vergleiche unabhängige Befunde, gib Entscheidungen frei und liefere geprüfte Änderungen aus einem einzigen Arbeitsbereich heraus.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>Herunterladen</strong></a> ·
  <a href="#quick-start">Schnellstart</a> ·
  <a href="https://jerico.appnova.io">Gehostete App öffnen</a> ·
  <a href="mailto:hello@appnova.io">Zugang zum gehosteten Dienst anfragen</a> ·
  <a href="docs/tutorials/README.md">17 Tutorials</a> ·
  <a href="docs/client-reference.md">Technische Referenz</a> ·
  <a href="CONTRIBUTING.md">Mitwirken</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex und Antigravity verbinden sich über farbige Stränge mit der Jerico-Steuerzentrale.">
</p>

**Offener Client + gehostete Steuerungsebene.** Dies ist das Open-Core-Repository des Jerico-Clients: Der lokale Agent, die Desktop-App, MCP-Server und gemeinsam genutzte Werkzeuge sind hier veröffentlicht. Die gehostete Weboberfläche sowie die Dienste für Planung, Warteschlangen, Aufgabenverteilung und Weiterleitung bleiben nicht quelloffen und sind nur auf Einladung zugänglich. Self-Hosting ist derzeit nicht verfügbar. Siehe [Lizenzübersicht](LICENSE.md) und [Architektur](#what-runs-where).

**Jericos Visionsfilm (32 Sekunden)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Original-MP4 herunterladen](docs/media/jerico-brand-film.mp4) · [Mediennachweise](docs/media/CREDITS.md)

<sub>Illustrativer Markenfilm, keine Live-Ausführung und keine Empfehlung oder Befürwortung durch Dritte.</sub>

<a name="why-jerico"></a>

## Warum Jerico?

Die Zukunft kleiner Softwareteams besteht nicht einfach aus mehr KI-Terminals. Entscheidend ist die Fähigkeit, Arbeit zu koordinieren, ohne Kontext oder Kontrolle zu verlieren.

| Arbeitsbereich | Wobei dir Jerico hilft |
|---|---|
| **Ein Arbeitsbereich, viele Agenten** | Öffne installierte Coding-CLIs, verbinde Rechner, beobachte parallele Sitzungen und verwalte getrennte Projekte. |
| **Unabhängige Nachweise** | Vergleiche Befunde mit Orchestration Clash, untersuche widersprüchliche Ergebnisse und einige dich auf eine Korrektur. |
| **Planen → Freigeben → Umsetzen** | Zerlege eine Spezifikation in Aufgaben, die nach Abhängigkeiten geordnet sind, prüfe den Plan und verteile ausführungsbereite Aufgaben. |
| **Wiederholbare Workflows** | Koordiniere wiederkehrende Arbeit mit Automations, Duty Inbox, Personas und wiederverwendbaren Teamschemata. |
| **Gemeinsamer Kontext** | Bewahre Pläne mithilfe von Blueprints, Teamregeln, Event Log und Projektkontext; untersuche mit Codegraph aufrufende Funktionen und die Auswirkungen von Codeänderungen (Diffs). |
| **Review und Auslieferung** | Prüfe Dateiänderungen und Sitzungsergebnisse; nutze Reviewer, Smoke-Tests und Pull Requests mit menschlicher Entscheidungsfreigabe. |

<a name="agents"></a>

Jerico koordiniert deine installierten CLIs: Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, eine normale Shell sowie Pi bei ausdrücklicher Aktivierung. In der Regel verwendet Jerico deine bestehende CLI-Anmeldung; Pi benötigt eine separate, arbeitsbereichsspezifische Anmeldung. [Vollständige Kompatibilitätsmatrix](docs/client-reference.md#agents).

Die oben beschriebenen Workflows nutzen den gehosteten Dienst. Sie sind keine eigenständigen Funktionen des offenen Clients und garantieren nicht, dass Agenten korrekte Ergebnisse liefern.

<a name="what-it-looks-like"></a>

<a name="see-it-in-action"></a>

## Jerico in Aktion

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator verteilt einen Arbeitsauftrag an drei verbundene Agenten-Sitzungen und überwacht deren Berichte" width="860"></p>

<a name="how-a-run-works-hosted"></a>

Die Aufnahme zeigt die direkte Verteilung eines Arbeitsauftrags, nicht die Freigabe eines nach Abhängigkeiten geordneten Plans. Lies nach, [wie eine Ausführung im gehosteten Dienst abläuft](docs/client-reference.md#how-a-run-works-hosted). Entdecke [weitere Aufnahmen gehosteter Workflows](docs/client-reference.md#what-it-looks-like) und die [vollständige Tutorial-Sammlung](docs/tutorials/README.md).

<a name="get-started"></a>

<a name="quick-start"></a>

## Schnellstart

Lies vor der Installation die [Hinweise zu Berechtigungen und Datenflüssen](#permissions-and-sandboxing): Der lokale Agent läuft mit den Berechtigungen deines Benutzerkontos, ohne eigene Sandbox.

1. Installiere eine [veröffentlichte Version](https://github.com/Appnova-EU-OU/jerico/releases/latest) oder führe mit Node.js 20 oder neuer `npm install -g bridge-agent` aus.
2. Frage per E-Mail an [hello@appnova.io](mailto:hello@appnova.io) den Zugang zum gehosteten Dienst an. Melde dich an, öffne **Connect a machine** (Rechner verbinden) in der Web-App ([`/connect`](https://jerico.appnova.io/connect)) und wähle **Generate token** (Token erstellen).
3. Füge das Token in die App ein oder führe `bridge-agent auth` aus und verbinde deinen Rechner.
4. Füge ein Projekt hinzu, starte einen installierten Agenten und öffne sein Terminal. Prüfe beim ersten Start sämtliche CLI-Dialoge zur Vertrauensstellung oder Integration, bevor du fortfährst.

| Plattform | Desktop-App | Lokaler Agent |
|---|---|---|
| macOS 12+ (Apple Silicon / Intel) | Signiert und notarisiert | Vordergrund oder Hintergrund |
| Linux | — | Im Vordergrund über npm |
| Windows 10 / 11 x64 | Unsigniertes Installationsprogramm; Versionen können später als für macOS erscheinen | Enthaltener Hintergrundprozess |

Das Windows-Installationsprogramm kann vor einem unbekannten Herausgeber warnen; prüfe die veröffentlichte Version und die Datei vor der Installation. Siehe [Installations- und Plattformdetails](docs/client-reference.md#get-started).

**Erster Start:** Claude Code kann dich fragen, ob du dem Projektordner vertraust; andere CLIs können nach Integrationen fragen. Prüfe den Ordner und die angeforderten Berechtigungen, bevor du zustimmst. Brich bei unerwarteten Anfragen ab. Eine solche Rückfrage ist kein Beleg dafür, dass der Agent nicht gestartet werden konnte. Deaktiviere keine Sicherheitsprüfungen, nur um die Ersteinrichtung abzuschließen.

<a name="17-guided-tutorials"></a>

## 17 Schritt-für-Schritt-Tutorials

Lerne Jerico Schritt für Schritt kennen, ohne GitHub zu verlassen. Wähle einen Tutorial-Titel, um die einzelnen Schritte zu lesen, oder klicke auf die animierte Vorschau, um den nativen GitHub-Videoplayer zu öffnen. In jedem Tutorial steht die Original-MP4-Datei zum Download bereit. Die ausführlichen Tutorials sind weiterhin auf Englisch; Englische und türkische Untertitel sind verfügbar, sofern sie im jeweiligen Tutorial angeboten werden. [Vollständige Tutorial-Sammlung durchsuchen](docs/tutorials/README.md).

> Dies sind illustrative Demonstrationen der nur auf Einladung zugänglichen gehosteten Oberfläche (einschließlich des Demo-Projekts Orbit Studio), keine Live-Ausführungen. Sechs offizielle Kurzclips fassen die vollständigen Tutorials zusammen; elf sind Aufzeichnungen der interaktiven Wiedergabe.

<a name="start-here--0104"></a>

### Einstieg · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Agenten-Terminals vergleichen</a></strong><br><br>
      Verfolge, wie Codex, Claude Code und Antigravity dasselbe Issue untersuchen.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:22 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Tutorial 01 ansehen: Agenten-Terminals vergleichen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Arbeitsbereich, Rechner und Projekt verbinden</a></strong><br><br>
      Erstelle einen Arbeitsbereich, kopple deinen Desktop-Agenten und wähle einen Projektordner.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:26 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Tutorial 02 ansehen: Arbeitsbereich, Rechner und Projekt verbinden" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Orchestrator und Blueprint initialisieren</a></strong><br><br>
      Starte eine Orchestrator-Sitzung, gib den Kontext frei und setze die Arbeit anhand eines gespeicherten Blueprints fort.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 1:10 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Tutorial 03 ansehen: Orchestrator und Blueprint initialisieren" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Dateiänderungen prüfen</a></strong><br><br>
      Prüfe geänderte Dateien und vergleiche den Diff des Arbeitsstands mit dem Hauptbranch.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:14 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Tutorial 04 ansehen: Dateiänderungen prüfen" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="investigate-fix--review--0510"></a>

### Untersuchen, korrigieren und prüfen · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Vergleiche unabhängige Befunde auf derselben Ausgangsbasis, bevor du dich auf eine Korrektur festlegst.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 1:34 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Tutorial 05 ansehen: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Die vereinbarte Korrektur umsetzen</a></strong><br><br>
      Übergib die geprüfte Spezifikation einem Entwickler-Agenten in einem separaten Worktree.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 1:19 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Tutorial 06 ansehen: Die vereinbarte Korrektur umsetzen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Pull Request prüfen und mergen</a></strong><br><br>
      Prüfe denselben Commit unabhängig und fordere anschließend die menschliche Merge-Freigabe an.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:52 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Tutorial 07 ansehen: Pull Request prüfen und mergen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Arbeit anhand des Event Logs fortsetzen</a></strong><br><br>
      Stelle frühere Entscheidungen, Nachweise und den nächsten vereinbarten Test in einer neuen Sitzung wieder her.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:12 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Tutorial 08 ansehen: Arbeit anhand des Event Logs fortsetzen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Code mit Codegraph nachverfolgen</a></strong><br><br>
      Verfolge indizierte Symbole und aufrufenden Code, ohne jede Datei erneut lesen zu müssen.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:14 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Tutorial 09 ansehen: Code mit Codegraph nachverfolgen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Eine Regression bei der Wiederverbindung überprüfen</a></strong><br><br>
      Wiederhole einen Test zur Wiederverbindung und prüfe die gemeldete Anzahl der Listener und Datenzeilen.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:32 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Tutorial 10 ansehen: Eine Regression bei der Wiederverbindung überprüfen" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="automate--scale--1117"></a>

### Automatisieren und skalieren · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · GitHub-Issues mit Flow automatisieren</a></strong><br><br>
      Verknüpfe Issue-Erfassung, Verifikation, Freigabe, Smoke-Tests und einen Pull Request.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:30 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Tutorial 11 ansehen: GitHub-Issues mit Flow automatisieren" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Eine Jira-Persona zeitgesteuert ausführen</a></strong><br><br>
      Konfiguriere eine Persona und eine wiederkehrende Aufgabe (Duty). Prüfe dann ihre morgendliche Zusammenfassung.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:20 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Tutorial 12 ansehen: Eine Jira-Persona zeitgesteuert ausführen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · Ein Review-Teamschema wiederverwenden</a></strong><br><br>
      Speichere die Auswahl der Agenten und Modelle und setze dasselbe Team anschließend für eine andere Untersuchung ein.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:34 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Tutorial 13 ansehen: Ein Review-Teamschema wiederverwenden" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Widersprüchliche Agentenberichte klären</a></strong><br><br>
      Vergleiche konkurrierende Hypothesen und prüfe die Korrektur anhand reproduzierbarer Tests.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:18 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Tutorial 14 ansehen: Widersprüchliche Agentenberichte klären" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Zwischen Projektteams wechseln</a></strong><br><br>
      Prüfe ein anderes Projekt, während das ursprüngliche Team seine Arbeit fortsetzt.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:39 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Tutorial 15 ansehen: Zwischen Projektteams wechseln" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Sitzungsergebnisse prüfen</a></strong><br><br>
      Finde, filtere und prüfe Medien sowie andere Dateien, die während der Sitzungen entstanden sind.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:18 · Offizieller Kurzclip
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Tutorial 16 ansehen: Sitzungsergebnisse prüfen" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · Eine iOS-Simulator-Interaktion prüfen</a></strong><br><br>
      Öffne das Simulator-Dock und verfolge eine aufgezeichnete Wischbewegung in der Galerie in beide Richtungen.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">Auf GitHub ansehen →</a> · 0:18 · Interaktive Wiedergabe
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Tutorial 17 ansehen: Eine iOS-Simulator-Interaktion prüfen" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## Was läuft wo?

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

| Offener Client / Paket | Lizenz |
|---|---|
| [Lokaler Agent](packages/daemon) (`bridge-agent`) | MIT |
| [MCP-Server](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Inspect-Laufzeitumgebung](packages/inspect-runtime) | Apache-2.0 |
| [Gemeinsames Protokoll](packages/shared) | Apache-2.0 |
| [Desktop-App](apps/desktop) | Apache-2.0 |

<a name="technical-reference"></a>

### Technische Referenz

- <a name="deployment-options"></a>[Bereitstellungsoptionen](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Vergleich mit der manuellen Agentenausführung](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Aus dem Quellcode bauen](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Aus dem Quellcode gebauten Agenten ausführen](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Tests sicher ausführen](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[Unsignierte Desktop-App paketieren](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Genaue Lizenz- und Markenbestimmungen](LICENSE.md) · [Mitwirken](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

<a name="security--privacy"></a>

### Sicherheit und Datenschutz

Der lokale Agent läuft unter deinem Benutzerkonto, ohne Sandbox. Die Freigaben im gehosteten Dienst halten erkannte Aufgabentexte an festgelegten Kontrollpunkten an; sie prüfen **nicht** jeden von einer CLI ausgeführten Befehl. Unbeaufsichtigte CLI-Modi können ihre Bestätigungsabfragen deaktivieren. Terminalausgaben, verknüpfte Projektmetadaten sowie Dateien oder Vorschaudaten, die du im Browser anforderst, können über den gehosteten Dienst übertragen werden. Lokale Kontingentprüfungen können Anmeldedaten der Anbieter lesen und den jeweiligen Anbieter abfragen.

Lies diese Hinweise, bevor du Arbeitsbereiche mit sensiblen Daten verbindest:

- <a name="what-the-service-holds-back"></a>[Welche Aufgaben der Dienst zurückhält](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[Was der lokale Agent tut](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[Was der Agent sendet und liest](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[An den Dienst übermittelte Daten](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[Berechtigungen und Sandbox-Isolierung](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Verwendung von Anmeldedaten](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

<a name="join-the-community"></a>

## Werde Teil der Community

- [Quellcode und Beiträge](CONTRIBUTING.md) – beginne mit einem klar abgegrenzten Issue und einem Pull Request mit Sign-off.
- [Fragen und Antworten, Ideen und Ankündigungen](https://github.com/Appnova-EU-OU/jerico/discussions) – teile deine bewährten Projektabläufe, dein Feedback und deine Fragen.
- [Issues](https://github.com/Appnova-EU-OU/jerico/issues) · [Veröffentlichungen](https://github.com/Appnova-EU-OU/jerico/releases) · [Verhaltenskodex](CODE_OF_CONDUCT.md) · [Sicherheit](SECURITY.md)
- [Datenschutz](https://jerico.appnova.io/privacy) · [Markenrichtlinie](TRADEMARKS.md) · <a name="faq"></a>[Technische Referenz & FAQ](docs/client-reference.md#faq)

<p align="center"><strong>KI hat dir mehr helfende Hände gegeben. Jerico gibt dir die Kontrolle.</strong></p>
