<p align="center">
  <img src="docs/media/jerico-logo.png" alt="Símbolo metálico ramificado de Jerico en 3D" width="120">
</p>
<h1 align="center">Jerico</h1>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>Español</strong> · <a href="README.fr.md">Français</a> · <a href="README.ko.md">한국어</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ar.md">العربية</a>
</p>
<h3 align="center">Piensa como un CTO. Entrega como un equipo.</h3>
<p align="center">Coordina los agentes de IA que ya utilizas en tus propios equipos.<br>
Planifica el trabajo, compara hallazgos independientes, aprueba decisiones y entrega cambios verificados desde un único espacio de trabajo.</p>
<p align="center">
  <a href="https://github.com/Appnova-EU-OU/jerico/releases/latest"><strong>Descargar</strong></a> ·
  <a href="#quick-start">Inicio rápido</a> ·
  <a href="https://jerico.appnova.io">Abrir la aplicación alojada</a> ·
  <a href="mailto:hello@appnova.io">Solicitar acceso al servicio alojado</a> ·
  <a href="docs/tutorials/README.md">17 tutoriales</a> ·
  <a href="docs/client-reference.md">Referencia técnica</a> ·
  <a href="CONTRIBUTING.md">Contribuir</a>
</p>
<p align="center">
  <img src="docs/media/jerico-branches.gif" width="900" alt="Claude Code, Codex y Antigravity se conectan al centro de control de Jerico mediante hilos de colores.">
</p>

**Cliente abierto + plano de control alojado.** Este es el repositorio del cliente open-core de Jerico: aquí se publican el agente local, la aplicación de escritorio, los servidores MCP y las herramientas compartidas. La interfaz web alojada, la planificación, la cola, la asignación de tareas y el servicio de retransmisión siguen siendo de código cerrado y accesibles solo por invitación. Actualmente no hay opción de autoalojamiento. Consulta el [mapa de licencias](LICENSE.md) y la [arquitectura](#what-runs-where).

**Vídeo de la visión de Jerico (32 segundos)**

https://github.com/user-attachments/assets/4bc0d815-9a17-4cbb-80a4-f11e55989328

[Descargar el MP4 original](docs/media/jerico-brand-film.mp4) · [Créditos audiovisuales](docs/media/CREDITS.md)

<sub>Vídeo de marca ilustrativo; no muestra una ejecución real ni implica el respaldo de terceros.</sub>

## ¿Por qué Jerico?

El futuro de los equipos pequeños de software no consiste simplemente en tener más terminales de IA, sino en poder coordinar el trabajo sin perder contexto ni control.

| Área de trabajo | Lo que Jerico te ayuda a hacer |
|---|---|
| **Un espacio de trabajo, múltiples agentes** | Abre las CLI de programación instaladas, conecta equipos, supervisa sesiones en paralelo y gestiona proyectos distintos. |
| **Evidencia independiente** | Usa Orchestration Clash para comparar hallazgos, investigar discrepancias y acordar una corrección. |
| **Planificar → aprobar → implementar** | Convierte una especificación en tareas ordenadas por dependencias, revisa el plan y asigna las tareas listas para ejecutarse. |
| **Flujos de trabajo repetibles** | Usa Automations, Duty Inbox, personas y esquemas de equipo reutilizables para coordinar tareas recurrentes. |
| **Contexto compartido** | Conserva los planes mediante Blueprints, las reglas del equipo, Event Log y el contexto del proyecto; investiga qué funciones llaman al código y el impacto de los cambios con Codegraph. |
| **Revisión y entrega** | Inspecciona los cambios de archivos y los resultados de las sesiones; utiliza revisores, pruebas de humo y pull requests con una decisión humana. |

<a name="agents"></a>

Jerico coordina tus CLI instaladas: Claude Code, Codex, Antigravity, OpenCode, Qwen, Kimi, Forge, GitHub Copilot CLI, Aider, Ollama, una shell convencional y Pi opcional. Por lo general, utiliza las sesiones de inicio existentes en tus CLI; Pi usa un inicio de sesión independiente por espacio de trabajo. [Matriz de compatibilidad completa](docs/client-reference.md#agents).

Los flujos de trabajo anteriores requieren el servicio alojado. No son funciones independientes del cliente abierto ni garantizan que los agentes produzcan resultados correctos.

<a name="what-it-looks-like"></a>

## Véelo en acción

<p align="center"><img src="docs/media/orchestration-run.gif" alt="Orchestrator asigna instrucciones a tres sesiones de agentes conectadas y supervisa sus informes" width="860"></p>

<a name="how-a-run-works-hosted"></a>

La grabación muestra el envío directo de instrucciones, no la aprobación de un plan ordenado por dependencias. Lee [cómo funciona una ejecución en el servicio alojado](docs/client-reference.md#how-a-run-works-hosted). Explora [más grabaciones de flujos alojados](docs/client-reference.md#what-it-looks-like) y la [biblioteca completa de tutoriales](docs/tutorials/README.md).

<a name="get-started"></a>

<a name="quick-start"></a>

## Inicio rápido

Antes de instalar, consulta la [información sobre permisos y flujo de datos](#permissions-and-sandboxing): el agente local se ejecuta con los permisos de tu cuenta, sin un entorno aislado propio.

1. Instala una [versión publicada](https://github.com/Appnova-EU-OU/jerico/releases/latest) o, con Node.js 20 o posterior, ejecuta `npm install -g bridge-agent`.
2. Solicita acceso al servicio alojado en [hello@appnova.io](mailto:hello@appnova.io). Inicia sesión, abre **Connect a machine** (conectar un equipo) en la aplicación web ([`/connect`](https://jerico.appnova.io/connect)) y elige **Generate token** (generar token).
3. Pega el token en la aplicación o ejecuta `bridge-agent auth` y conecta tu equipo.
4. Añade un proyecto, inicia un agente instalado y abre su terminal. Revisa cualquier diálogo de confianza o integración que muestre la CLI en la primera ejecución antes de continuar.

| Plataforma | Escritorio | Agente local |
|---|---|---|
| macOS 12+ (Apple silicon / Intel) | Firmado y notarizado | En primer o segundo plano |
| Linux | — | En primer plano mediante npm |
| Windows 10 / 11 x64 | Instalador sin firma; la versión puede ir por detrás de macOS | Proceso en segundo plano incluido |

El instalador de Windows puede mostrar una advertencia de editor desconocido; inspecciona la versión y el archivo antes de instalar. Consulta [los detalles de instalación y plataformas](docs/client-reference.md#get-started).

**Primera ejecución:** Claude Code puede pedirte que confíes en la carpeta del proyecto y otras CLI pueden preguntar por integraciones. Comprueba la carpeta y los permisos solicitados antes de aceptar; cancela si no los esperabas. Un aviso no demuestra que el agente no haya podido iniciarse. No desactives las comprobaciones de seguridad solo para completar la configuración inicial.

## 17 tutoriales guiados

Aprende Jerico paso a paso sin salir de GitHub. Elige el título de una lección para leer los pasos o haz clic en su vista previa animada para abrir el reproductor de vídeo nativo de GitHub. Cada lección permite descargar el MP4 original. Los tutoriales detallados están en inglés; los seis vídeos oficiales tienen subtítulos en inglés y turco. [Explora la biblioteca completa de tutoriales](docs/tutorials/README.md).

> Estas son demostraciones ilustrativas de la interfaz alojada, accesible solo por invitación (incluido el proyecto de ejemplo Orbit Studio), no ejecuciones reales. Seis vídeos oficiales breves resumen las lecciones completas; once son grabaciones de la repetición interactiva.

### Primeros pasos · 01–04

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/compare-agent-terminals.md">01 · Comparar terminales de agentes</a></strong><br><br>
      Sigue a Codex, Claude Code y Antigravity mientras investigan la misma incidencia.<br><br>
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial">Ver en GitHub →</a> · 0:22 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/compare-agent-terminals.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/01-compare-agent-terminals.preview.webp" type="image/webp"><img src="docs/media/tutorials/01-compare-agent-terminals.webp" alt="Ver tutorial 01: Comparar terminales de agentes" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/connect-workspace-machine-project.md">02 · Conectar el espacio de trabajo, el equipo y el proyecto</a></strong><br><br>
      Crea un espacio de trabajo, vincula tu agente de escritorio y elige una carpeta de proyecto.<br><br>
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial">Ver en GitHub →</a> · 0:26 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/connect-workspace-machine-project.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/02-connect-workspace-machine-project.preview.webp" type="image/webp"><img src="docs/media/tutorials/02-connect-workspace-machine-project.webp" alt="Ver tutorial 02: Conectar el espacio de trabajo, el equipo y el proyecto" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/initialize-orchestrator-blueprint.md">03 · Inicializar Orchestrator y Blueprint</a></strong><br><br>
      Inicia una sesión de Orchestrator, aprueba el contexto y continúa desde un Blueprint guardado.<br><br>
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial">Ver en GitHub →</a> · 1:10 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/initialize-orchestrator-blueprint.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/03-initialize-orchestrator-blueprint.preview.webp" type="image/webp"><img src="docs/media/tutorials/03-initialize-orchestrator-blueprint.webp" alt="Ver tutorial 03: Inicializar Orchestrator y Blueprint" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-file-changes.md">04 · Inspeccionar cambios en archivos</a></strong><br><br>
      Revisa archivos modificados y compara el diff de trabajo con la rama principal.<br><br>
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial">Ver en GitHub →</a> · 0:14 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-file-changes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/04-inspect-file-changes.preview.webp" type="image/webp"><img src="docs/media/tutorials/04-inspect-file-changes.webp" alt="Ver tutorial 04: Inspeccionar cambios en archivos" width="360"></picture></a>
    </td>
  </tr>
</table>

### Investigar, corregir y revisar · 05–10

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/orchestration-clash-compare-findings.md">05 · Orchestration Clash</a></strong><br><br>
      Compara hallazgos independientes sobre la misma base antes de acordar una solución.<br><br>
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial">Ver en GitHub →</a> · 1:34 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/orchestration-clash-compare-findings.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/05-orchestration-clash-compare-findings.preview.webp" type="image/webp"><img src="docs/media/tutorials/05-orchestration-clash-compare-findings.webp" alt="Ver tutorial 05: Orchestration Clash" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/implement-the-agreed-fix.md">06 · Implementar la corrección acordada</a></strong><br><br>
      Entrega la especificación verificada a un agente desarrollador en un worktree separado.<br><br>
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial">Ver en GitHub →</a> · 1:19 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/implement-the-agreed-fix.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/06-implement-the-agreed-fix.preview.webp" type="image/webp"><img src="docs/media/tutorials/06-implement-the-agreed-fix.webp" alt="Ver tutorial 06: Implementar la corrección acordada" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/review-and-merge-pull-request.md">07 · Revisar e integrar un pull request</a></strong><br><br>
      Revisa el mismo commit de forma independiente y luego solicita aprobación humana para integrarlo.<br><br>
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial">Ver en GitHub →</a> · 0:52 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/review-and-merge-pull-request.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/07-review-and-merge-pull-request.preview.webp" type="image/webp"><img src="docs/media/tutorials/07-review-and-merge-pull-request.webp" alt="Ver tutorial 07: Revisar e integrar un pull request" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resume-from-event-log.md">08 · Continuar desde el Event Log</a></strong><br><br>
      Recupera decisiones anteriores, evidencia y la siguiente prueba acordada en una sesión nueva.<br><br>
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial">Ver en GitHub →</a> · 0:12 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resume-from-event-log.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/08-resume-from-event-log.preview.webp" type="image/webp"><img src="docs/media/tutorials/08-resume-from-event-log.webp" alt="Ver tutorial 08: Continuar desde el Event Log" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/trace-code-with-codegraph.md">09 · Rastrear el código con Codegraph</a></strong><br><br>
      Sigue los símbolos indexados y los lugares desde los que se invocan, sin volver a leer todos los archivos.<br><br>
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial">Ver en GitHub →</a> · 0:14 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/trace-code-with-codegraph.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/09-trace-code-with-codegraph.preview.webp" type="image/webp"><img src="docs/media/tutorials/09-trace-code-with-codegraph.webp" alt="Ver tutorial 09: Rastrear el código con Codegraph" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/verify-reconnect-regression.md">10 · Verificar una regresión de reconexión</a></strong><br><br>
      Repite una prueba de reconexión e inspecciona los recuentos de listeners y filas que informa.<br><br>
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial">Ver en GitHub →</a> · 0:32 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/verify-reconnect-regression.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/10-verify-reconnect-regression.preview.webp" type="image/webp"><img src="docs/media/tutorials/10-verify-reconnect-regression.webp" alt="Ver tutorial 10: Verificar una regresión de reconexión" width="360"></picture></a>
    </td>
  </tr>
</table>

### Automatizar y escalar · 11–17

<table>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/automate-github-issue-fixes.md">11 · Automatizar incidencias de GitHub con Flow</a></strong><br><br>
      Conecta la recepción de incidencias, la verificación, la aprobación, las pruebas de humo y un pull request.<br><br>
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial">Ver en GitHub →</a> · 0:30 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/automate-github-issue-fixes.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/11-automate-github-issue-fixes.preview.webp" type="image/webp"><img src="docs/media/tutorials/11-automate-github-issue-fixes.webp" alt="Ver tutorial 11: Automatizar incidencias de GitHub con Flow" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/prioritize-jira-with-persona.md">12 · Programar una persona de Jira</a></strong><br><br>
      Configura una persona y una tarea recurrente (duty), y luego inspecciona su resumen matutino.<br><br>
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial">Ver en GitHub →</a> · 0:20 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/prioritize-jira-with-persona.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/12-prioritize-jira-with-persona.preview.webp" type="image/webp"><img src="docs/media/tutorials/12-prioritize-jira-with-persona.webp" alt="Ver tutorial 12: Programar una persona de Jira" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/reuse-review-team-schema.md">13 · Reutilizar un esquema de equipo de revisión</a></strong><br><br>
      Guarda las elecciones de agentes y modelos y aplica el mismo equipo a otra investigación.<br><br>
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial">Ver en GitHub →</a> · 0:34 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/reuse-review-team-schema.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/13-reuse-review-team-schema.preview.webp" type="image/webp"><img src="docs/media/tutorials/13-reuse-review-team-schema.webp" alt="Ver tutorial 13: Reutilizar un esquema de equipo de revisión" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/resolve-conflicting-agent-reports.md">14 · Resolver informes contradictorios de agentes</a></strong><br><br>
      Compara hipótesis contrapuestas y utiliza pruebas reproducibles para comprobar la corrección.<br><br>
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial">Ver en GitHub →</a> · 0:18 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/resolve-conflicting-agent-reports.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/14-resolve-conflicting-agent-reports.preview.webp" type="image/webp"><img src="docs/media/tutorials/14-resolve-conflicting-agent-reports.webp" alt="Ver tutorial 14: Resolver informes contradictorios de agentes" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/switch-between-project-teams.md">15 · Alternar entre equipos de proyecto</a></strong><br><br>
      Consulta otro proyecto mientras el equipo original continúa su trabajo.<br><br>
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial">Ver en GitHub →</a> · 0:39 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/switch-between-project-teams.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/15-switch-between-project-teams.preview.webp" type="image/webp"><img src="docs/media/tutorials/15-switch-between-project-teams.webp" alt="Ver tutorial 15: Alternar entre equipos de proyecto" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/inspect-session-outputs.md">16 · Inspeccionar resultados de sesiones</a></strong><br><br>
      Busca, filtra e inspecciona contenido multimedia y otros archivos generados durante las sesiones.<br><br>
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial">Ver en GitHub →</a> · 0:18 · Vídeo oficial
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/inspect-session-outputs.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/16-inspect-session-outputs.preview.webp" type="image/webp"><img src="docs/media/tutorials/16-inspect-session-outputs.webp" alt="Ver tutorial 16: Inspeccionar resultados de sesiones" width="360"></picture></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="middle">
      <strong><a href="docs/tutorials/control-ios-simulator.md">17 · Inspeccionar una interacción con iOS Simulator</a></strong><br><br>
      Abre el panel del simulador y sigue un deslizamiento grabado en la galería en ambas direcciones.<br><br>
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial">Ver en GitHub →</a> · 0:18 · Repetición interactiva
    </td>
    <td width="50%" valign="middle">
      <a href="docs/tutorials/control-ios-simulator.md#watch-the-tutorial"><picture><source srcset="docs/media/tutorials/17-control-ios-simulator.preview.webp" type="image/webp"><img src="docs/media/tutorials/17-control-ios-simulator.webp" alt="Ver tutorial 17: Inspeccionar una interacción con iOS Simulator" width="360"></picture></a>
    </td>
  </tr>
</table>

<a name="what-runs-where"></a>

## Dónde se ejecuta cada componente

```mermaid
flowchart LR
  B[Navegador] -- HTTPS / WSS --> UI
  subgraph H[Servicio alojado de Jerico - código cerrado]
    UI[Interfaz web] --> O[Planes, cola de tareas y asignación]
    O --> R[Retransmisión]
  end
  R -- WSS saliente --> A
  subgraph M[Tu equipo - cliente abierto]
    A[Agente local] --> C[CLI de IA en terminales locales]
    C --> P[Servidores MCP y Codegraph]
    D[Aplicación de escritorio] -. supervisa .-> A
  end
```

<a name="whats-in-this-repository"></a>

| Cliente abierto / paquete | Licencia |
|---|---|
| [Agente local](packages/daemon) (`bridge-agent`) | MIT |
| [Servidor MCP](packages/mcp-server) | Apache-2.0 |
| [Codegraph](packages/codegraph) | Apache-2.0 |
| [Runtime de inspección](packages/inspect-runtime) | Apache-2.0 |
| [Protocolo compartido](packages/shared) | Apache-2.0 |
| [Aplicación de escritorio](apps/desktop) | Apache-2.0 |

### Referencia técnica

- <a name="deployment-options"></a>[Opciones de despliegue](docs/client-reference.md#deployment-options) · <a name="compared-with-running-agents-by-hand"></a>[Comparación con la ejecución manual de agentes](docs/client-reference.md#compared-with-running-agents-by-hand).
- <a name="build-and-run-from-source"></a>[Compilar desde el código fuente](docs/client-reference.md#build-and-run-from-source) · <a name="run-the-agent-against-the-hosted-service"></a>[Ejecutar un agente compilado desde el código fuente](docs/client-reference.md#run-the-agent-against-the-hosted-service) · <a name="run-the-tests-safely"></a>[Ejecutar pruebas de forma segura](docs/client-reference.md#run-the-tests-safely) · <a name="package-the-desktop-app-unsigned"></a>[Empaquetar la aplicación de escritorio sin firma](docs/client-reference.md#package-the-desktop-app-unsigned).
- [Licencias y marcas registradas en detalle](LICENSE.md) · [Contribuir](CONTRIBUTING.md).

<a name="safety-stated-both-ways"></a>

### Seguridad y privacidad

El agente local se ejecuta con tu cuenta de usuario sin un entorno aislado (sandbox). Las aprobaciones del servicio alojado detienen el texto de tarea reconocido en puntos de control definidos; **no** inspeccionan cada comando que ejecuta una CLI. Los modos desatendidos de las CLI pueden desactivar sus avisos de confirmación. La salida de la terminal, los metadatos de proyectos vinculados y los archivos o datos de vista previa que solicites en el navegador pueden pasar por el servicio alojado. Las comprobaciones locales de cuota pueden leer credenciales de inicio de sesión del proveedor y consultar al proveedor correspondiente.

Lee estos documentos antes de conectar espacios de trabajo con información sensible:

- <a name="what-the-service-holds-back"></a>[Qué retiene el servicio](docs/client-reference.md#what-the-service-holds-back) · <a name="what-the-local-agent-does"></a>[Qué hace el agente local](docs/client-reference.md#what-the-local-agent-does).
- <a name="what-the-agent-sends-and-reads"></a>[Qué envía y lee el agente](docs/client-reference.md#what-the-agent-sends-and-reads) · <a name="what-the-agent-sends-to-the-service"></a>[Datos enviados al servicio](docs/client-reference.md#what-the-agent-sends-to-the-service).
- <a name="permissions-and-sandboxing"></a>[Permisos y aislamiento](docs/client-reference.md#permissions-and-sandboxing) · <a name="other-ai-tools-credentials"></a>[Uso de credenciales](docs/client-reference.md#other-ai-tools-credentials) · [SECURITY.md](SECURITY.md).

<a name="more"></a>

## Únete a la comunidad

- [Código fuente y contribuciones](CONTRIBUTING.md) — empieza con una incidencia bien delimitada y un pull request con sign-off.
- [Preguntas, ideas y anuncios](https://github.com/Appnova-EU-OU/jerico/discussions) — comparte patrones de proyectos, comentarios y preguntas.
- [Incidencias](https://github.com/Appnova-EU-OU/jerico/issues) · [Versiones](https://github.com/Appnova-EU-OU/jerico/releases) · [Código de conducta](CODE_OF_CONDUCT.md) · [Seguridad](SECURITY.md)
- [Privacidad](https://jerico.appnova.io/privacy) · [Política de marcas registradas](TRADEMARKS.md) · <a name="faq"></a>[Referencia técnica y preguntas frecuentes](docs/client-reference.md#faq)

<p align="center"><strong>La IA te dio más manos. Jerico te da el control.</strong></p>
