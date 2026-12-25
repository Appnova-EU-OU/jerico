import { connect, type Socket } from 'node:net'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createDutyChannelServer } from './duty-channel-server.js'
import { createPrivatePublicationObserver } from './duty-channel-observation.js'
import type { NativeBinding, NativeEvent, NativeOffer } from './duty-channel-core.js'

const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys.sort().join(',')
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const validBinding = (v: unknown): v is NativeBinding => exact(v, ['ownerId','workspaceId','projectId','agentId','panelInstanceId','spawnAttemptId','sessionId','adapterGeneration']) && [v.ownerId,v.workspaceId,v.projectId,v.agentId,v.spawnAttemptId,v.sessionId,v.adapterGeneration].every(id) && Number.isSafeInteger(v.panelInstanceId) && (v.panelInstanceId as number) >= 0
const validOffer = (v: unknown): v is NativeOffer => exact(v, ['consumerEpoch','fingerprint','offerId','unreadCount']) && id(v.consumerEpoch) && id(v.offerId) && typeof v.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(v.fingerprint) && Number.isSafeInteger(v.unreadCount) && (v.unreadCount as number) > 0
const env = process.env
const socketPath = env['JERICO_DUTY_SOCKET']; const credential = env['JERICO_DUTY_CREDENTIAL']; const agentId = env['JERICO_DUTY_AGENT_ID']; const spawnAttemptId = env['JERICO_DUTY_SPAWN_ATTEMPT_ID']; const instanceText = env['JERICO_DUTY_INSTANCE_ID']
const panelInstanceId = Number(instanceText)
if (!socketPath || Buffer.byteLength(socketPath) > 100 || !socketPath.startsWith('/tmp/jd-') || !credential || !/^[a-f0-9]{64}$/.test(credential) || !id(agentId) || !id(spawnAttemptId) || !instanceText || !/^(0|[1-9][0-9]*)$/.test(instanceText) || !Number.isSafeInteger(panelInstanceId)) process.exit(1)
delete env['JERICO_DUTY_CREDENTIAL']
let socket: Socket | undefined
let adapter: ReturnType<typeof createDutyChannelServer> | undefined
let exiting = false
const parent = process.ppid
const shutdown = () => { if (exiting) return; exiting = true; clearInterval(parentWatch); socket?.destroy(); void adapter?.server.close(); process.exitCode = 0; process.stdin.pause() }
const parentWatch = setInterval(() => { if (process.ppid !== parent || parent <= 1) shutdown(); else { try { process.kill(parent, 0) } catch { shutdown() } } }, 1000); parentWatch.unref()
process.stdin.on('end', shutdown); process.stdin.on('close', shutdown)
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
socket = connect(socketPath)
let buffer = Buffer.alloc(0); let attached = false
const authTimer = setTimeout(shutdown, 5000); authTimer.unref()
const write = (frame: unknown) => {
  const data = JSON.stringify(frame) + '\n'
  if (!socket || socket.destroyed || Buffer.byteLength(data) > 4096 || socket.writableLength + Buffer.byteLength(data) > 8192) { shutdown(); return }
  socket.write(data)
}
socket.on('error', shutdown); socket.on('close', shutdown)
socket.on('connect', () => write({ v: 1, type: 'attach', credential, agentId, panelInstanceId, spawnAttemptId }))
socket.on('data', chunk => {
  if (buffer.length + chunk.length > 4096) { shutdown(); return }; buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const end = buffer.indexOf(10); if (end < 0) break
    let frame: unknown; try { frame = JSON.parse(buffer.subarray(0, end).toString('utf8')) } catch { shutdown(); return }; buffer = buffer.subarray(end + 1)
    if (!attached) {
      if (!exact(frame, ['v','type','binding']) || frame.v !== 1 || frame.type !== 'attached' || !validBinding(frame.binding) || frame.binding.agentId !== agentId || frame.binding.panelInstanceId !== panelInstanceId || frame.binding.spawnAttemptId !== spawnAttemptId) { shutdown(); return }
      attached = true; clearTimeout(authTimer)
      const emit = (event: NativeEvent) => {
        if (event.type === 'qualified') write({ v: 1, type: 'qualified', startupCooldownMs: event.startupCooldownMs })
        else if (event.type === 'result') write({ v: 1, type: 'result', offer: event.offer, status: event.status })
        else write({ v: 1, type: 'state_confirmed', offer: event.offer, status: 'confirmed' })
      }
      const observer = createPrivatePublicationObserver(frame.binding)
      adapter = createDutyChannelServer(frame.binding, emit, { observer })
      void adapter.server.connect(new StdioServerTransport()).catch(shutdown)
    } else {
      if (!exact(frame, ['v','type','offer']) || frame.v !== 1 || frame.type !== 'offer' || !validOffer(frame.offer) || !adapter) { shutdown(); return }
      try { adapter.offer(frame.offer) } catch { shutdown(); return }
    }
  }
})
