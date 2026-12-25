<#
  Stops the processes running from THIS install's bridge-agent.exe so NSIS can replace or remove it.
  Called by installer.nsh. Windows will not overwrite an executing image.

  Only a process whose image path equals -ExePath is ever acted on. A same-named daemon from another
  install is left alone. Every profile running from this exe is in the affected set, because replacing
  the binary cannot leave them running.

    1. Request nonce-bound supervisor stops. After 15 seconds, revalidate and terminate survivors.
    2. Ask each daemon to stop with its own CLI (`bridge-agent [--profile x] stop`).
    3. Wait and force-kill a survivor only after re-reading it: same image path AND same creation time
       as first seen. A PID alone proves nothing on Windows, where PIDs are reused quickly.
    4. Prove the image is free. A running image cannot be opened for writing, whoever runs it.

  Exit codes: 0 safe to continue; 2 ownership ambiguous; 3 processes would not exit; 4 no verdict,
  because this session is not in FullLanguage mode.
  On a 2 or 3 the last line of output is the reason NSIS shows the user. On a 4 NSIS runs its own lock
  probe instead.

  AppLocker and WDAC run a script they do not allow in ConstrainedLanguage rather than blocking it. No
  .NET method can run there, so this script cannot inspect or stop anything, and that says nothing
  about whether a daemon is running. So it exits before the first method call. Reading it as a refusal
  would make upgrade and uninstall impossible on such a machine.

  -FixtureFile replaces the system calls with a JSON script for tests, and then nothing is stopped.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [string]$FixtureFile = '',
  [int]$GraceSeconds = 30,
  [int]$ForceSeconds = 10,
  [int]$StopTimeoutSeconds = 30,
  [int]$LockSeconds = 5
)
$ErrorActionPreference = 'Stop'

if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 4 }

$fixture = $null
if ($FixtureFile) { $fixture = Get-Content -LiteralPath $FixtureFile -Raw | ConvertFrom-Json }

function Write-Action([string]$text) { if ($fixture) { Write-Output "ACTION $text" } }

function Exit-With([int]$code, [string]$reason) {
  Write-Output $reason
  exit $code
}

# Each phase re-reads the system. A fixture scripts what each phase sees.
function Get-Inventory([string]$phase) {
  if ($fixture) {
    if ($fixture.PSObject.Properties.Name -contains 'inventoryError') { throw $fixture.inventoryError }
    return @($fixture.$phase | Where-Object { $_ })
  }
  $name = [IO.Path]::GetFileName($ExePath).Replace("'", "''")
  return @(Get-CimInstance Win32_Process -Filter "Name='$name'" | ForEach-Object {
    [pscustomobject]@{
      pid         = [int]$_.ProcessId
      path        = $_.ExecutablePath
      commandLine = $_.CommandLine
      creation    = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }
    }
  })
}

function Test-ImageLocked {
  if ($fixture -and -not $fixture.realLock) { return [bool]$fixture.imageLocked }
  if (-not (Test-Path -LiteralPath $ExePath)) { return $false }
  $deadline = (Get-Date).AddSeconds($LockSeconds)
  while ($true) {
    try {
      # Sharing everything: a scanner reading the file does not read as a holder. An executing image still refuses.
      $stream = [IO.File]::Open($ExePath, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]'ReadWrite, Delete')
      $stream.Dispose()
      return $false
    } catch {
      if ((Get-Date) -ge $deadline) { return $true }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Invoke-GracefulStop([string]$profileName) {
  $arguments = @()
  if ($profileName) { $arguments = @('--profile', $profileName) }
  $arguments += 'stop'
  Write-Action ("stop profile=" + $(if ($profileName) { $profileName } else { 'default' }))
  if ($fixture) { return }
  # The profile comes from the daemon's own command line, not from this environment.
  $env:BRIDGE_PROFILE = $null
  try {
    $cli = Start-Process -FilePath $ExePath -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if (-not $cli.WaitForExit($StopTimeoutSeconds * 1000)) { $cli.Kill() }
  } catch {
    # Step 3 and the final proof decide; a CLI that failed to run has not changed anything.
  }
}

function Invoke-ForceKill([int]$processId, [switch]$Supervisor) {
  Write-Action "kill pid=$processId"
  if ($fixture) { return }
  # Stop the supervisor alone. The next phase handles the daemon and its agent tree.
  $arguments = @('/PID', [string]$processId, '/F')
  if (-not $Supervisor) { $arguments += '/T' }
  & "$env:SystemRoot\System32\taskkill.exe" @arguments 2>&1 | Out-Null
}

function Select-Owned($inventory) {
  $target = [IO.Path]::GetFullPath($ExePath)
  return @($inventory | Where-Object {
    $_.path -and [string]::Equals([IO.Path]::GetFullPath([string]$_.path), $target, [StringComparison]::OrdinalIgnoreCase)
  })
}

function Select-Supervisors($inventory) {
  return @($inventory | Where-Object { $_.commandLine -match '(^|\s)"?__supervise"?(\s|$)' })
}

function Get-JericoProfile([string]$commandLine) {
  if ($commandLine -match '--profile(?:\s+|=)"?([A-Za-z0-9-]+)"?') { return $Matches[1] }
  return ''
}

function Get-ProcessHome($seen) {
  try {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($seen.pid)"
    $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
    $profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($owner.Sid)"
    $profileDir = (Get-ItemProperty -LiteralPath $profileKey -Name ProfileImagePath).ProfileImagePath
    if ($profileDir) { return [Environment]::ExpandEnvironmentVariables($profileDir) }
  } catch {
    # If the profile cannot be located, the verified image fallback handles it.
  }
}

function Request-SupervisorStop($seen) {
  $profileName = Get-JericoProfile $seen.commandLine
  Write-Action "supervisor-stop pid=$($seen.pid)"
  if ($fixture -or -not $seen.creation) { return }
  $homes = @($env:HOME, $env:USERPROFILE, (Get-ProcessHome $seen)) | Where-Object { $_ } | Select-Object -Unique
  foreach ($homeDir in $homes) {
    $stateDir = Join-Path $homeDir '.jerico'
    if ($profileName) { $stateDir = Join-Path (Join-Path $stateDir 'profiles') $profileName }
    try {
      $state = Get-Content -LiteralPath (Join-Path $stateDir 'supervisor.json') -Raw | ConvertFrom-Json
      $creationMs = [DateTimeOffset]::Parse($seen.creation).ToUnixTimeMilliseconds()
      if ($state.pid -ne $seen.pid -or $state.startedAt -ne $creationMs -or
          $state.nonce -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') { continue }
      $stop = Join-Path $stateDir 'supervisor.stop'
      # Preserve any purge option supplied by a concurrent CLI stop.
      if ((Test-Path -LiteralPath $stop) -and (Get-Content -LiteralPath $stop -TotalCount 1) -ceq $state.nonce) { return }
      [IO.File]::WriteAllText($stop, [string]$state.nonce)
      return
    } catch {
      # Unreadable, stale, or inaccessible state: wait, then revalidate the image.
    }
  }
}

function Invoke-RevalidatedKills($seenProcesses, [string]$phase, [switch]$Supervisor) {
  $current = @(Select-Owned (Get-Inventory $phase))
  foreach ($seen in $seenProcesses) {
    $now = @($current | Where-Object { $_.pid -eq $seen.pid })[0]
    if ($now -and $seen.creation -and $now.creation -eq $seen.creation) {
      Invoke-ForceKill $seen.pid -Supervisor:$Supervisor
    }
  }
}

# Pauses only between real polls. A fixture has one reading per phase, so it never waits.
function Wait-OwnedGone([string]$phase, [int]$seconds, [switch]$SupervisorsOnly) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ($true) {
    $owned = @(Select-Owned (Get-Inventory $phase))
    if ($SupervisorsOnly) { $owned = @(Select-Supervisors $owned) }
    if ($owned.Count -eq 0 -or $fixture -or (Get-Date) -ge $deadline) { return $owned }
    Start-Sleep -Milliseconds 500
  }
}

try {
  $owned = @(Select-Owned (Get-Inventory 'initial'))

  $supervisors = @(Select-Supervisors $owned)
  if ($supervisors.Count -gt 0) {
    foreach ($seen in $supervisors) { Request-SupervisorStop $seen }
    $remaining = @(Wait-OwnedGone 'afterSupervisorStop' 15 -SupervisorsOnly)
    if ($remaining.Count -gt 0) {
      Invoke-RevalidatedKills $supervisors 'verifySupervisors' -Supervisor
      $remaining = @(Wait-OwnedGone 'afterSupervisorKill' $ForceSeconds -SupervisorsOnly)
    }
    if ($remaining.Count -gt 0) { Exit-With 3 'Jerico supervisors from this install would not exit. Close them and try again.' }

    # A supervisor may have replaced its child just before acknowledging stop.
    $owned = @(Select-Owned (Get-Inventory 'beforeDaemonStop'))
    if (@(Select-Supervisors $owned).Count -gt 0) { Exit-With 3 'A Jerico supervisor started during shutdown. Close Jerico and try again.' }
  }

  if ($owned.Count -gt 0) {
    $daemons = @($owned | Where-Object { $_.commandLine -match '(^|\s)start(\s|$)' -and $_.commandLine -notmatch '(^|\s)codegraph(\s|$)' })
    $profiles = @($daemons | ForEach-Object { Get-JericoProfile $_.commandLine } | Select-Object -Unique)
    foreach ($profileName in $profiles) { Invoke-GracefulStop $profileName }

    $remaining = @(Wait-OwnedGone 'afterStop' $GraceSeconds)
    if ($remaining.Count -gt 0) {
      Invoke-RevalidatedKills $owned 'verify'
      $remaining = @(Wait-OwnedGone 'afterKill' $ForceSeconds)
    }
    if ($remaining.Count -gt 0) {
      $pids = ($remaining | ForEach-Object { $_.pid }) -join ', '
      Exit-With 3 "Jerico processes from this install would not exit (PID $pids). Close them and try again."
    }
  }

  if (Test-ImageLocked) {
    Exit-With 2 "bridge-agent.exe is in use by a process Jerico cannot identify. Close it and try again."
  }
  exit 0
} catch {
  Exit-With 2 "Could not determine which processes belong to this install: $($_.Exception.Message)"
}
