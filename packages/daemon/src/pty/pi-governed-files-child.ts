// Entry of the file child. The supervisor starts it with read permission on the
// working directory only. Frames arrive on stdin and leave on stdout.
import { PiControlDecoder, PiControlEncoder } from '@jerico/shared'
import { runFileRequest, type PiFileScope } from './pi-governed-files.js'

function main(): void {
  const permission = (process as { permission?: { has(scope: string, reference?: string): boolean } }).permission
  if (!permission || permission.has('child') || permission.has('fs.write')
    || Object.keys(process.env).some(key => key.startsWith('BRIDGE_') || key.startsWith('JERICO_PI_CONTROL') || key.startsWith('JERICO_PI_SESSION'))) {
    throw new Error('pi_file_isolation_required')
  }
  const scope = JSON.parse(process.env.JERICO_PI_FILES ?? '') as PiFileScope
  const decoder = new PiControlDecoder('supervisorToFileChild')
  const encoder = new PiControlEncoder('fileChildToSupervisor')
  process.stdin.on('data', (chunk: Buffer) => {
    const { frames, error } = decoder.push(chunk)
    for (const frame of frames) {
      void runFileRequest(scope, frame).then(result => { process.stdout.write(encoder.encode(result)) })
    }
    if (error) process.exit(1)
  })
  process.stdin.once('end', () => process.exit(0))
  process.stdout.once('error', () => process.exit(1))
}

try { main() } catch { process.exit(1) }
