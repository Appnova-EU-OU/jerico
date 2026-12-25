import { expect,test } from 'bun:test'
import { mkdtempSync,rmSync,symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { repoPath,repoRoot,runnerNode } from './helpers/duty-rewake-test-runtime.js'
test('runner paths are independent of cwd and missing or non-Node runtimes fail closed',()=>{const before=process.cwd(),dir=mkdtempSync(path.join(tmpdir(),'hook-runtime-check-'));try{const node=runnerNode(),source=repoPath('packages/daemon/src/hooks/duty-rewake-launch.ts');process.chdir(dir);expect(repoRoot).toBe(path.resolve(import.meta.dir,'../../../..'));expect(repoPath('packages/daemon/src/hooks/duty-rewake-launch.ts')).toBe(source);expect(runnerNode()).toBe(node);expect(()=>runnerNode(path.join(dir,'missing'))).toThrow('test_node_unavailable');symlinkSync('/bin/echo',path.join(dir,'node'));expect(()=>runnerNode(dir)).toThrow('test_node_unavailable')}finally{process.chdir(before);rmSync(dir,{recursive:true,force:true})}})
