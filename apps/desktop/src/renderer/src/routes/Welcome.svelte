<script lang="ts">
  import { currentStep, WizardStep } from '../stores/wizard.js'
  import WizardShell from '../lib/WizardShell.svelte'
  import Mark from '../lib/Mark.svelte'
  import { isWindows, thisMachine, ThisMachine, trayPlace } from '../lib/platform.js'

  function proceed(): void {
    currentStep.set(WizardStep.Migrate)
  }
</script>

<WizardShell step="welcome">
  <Mark />
  <h2 tabindex="-1">Let's connect {thisMachine}.</h2>
  <p class="p">
    Jerico runs one small daemon here. It starts the agent CLIs you already have
    installed — Claude Code, Codex, Qwen, a plain shell — and connects outward to your
    server. The only thing it listens on is a loopback port for the app on {thisMachine};
    nothing on your network can reach it.
  </p>
  <p class="p">
    {#if isWindows}
      Five steps: carry over an existing install, sign in, review what the daemon
      can do, choose whether Jerico opens at sign-in, and finish.
    {:else}
      Five steps: carry over an existing install, sign in, review what the daemon
      can do, choose two optional permissions, and finish.
    {/if}
  </p>
  <p class="meta">About two minutes</p>

  <svelte:fragment slot="actions">
    <button type="button" class="btn btn-primary" on:click={proceed}>Get started</button>
  </svelte:fragment>
</WizardShell>
