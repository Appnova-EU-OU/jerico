import { expect, test } from 'bun:test'
import { bindSmokeCommand, parseSmokeCommand, parseSmokeFailure, scrubSmokeDiagnostic, smokeDigest, type SmokeExecutionBinding } from '../duty-smoke-protocol.js'
const binding: SmokeExecutionBinding = { userId:'user', daemonId:'daemon', workspaceId:'workspace', projectId:'project', scheduleId:'schedule', runId:'run', operationId:'operation', authorWorkId:'author', verifierAgentId:'verifier', verifierSpawnAttemptId:'spawn', verifierWorkId:'work', verifierSeat:'seat', verifierSeatId:'seat-id', candidateRevision:1, policyGeneration:1, policyDigest:'a'.repeat(64), baseSha:'b'.repeat(40), headSha:'c'.repeat(40), treeSha:'d'.repeat(40), diffDigest:'e'.repeat(64), recipeDigest:'f'.repeat(64), stageDigest:'1'.repeat(64), runnerDigest:'2'.repeat(64) }
test('closed smoke command binds every identity and rejects extra panel-controlled fields', () => {
  const command = bindSmokeCommand({ type:'duty_smoke_command', version:1, requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', action:'start', executionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', binding, bindingDigest:smokeDigest(binding), registeredProjectPath:'/tmp/project', slotKey:'slot', payloadDigest:'' })
  expect(parseSmokeCommand(command)).toEqual(command)
  expect(parseSmokeCommand({ ...command, binding: { ...binding, headSha: '3'.repeat(40) } })).toBeNull()
  expect(parseSmokeCommand({ ...command, manifest: {} })).toBeNull()
  expect(parseSmokeCommand({ ...command, registeredProjectPath: 'relative' })).toBeNull()
})

test('diagnostics have a closed bounded schema and scrub host paths, controls and credentials',()=>{
 const failure={version:1,trust:'untrusted_daemon_diagnostic',phase:'live/check',step:'api',exitCode:1,timedOut:false,excerpt:'assertion failed'}
 expect(parseSmokeFailure(failure)).toEqual(failure)
 for(const bad of [{...failure,outcome:'succeeded'},{...failure,trust:'trusted'},{...failure,phase:'/tmp/private'}, {...failure,excerpt:'x'.repeat(2049)},{...failure,exitCode:1.5}])expect(parseSmokeFailure(bad)).toBeNull()
 const text=scrubSmokeDiagnostic('Error /Users/me/secret \u001b[31m token=abc password=def Bearer ghijk postgres://user:pw@localhost/db '+ 'é'.repeat(3000))
 for(const secret of ['/Users/me','abc','def','ghijk','user:pw','\u001b'])expect(text).not.toContain(secret)
 expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048)
})
