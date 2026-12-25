/** Test-only paths and actual runner Node; independent of the launch cwd. */
import { spawnSync } from 'node:child_process'
import { realpathSync,statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
export const repoRoot=realpathSync(fileURLToPath(new URL('../../../../../',import.meta.url)))
export const repoPath=(...parts:string[])=>path.join(repoRoot,...parts)
export function runnerNode(searchPath=process.env.PATH??''):string {
  if(!searchPath)throw Error('test_node_unavailable')
  const code="process.stdout.write(JSON.stringify({path:process.execPath,release:process.release.name,version:process.versions.node,bun:process.versions.bun??null}))"
  const run=(bin:string)=>spawnSync(bin,['-e',code],{encoding:'utf8',timeout:5000,env:{PATH:searchPath}})
  const first=run('node');let value:any
  try{if(first.status!==0||first.signal||first.error)throw Error();value=JSON.parse(first.stdout)}catch{throw Error('test_node_unavailable')}
  if(value.release!=='node'||value.bun!==null||typeof value.version!=='string'||!/^\d+\.\d+\.\d+$/.test(value.version)||typeof value.path!=='string'||!path.isAbsolute(value.path))throw Error('test_node_unavailable')
  let canonical:string;try{canonical=realpathSync(value.path);if(!statSync(canonical).isFile())throw Error()}catch{throw Error('test_node_unavailable')}
  const second=run(canonical);let check:any;try{if(second.status!==0||second.signal||second.error)throw Error();check=JSON.parse(second.stdout)}catch{throw Error('test_node_unavailable')}
  if(check.release!=='node'||check.bun!==null||check.version!==value.version||realpathSync(check.path)!==canonical)throw Error('test_node_unavailable')
  return canonical
}
