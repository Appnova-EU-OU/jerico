import fs from 'node:fs'
import path from 'node:path'

type OwnershipEnv = Record<string, string | undefined>

export function verifyOwnedRunnerHome(env: OwnershipEnv): string {
  const home = env['HOME']
  const root = env['JERICO_RUNNER_OWNED_ROOT']
  const markerPath = env['JERICO_RUNNER_HOME_MARKER']
  const nonce = env['JERICO_RUNNER_NONCE']
  const token = env['JERICO_RUNNER_HOME_TOKEN']
  if (!home || !root || !markerPath || !token || !nonce || !/^[a-f\d]{64}$/.test(nonce) || !path.isAbsolute(home) || !path.isAbsolute(root) || !path.isAbsolute(markerPath)) {
    throw new Error('runner fixture ownership proof missing or invalid')
  }

  try {
    const canonicalRoot = fs.realpathSync(root)
    const canonicalHome = fs.realpathSync(home)
    const canonicalMarker = fs.realpathSync(markerPath)
    const homeMatch = /^home-(\d+)$/.exec(path.basename(canonicalHome))
    const rootInfo = fs.statSync(canonicalRoot)
    const homeInfo = fs.statSync(canonicalHome)
    const markerInfo = fs.lstatSync(canonicalMarker)
    if (
      canonicalRoot !== root || canonicalHome !== home || canonicalMarker !== markerPath || path.dirname(canonicalHome) !== canonicalRoot ||
      path.dirname(canonicalMarker) !== canonicalRoot || !homeMatch || path.basename(canonicalMarker) !== `marker-${homeMatch[1]}` ||
      !rootInfo.isDirectory() || !homeInfo.isDirectory() || !markerInfo.isFile() ||
      (typeof process.getuid === 'function' && (rootInfo.uid !== process.getuid() || homeInfo.uid !== process.getuid() || markerInfo.uid !== process.getuid())) ||
      (rootInfo.mode & 0o777) !== 0o700 || (homeInfo.mode & 0o777) !== 0o700 || (markerInfo.mode & 0o777) !== 0o600
    ) throw new Error('identity mismatch')

    const proof = JSON.parse(fs.readFileSync(canonicalMarker, 'utf8')) as { home?: unknown; nonce?: unknown; token?: unknown }
    if (proof.home !== canonicalHome || proof.token !== token || proof.nonce !== nonce) throw new Error('marker mismatch')
    return canonicalHome
  } catch {
    throw new Error('runner fixture ownership proof missing or invalid')
  }
}

export function assertOwnedRunnerHome(): string {
  return verifyOwnedRunnerHome(process.env)
}

export function writeOwnedRunnerReceipt(receipt: {
  fixture: string
  completedTests: number
  deniedSubprocessProbes: number
  deniedNetworkProbes: number
  handlerSubprocessCalls: number
  handlerNetworkCalls: number
  // Inert, clearly labeled boundary events (for example in-memory keychain
  // callbacks). Reported separately; never counted as handler calls.
  inertBoundaryEvents?: number
  // Positive binding-probe events for the inert keychain (never runtime events).
  inertProbeEvents?: number
  configPaths: string[]
}): void {
  const home = assertOwnedRunnerHome()
  const root = process.env['JERICO_RUNNER_OWNED_ROOT']!
  const nonce = process.env['JERICO_RUNNER_NONCE']!
  const receiptPath = process.env['JERICO_RUNNER_RECEIPT']
  const index = /^home-(\d+)$/.exec(path.basename(home))?.[1]
  if (!receiptPath || !index || path.resolve(receiptPath) !== path.join(root, `receipt-${index}.json`) ||
    receipt.completedTests < 1 || receipt.deniedSubprocessProbes < 1 || receipt.deniedNetworkProbes < 1 ||
    receipt.handlerSubprocessCalls !== 0 || receipt.handlerNetworkCalls !== 0 ||
    receipt.configPaths.length === 0 ||
    receipt.configPaths.some((configPath) => path.relative(home, configPath).startsWith('..') || path.isAbsolute(path.relative(home, configPath)))) {
    throw new Error('runner child did not establish the required positive receipt evidence')
  }

  fs.writeFileSync(receiptPath, JSON.stringify({
    schema: 'jerico-runner-child-receipt-v1',
    nonce,
    home,
    fixture: receipt.fixture,
    childPid: process.pid,
    bunVersion: process.versions.bun,
    ...receipt,
  }), { flag: 'wx', mode: 0o600 })
}
