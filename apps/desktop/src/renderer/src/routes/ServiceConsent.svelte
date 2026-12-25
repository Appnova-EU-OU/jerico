<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { currentStep, WizardStep } from '../stores/wizard.js'
  import WizardShell from '../lib/WizardShell.svelte'
  import { isWindows, thisMachine, trayPlace } from '../lib/platform.js'

  let understood = false
  let status: 'idle' | 'installing' | 'running' | 'error' = 'idle'
  let operationError = ''
  let statusError = ''
  let errorDetail = ''
  let showDetails = false
  let endpointsLoading = true
  let endpointWsUrl = ''
  let configurationError = ''
  let consentLoading = true
  let mounted = true
  let lifecycleReady = false
  let consentedSaved = false
  let detailShortened = false

  function safeError(error: unknown): { summary: string; detail: string } {
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
    const field = error && typeof error === 'object' && 'field' in error ? (error as { field?: unknown }).field : undefined
    const allowedCodes = new Set(['EACCES', 'EEXIST', 'EIO', 'EINVAL', 'ENOENT', 'ENOSPC', 'ENOTDIR', 'EPERM', 'EROFS', 'INVALID_ENDPOINT', 'INVALID_JSON'])
    const allowedFields = new Set(['consentVersion', 'endpoint', 'name', 'profile', 'server', 'settings', 'token'])
    const safeCode = typeof code === 'string' && allowedCodes.has(code) ? code : ''
    const safeField = typeof field === 'string' && allowedFields.has(field) ? field : ''
    const detail = [safeCode, safeField ? `field: ${safeField}` : ''].filter(Boolean).join(' · ')
    return { summary: 'Jerico could not complete this step. Check the settings and try again.', detail: detail.slice(0, 512) }
  }

  function initialize<T>(read: () => Promise<T>, apply: (value: T) => void, failed: () => void): void {
    void Promise.resolve().then(read).then(value => { if (mounted) apply(value) }, () => { if (mounted) failed() })
  }

  onMount(() => {
    initialize(() => window.bridge.getServerEndpoints(), endpoints => {
      if (!endpoints.ok || !endpoints.wsUrl) configurationError = 'Server configuration needs attention. Reopen settings to correct it, then try again.'
      else { endpointWsUrl = endpoints.wsUrl; configurationError = '' }
      endpointsLoading = false
      advanceIfReady()
    }, () => { configurationError = 'Server configuration could not be checked. Reopen settings to retry.'; endpointsLoading = false })
    initialize(() => window.bridge.getConsentStatus(), consent => {
      lifecycleReady = true
      consentLoading = false
      consentedSaved = consent.consented
      advanceIfReady()
    }, () => { statusError = 'Saved consent could not be checked. Reopen this step to retry.'; consentLoading = false })
    return () => { mounted = false }
  })

  function advanceIfReady(): void {
    if (mounted && consentedSaved && !endpointsLoading && !configurationError && !statusError) {
      // Already consented on a prior run — continue to optional permissions.
      // (There used to be an Install step between the two that nothing ever
      // routed to; it was deleted with its enum entry.)
      currentStep.set(WizardStep.Permissions)
    }
  }

  async function runAction(action: 'install' | 'run'): Promise<void> {
    // This synchronous state guard is authoritative even before Svelte updates disabled DOM.
    if (!understood || endpointsLoading || consentLoading || !lifecycleReady || configurationError || statusError || status === 'installing' || status === 'running' || !mounted) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    status = action === 'install' ? 'installing' : 'running'
    operationError = ''
    errorDetail = ''
    detailShortened = false
    const restoreFocus = () => {
      queueMicrotask(() => { if (mounted && active && document.activeElement === document.body) active.focus({ preventScroll: true }) })
    }
    try {
      let consent
      try { consent = await window.bridge.recordConsent() }
      catch (error) { if (mounted) { const safe = safeError(error); await showOperationError('Consent could not be saved. Check that Jerico can write its settings, then retry.', safe.detail) }; return }
      if (!mounted) return
      if (!consent.ok) { await showOperationError('Consent could not be saved. Check that Jerico can write its settings, then retry.'); return }
      let result
      try { result = action === 'install' ? await window.bridge.installDaemon() : await window.bridge.runNow() }
      catch (error) { if (mounted) { const safe = safeError(error); await showOperationError(action === 'install' ? 'The service could not be installed. Check the settings and retry.' : 'Jerico could not start. Check the settings and retry.', safe.detail) }; return }
      if (!mounted) return
      if (result.ok) currentStep.set(WizardStep.Permissions)
      else { await showOperationError(action === 'install' ? 'The service could not be installed. Check the settings and retry.' : 'Jerico could not start. Check the settings and retry.', safeError(result.error).detail) }
    } finally {
      if (mounted) status = operationError ? 'error' : 'idle'
      restoreFocus()
    }
  }

  async function showOperationError(summary: string, detail = ''): Promise<void> {
    operationError = ''
    await tick()
    if (!mounted) return
    operationError = summary
    errorDetail = detail.slice(0, 512)
    detailShortened = detail.length > 512
  }

  $: busy = endpointsLoading || consentLoading || status === 'installing' || status === 'running'
  $: visibleError = configurationError || statusError || operationError
  $: lockedError = Boolean(configurationError || statusError)
</script>

<WizardShell step="service-consent">
  <h2 tabindex="-1">What the daemon can do on {thisMachine}.</h2>
  <p class="p">Read this before installing the background service.</p>

  <!-- Plain-language capability first, the spawn-level truth folded
       underneath, and the sentence that matters — it can read your SSH keys —
       stated rather than softened. -->
  <div class="caps">
    <div>
      <div class="ct">Run programs and AI agents</div>
      <p class="cd">Starts and controls terminal sessions and coding agents on your behalf.</p>
    </div>
    <div>
      <div class="ct">Read and change your files</div>
      <p class="cd">
        Runs as you{isWindows ? '' : ", outside macOS's sandbox"}. It can open and edit any file your account
        can — SSH keys, dotfiles, source code — both through the agents it starts and
        directly, on its own.{#if !isWindows} If you later grant Full
        Disk Access, this also includes
        other applications' data such as messages, mail, and browser history.{/if}
      </p>
      <p class="cd" data-testid="consent-no-prompts">
        Most agents Jerico starts (for example Claude Code, Codex, Qwen, Kimi, Antigravity, GitHub
        Copilot and OpenCode) can read, change and delete files and run commands without asking you
        first. Jerico starts them with their permission prompts turned off and has no setting to turn
        them back on.
      </p>
    </div>
    <div>
      <div class="ct">Control the sessions it starts</div>
      <p class="cd">Types into, resizes and stops those sessions.</p>
    </div>
    <div>
      <div class="ct">See what is on {thisMachine}</div>
      <p class="cd">
        Lists your installed agent CLIs and running dev servers, reads your local Claude
        Code transcripts{isWindows ? '.' : ', and can drive the iOS Simulator.'}
      </p>
    </div>
    <div>
      <div class="ct">Stay connected to your server</div>
      <p class="cd">
        Holds an authenticated outbound connection and carries out the above when you ask
        from the Jerico app. It also checks existing Claude, Codex, Copilot, Kimi
        and Antigravity credentials directly with those providers for usage, then
        shows the readings on {thisMachine}.
      </p>
    </div>
  </div>

  <details>
    <summary>Technical details</summary>
    <div class="tech">
      <div class="tl">Sessions</div>
      <ul>
        <li>
          <code>spawn</code> — start a PTY for any installed agent, with that agent's
          configured execution behavior. Claude Code and Antigravity get
          <code>--dangerously-skip-permissions</code>; Qwen, Kimi and Copilot get
          <code>--yolo</code>. OpenCode sets <code>permission: allow</code> through
          <code>OPENCODE_CONFIG_CONTENT</code>. Aider and Ollama get no additional
          unattended-mode flag. Codex runs with
          <code>--dangerously-bypass-approvals-and-sandbox</code>, which disables
          approval checks and sandboxing and permits host access.
        </li>
        <li><code>input</code> / <code>kill</code> / <code>resize</code> — drive any running PTY</li>
        <li><code>watch_artifact_check</code> / <code>inspect_result</code> — check a
          build artefact, return an inspected element</li>
        <li><code>persona_apply</code> / <code>role_apply</code> — apply a persona or role</li>
        <li><code>permissions_changed</code> — type text into a running panel</li>
        <li><code>set_model</code> / <code>set_daemon_settings</code> — change agent model and daemon settings</li>
      </ul>

      <div class="tl">Files, directly — not only through an agent</div>
      <ul>
        <li><code>file_read</code> / <code>file_write</code> — read and write any file your account can</li>
        <li><code>dir_list</code> / <code>list_dir</code> / <code>project_tree</code> — enumerate directories</li>
        <li><code>git_diff</code> / <code>git_status</code> — read repository state</li>
        <li><code>image_drop</code> / <code>media_preview</code> — write dropped files, read images and video</li>
        <li><code>codegraph_query</code> — query the indexed symbol graph of your code</li>
      </ul>

      <div class="tl">Your machine</div>
      <ul>
        <li><code>detect_agents</code> / <code>detect_dev_servers</code> — enumerate installed CLIs and listening dev servers</li>
        <li>
          <code>claude_sessions_list</code> / <code>claude_session_rename</code> — read and rename
          your local Claude Code transcripts
        </li>
        <li><code>preview_proxy_start</code> / <code>preview_proxy_stop</code> — proxy a local port out through the server</li>
        <li><code>sim_*</code> — drive the iOS Simulator: tap, swipe, type, screenshot, install</li>
      </ul>

      <div class="tl">Data access</div>
      <p>
        Unsandboxed, as your user: <code>~/.ssh</code>, dotfiles, source, shell history.
        With Full Disk Access: other applications' data, including messages, mail, and
        browser history.
      </p>

      <div class="tl">Endpoint</div>
      <p><code>{endpointWsUrl || 'Server configuration required'}</code></p>

      <div class="tl">Usage readings</div>
      <p>
        For Claude Code, Codex, Copilot, Kimi and Antigravity, Jerico can read
        provider credentials: Claude's <code>~/.claude/.credentials.json</code>
        or Keychain item <code>Claude Code-credentials</code>; Codex's
        <code>~/.codex/auth.json</code> or <code>$CODEX_HOME/auth.json</code>;
        Copilot's <code>GH_TOKEN</code>/<code>GITHUB_TOKEN</code>,
        <code>githubToken</code> setting or <code>~/.config/gh/hosts.yml</code>;
        Kimi's <code>KIMI_CODE_API_KEY</code>/<code>KIMI_API_KEY</code>,
        <code>kimiApiKey</code> setting or
        <code>~/.kimi-code/credentials/kimi-code.json</code>; Antigravity's local
        <code>agy</code> process,
        <code>~/.gemini/antigravity-cli/antigravity-oauth-token</code> or
        <code>~/.gemini/oauth_creds.json</code>. Those credentials authenticate
        direct HTTPS requests to <code>api.anthropic.com/api/oauth/usage</code>,
        <code>chatgpt.com/backend-api/wham/usage</code>,
        <code>api.github.com/copilot_internal/user</code>,
        <code>api.kimi.com/coding/v1/usages</code> and
        <code>cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota</code>
        (or its local Antigravity process). Some endpoints are undocumented. Usage results
        stay on {thisMachine}; credentials and requests go to the relevant provider.
        Background checks attempt supported providers about every five minutes
        and may find no credential. The usage reader does not read browser cookies or write, refresh or
        rotate stored credentials. Background refresh does not access Claude's
        Keychain; pressing Refresh may show a Keychain prompt or run
        <code>agy usage --json</code> on supported versions, or <code>agy -p /usage</code> on older or unknown versions.
      </p>
    </div>
  </details>

  <p class="p" style="font-size:12.5px">
    You can remove Jerico at any time: {trayPlace} → <b>manage</b> → uninstall.
  </p>

  <svelte:fragment slot="actions">
    <div class="consent-actions">
      {#if visibleError}
        <div id="service-consent-error" role="alert" aria-atomic="true" class="local-error">{visibleError}</div>
      {/if}
      {#if errorDetail}
        <details class="error-details" bind:open={showDetails}>
          <summary>Error details</summary>
          <pre>{errorDetail}{detailShortened ? '… (shortened)' : ''}</pre>
        </details>
      {/if}
      <label class="consent">
        <input type="checkbox" bind:checked={understood} disabled={busy || lockedError} aria-describedby={visibleError ? 'service-consent-error' : undefined} />
        <span class="box" aria-hidden="true"></span>
        <span class="t">I understand and consent to the above</span>
      </label>
      {#if isWindows}
        <!-- No login service on Windows: the daemon starts with the app, and the
             app opening at sign-in is the next screen's choice. -->
        <button type="button" class="btn btn-primary" disabled={!understood || busy || lockedError} aria-describedby={visibleError ? 'service-consent-error' : undefined} on:click={() => runAction('run')}>
          {status === 'running' ? 'Starting…' : 'Start the daemon'}
        </button>
      {:else}
        <button type="button" class="btn btn-primary" disabled={!understood || busy || lockedError} aria-describedby={visibleError ? 'service-consent-error' : undefined} on:click={() => runAction('install')}>
          {status === 'installing' ? 'Installing…' : 'Install as login service'}
        </button>
        <button type="button" class="btn btn-ghost" disabled={!understood || busy || lockedError} aria-describedby={visibleError ? 'service-consent-error' : undefined} on:click={() => runAction('run')}>
          {status === 'running' ? 'Starting…' : 'Run this session only'}
        </button>
      {/if}
    </div>
  </svelte:fragment>
</WizardShell>

<style>
  .local-error { color: var(--down); font: 13px/18px var(--mono); overflow-wrap: anywhere; white-space: normal; margin: 0 0 8px; }
  .error-details { font: 12px/18px var(--mono); margin: 0 0 8px; }
  .error-details summary { cursor: pointer; }
  .error-details pre { max-height: 72px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  @media (max-height: 560px) {
    .consent-actions { max-height: calc(100vh - 250px); overflow-y: auto; overscroll-behavior: contain; }
  }
</style>
