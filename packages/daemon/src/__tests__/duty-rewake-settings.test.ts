import { repoPath,runnerNode } from './helpers/duty-rewake-test-runtime.js'
import { afterEach,expect,test } from 'bun:test'
import { chmodSync,closeSync,constants,mkdirSync,mkdtempSync,openSync,realpathSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { execFileSync,spawnSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { safeDutyHookEnvironment } from '../hooks/duty-rewake-env.js'
import { safeDutyHookSettings } from '../hooks/duty-rewake-launch.js'
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const unsafe=['BASH_ENV','ENV','SHELLOPTS','BASHOPTS','PS4','BASH_XTRACEFD','BASH_FUNC_example%%','ZDOTDIR','DYLD_INSERT_LIBRARIES','LD_PRELOAD','LD_LIBRARY_PATH','NODE_OPTIONS','NODE_DEBUG','OTEL_EXPORTER_OTLP_ENDPOINT','CLAUDE_CODE_SHELL','CLAUDE_CODE_SHELL_PREFIX']
function fixture(){const root=realpathSync(mkdtempSync(path.join(tmpdir(),'duty-settings-')));roots.push(root);const home=path.join(root,'home'),cwd=path.join(root,'project'),managed=path.join(root,'managed'),custom=path.join(root,'custom');for(const dir of [home,cwd,managed,custom,path.join(home,'.claude'),path.join(cwd,'.claude')])mkdirSync(dir,{recursive:true,mode:0o700});return {root,home,cwd,managed,custom}}
test('all bounded shell, loader and runtime contamination keys are refused without values',()=>{for(const key of unsafe){expect(safeDutyHookEnvironment({[key]:'FAKEKEY_SECRET'})).toBe(false);expect(safeDutyHookEnvironment({[key]:''})).toBe(true)}expect(safeDutyHookEnvironment({HOME:'/private',USER:'user'})).toBe(true)})
test('inspects exact user, custom, project and managed env with bounded failure',()=>{
 const f=fixture(),env={HOME:f.home};expect(safeDutyHookSettings(env,f.cwd,f.managed)).toBe(true)
 const files=[path.join(f.home,'.claude','settings.json'),path.join(f.cwd,'.claude','settings.json'),path.join(f.cwd,'.claude','settings.local.json'),path.join(f.managed,'managed-settings.json')]
 for(const file of files){for(const key of ['BASH_ENV','SHELLOPTS','NODE_OPTIONS','CLAUDE_CODE_SHELL','CLAUDE_CODE_SHELL_PREFIX']){writeFileSync(file,JSON.stringify({env:{[key]:'FAKEKEY_SECRET'}}));expect(safeDutyHookSettings(env,f.cwd,f.managed)).toBe(false)}writeFileSync(file,JSON.stringify({env:{SAFE:'value'}}));expect(safeDutyHookSettings(env,f.cwd,f.managed)).toBe(true);rmSync(file)}
 const customFile=path.join(f.custom,'settings.json');writeFileSync(customFile,JSON.stringify({env:{BASH_ENV:'FAKEKEY_SECRET'}}));expect(safeDutyHookSettings({...env,CLAUDE_CONFIG_DIR:f.custom},f.cwd,f.managed)).toBe(false);expect(safeDutyHookSettings(env,f.cwd,f.managed)).toBe(true)
 writeFileSync(customFile,JSON.stringify({env:{BASH_ENV:''}}));expect(safeDutyHookSettings({...env,CLAUDE_CONFIG_DIR:f.custom},f.cwd,f.managed)).toBe(false)
 for(const body of ['{',JSON.stringify({env:[]}),JSON.stringify({env:{SAFE:4}}),' '.repeat(65537)]){writeFileSync(customFile,body);expect(safeDutyHookSettings({...env,CLAUDE_CONFIG_DIR:f.custom},f.cwd,f.managed)).toBe(false)}
 writeFileSync(customFile,'{}');chmodSync(customFile,0);expect(safeDutyHookSettings({...env,CLAUDE_CONFIG_DIR:f.custom},f.cwd,f.managed)).toBe(false);chmodSync(customFile,0o600);rmSync(customFile);symlinkSync(path.join(f.home,'.claude','missing'),customFile);expect(safeDutyHookSettings({...env,CLAUDE_CONFIG_DIR:f.custom},f.cwd,f.managed)).toBe(false)
 mkdirSync(path.join(f.managed,'managed-settings.d'));expect(safeDutyHookSettings(env,f.cwd,f.managed)).toBe(false)
})
test('runner Node scanner refuses a FIFO without waiting for a writer',()=>{
 const f=fixture(),entry=path.join(f.root,'scanner.ts'),script=path.join(f.root,'scanner.cjs'),file=path.join(f.home,'.claude','settings.json')
 writeFileSync(entry,`import {safeDutyHookSettings} from ${JSON.stringify(repoPath('packages/daemon/src/hooks/duty-rewake-launch.ts'))};process.stdout.write(String(safeDutyHookSettings({HOME:process.argv[2]},process.argv[3],process.argv[4])))`)
 buildSync({entryPoints:[entry],bundle:true,platform:'node',format:'cjs',target:'node20',outfile:script})
 const scan=()=>spawnSync(runnerNode(),[script,f.home,f.cwd,f.managed],{encoding:'utf8',timeout:1500,killSignal:'SIGKILL',env:{PATH:'/usr/bin:/bin'}})
 const check=(expected:string)=>{const result=scan();if((result.error as NodeJS.ErrnoException|undefined)?.code==='ETIMEDOUT'){expect(result.signal).toBe('SIGKILL');expect(()=>process.kill(result.pid,0)).toThrow()}expect(result.error).toBeUndefined();expect(result.status).toBe(0);expect(result.signal).toBeNull();expect(result.stdout).toBe(expected);expect(result.stderr).toBe('')}
 check('true');writeFileSync(file,'{}');check('true');rmSync(file);execFileSync('/usr/bin/mkfifo',[file]);check('false')
 const writer=openSync(file,constants.O_RDWR|constants.O_NONBLOCK);try{check('false')}finally{closeSync(writer)}
},10000)
