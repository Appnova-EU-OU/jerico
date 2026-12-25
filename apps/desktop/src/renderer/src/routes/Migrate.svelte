<script lang="ts">
  import { onMount } from 'svelte'
  import { currentStep, WizardStep } from '../stores/wizard.js'
  import WizardShell from '../lib/WizardShell.svelte'
  import { isWindows, thisMachine } from '../lib/platform.js'

  let status: 'checking' | 'found' | 'migrating' | 'done' = 'checking'
  let configPath = ''
  let server = ''
  let error = ''
  let approvalId = ''
  let authServerUrl = ''
  let warning = ''

  function present(result: Awaited<ReturnType<typeof window.bridge.detectLegacyConfig>>): boolean {
    configPath = result.found ? result.configPath ?? '' : ''
    server = result.found ? result.server ?? '' : ''
    approvalId = result.found ? result.approvalId ?? '' : ''
    authServerUrl = result.found ? result.authServerUrl ?? '' : ''
    warning = result.found ? result.warning ?? '' : ''
    status = 'found'
    if (!result.found) {
      error = ''
      currentStep.set(WizardStep.Auth)
      return false
    }
    return true
  }

  onMount(async () => {
    try {
      present(await window.bridge.detectLegacyConfig())
    } catch {
      present({ found: false })
    }
  })

  async function refreshPresentation(message: string): Promise<void> {
    try {
      if (present(await window.bridge.detectLegacyConfig())) error = message
    } catch {
      present({ found: false })
    }
  }

  async function confirmMigration(): Promise<void> {
    status = 'migrating'
    error = ''
    // The click is the credential boundary; detection only shows the source.
    let migrated: { ok: boolean; error?: string }
    try {
      migrated = await window.bridge.migrateLegacyConfig(approvalId)
    } catch {
      await refreshPresentation('Could not carry the token over. Retry or sign in with a new token.')
      return
    }
    if (!migrated.ok) {
      await refreshPresentation(migrated.error ?? 'Could not carry the token over.')
      return
    }
    status = 'done'
    await new Promise<void>((r) => setTimeout(r, 800))
    currentStep.set(WizardStep.ServiceConsent)
  }

  function useNewToken(): void {
    currentStep.set(WizardStep.Auth)
  }
</script>

<WizardShell step="migrate">
  <h2 tabindex="-1">Carrying over your command-line setup.</h2>
  <p class="p">
    You already ran <code>bridge-agent</code> from a terminal on {thisMachine}. If that
    token still works, {thisMachine} keeps it and you can skip signing in again.
  </p>

  {#if warning}<p class="err" role="alert">{warning}</p>{/if}
  {#if authServerUrl}<p class="p">Your token will be sent to <b>{authServerUrl}</b>.</p>{/if}
  {#if status !== 'checking'}
    <div class="out">
      {#if configPath}
        <span class="l"><span class="k">found</span><span class="v">{configPath}</span></span>
      {/if}
      {#if server}
        <span class="l"><span class="k">server</span><span class="v">{server}</span></span>
      {/if}
      {#if status === 'done'}
        <span class="l ok"><span class="k">token</span><span class="v">{isWindows ? 'valid — carried over' : 'valid — carried into your Keychain'}</span></span>
      {:else if error}
        <span class="l bad"><span class="k">token</span><span class="v">{error}</span></span>
      {/if}
    </div>
  {/if}

  {#if status === 'checking' || status === 'migrating' || status === 'done'}
    <div class="scan" aria-hidden="true"></div>
  {/if}
  <p class="meta" role="status" aria-live="polite">
    {#if error}{error}{:else if status === 'done'}Continuing to permissions…{:else if status === 'migrating'}Validating and securing the token…{:else if status === 'found'}Confirm the server above before the token leaves {thisMachine}.{:else}Checking your existing setup…{/if}
  </p>

  <svelte:fragment slot="actions">
    {#if status === 'found'}
      <button type="button" class="btn btn-ghost" on:click={useNewToken}>
        Sign in with a new token
      </button>
      <button type="button" class="btn btn-primary" on:click={confirmMigration} disabled={!approvalId || !authServerUrl}>
        Send token to {authServerUrl}
      </button>
    {/if}
  </svelte:fragment>
</WizardShell>
