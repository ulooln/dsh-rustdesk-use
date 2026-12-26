import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { availableUpdate, newerHelper } from '../desktop-helper.mjs'
import { sha256 } from '../wire.mjs'
import { copyFile, mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import * as deploy from '../deploy.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
const home = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'lab-setup-'))
const profile = { name:'lab', port:22011, user:'tester', rustdeskId:'123456789',
  identityFile:resolve('key'),exchangeDir:resolve('.') }
const machine = {integrity:'medium',elevated:false,sessionId:0,state:'ready',os:'Windows',hostname:'WIN',arch:'x64',root:'C:\\Users\\tester\\DshVM\\work\\demo'}
const runner = {path:'%USERPROFILE%\\DshVM\\runtime'}

test('manual helper kit includes its dependencies, with no cross-account staging entry',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
  assert.equal(manifest.files.includes('desktop-stage.ps1'),false)
  assert.equal('prepareDesktop' in deploy,false)
  const installer=await readFile(new URL('../desktop-setup.ps1',import.meta.url),'utf8')
  for (const file of ['sandbox.mjs','desktop-helper.mjs','desktop-channel.mjs','runner.mjs','wire.mjs']) {
    assert.ok(manifest.files.includes(file))
    assert.ok(installer.includes("'"+file+"'"))
  }
})

test('old sidebar requests cannot start a legacy installation',async t=>{
  const sessions=new Map([['a',{id:'a',header:{}}]])
  const calls=[]
  const vm=createWorkspace(await home(),{sessions,workspaceRegistry:registry(['a']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    async send(t,meta) {
      calls.push(meta.op)
      return {meta:machine,runner}
    },
    async prepareDesktop() { calls.push('staging') }
  })
  t.after(()=>vm.dispose())
  const ui=(action,args={})=>vm.ui({sessionId:'a',action,expectedWorkspaceId:'workspace-0',...args},signal)
  for (const desktopSetup of [undefined,true,false]) {
    await ui('save',{host:{...profile,desktopSetup}})
    const {active}=await ui('connect',{name:'lab',project:'demo'})
    assert.equal(active.mode,'lite')
    assert.equal(active.helperSetup,undefined)
    assert.equal(active.access.granted,false)
    await assert.rejects(ui('prepareDesktop',{revision:active.access.revision}),/未知操作/)
    await ui('disconnect')
  }
  assert.deepEqual(calls,['open','open','open'])
})

test('Windows prepares a verified installer alongside the runner without running it, reuses it and preserves conflicts',
  {skip:process.platform!=='win32',timeout:65000},async()=>{
    const dir=await home()
    const path=join(dir,'测试 runner')
    await mkdir(path)
    const host={...profile,runnerDir:path}
    const env={...process.env,USERPROFILE:dir,HOME:dir}
    // Use Windows PowerShell's own modules even when Node was launched by pwsh 7.
    for(const key of Object.keys(env)) if(key.toLowerCase()==='psmodulepath') delete env[key]
    let uploads=0
    const run=async(t,cmd,input,signal)=>new Promise((resolve,reject)=>{
      if (Buffer.isBuffer(input)) uploads++
      const child=execFile(process.env.ComSpec,['/d','/c',cmd],{cwd:dir,
        env,encoding:'buffer',windowsHide:true,timeout:15000,signal},
        (err,stdout,stderr)=>err?reject(new Error(stderr.toString()+' '+stdout.toString())):resolve({stdout,stderr}))
      child.stdin.on('error',()=>{})
      child.stdin.end(input)
    })
    const phases=[]
    const prepare=()=>deploy.prepareDesktopKit(host,{path},signal,s=>phases.push(s),run)
    const first=await prepare()
    assert.equal(first.reused,false)
    assert.equal(first.state,'ready')
    assert.equal(dirname(dirname(first.path)),path)
    assert.equal(basename(first.path),'Install-Desktop.cmd')
    assert.deepEqual(phases,['helperProbe','helperTransfer','helperVerify'])
    assert.equal((await prepare()).reused,true)
    assert.equal(uploads,1)
    const folder=dirname(first.path)
    const embedded=await readFile(join(folder,'desktop-helper.mjs'),'utf8')
    const source=await readFile(new URL('../desktop-window.cs',import.meta.url),'utf8')
    assert.ok(embedded.includes(JSON.stringify(source)))
    assert.match(embedded,/prepareDesktopSandbox\(helperDir/)
    assert.doesNotMatch(embedded,/new WindowsPrincipal\(owner\)\.IsInRole/)
    assert.equal((await availableUpdate(path,'0.0.1')).folder,folder)
    assert.equal(await availableUpdate(path,first.version),undefined)
    const local=join(dir,'installed')
    await mkdir(local)
    const installer=join(local,'desktop-setup.ps1')
    await copyFile(join(folder,'desktop-setup.ps1'),installer)
    const verify=(file,...args)=>promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-File',file,'-VerifyOnly',...args],{env,windowsHide:true,timeout:12000})
    await verify(join(folder,'desktop-setup.ps1'))
    const checkUpdate=()=>verify(installer,'-PackageDirectory',folder)
    const record=join(local,'update-source.txt')
    await writeFile(record,dir)
    await assert.rejects(checkUpdate(),{code:1})
    await writeFile(record,path)
    await checkUpdate()
    const script=join(folder,'wire.mjs')
    await writeFile(script,'local change')
    await assert.rejects(checkUpdate(),{code:1})
    await assert.rejects(prepare(),/KIT_CONFLICT/)
    assert.equal(await readFile(script,'utf8'),'local change')
    assert.equal(uploads,1)
  })

test('desktop updates order prereleases numerically and ignore equal, older and invalid versions',()=>{
  assert.ok(newerHelper('0.2.1-beta.10','0.2.1-beta.9'))
  assert.ok(newerHelper('0.2.1','0.2.1-beta.10'))
  assert.ok(newerHelper('0.3.0-beta.1','0.2.1'))
  for(const candidate of ['0.2.1','0.2.1-beta.11','0.2.0','invalid','0.2.2-beta.1-extra']) {
    assert.equal(newerHelper(candidate,'0.2.1'),false)
  }
})

test('only matching manifests in managed folders are offered, newest first',async()=>{
  const dir=await home()
  for(const version of ['0.2.1-beta.10','0.2.1-beta.5','0.2.1-beta.11']) {
    const data=Buffer.from(JSON.stringify({version}))
    const folder=join(dir,'desktop-'+sha256(data).slice(0,24))
    await mkdir(folder)
    await writeFile(join(folder,'desktop-manifest.json'),version.endsWith('.11')?'{"version":"9.9.9"}':data)
  }
  assert.equal((await availableUpdate(dir,'0.2.1-beta.2')).version,'0.2.1-beta.10')
  assert.equal(await availableUpdate(dir,'0.2.1'),undefined)
})

test('connection publishes installer status to the panel, respects opt-out and isolates setup failures',async t=>{
  const sessions=new Map([['a',{id:'a',header:{}}]])
  let attempts=0
  const vm=createWorkspace(await home(),{sessions,workspaceRegistry:registry(['a']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    async send(t,meta) {assert.equal(meta.op,'open');return {meta:machine,runner}},
    async pair() {
      const stop=new AbortController()
      return {machine:{...machine,user:'desktop',root:'B-root',helperVersion:'0.2.1-beta.2'},
        close:()=>stop.abort(),signal:stop.signal}
    },
    async prepareKit(t,r,sig) {
      attempts++
      assert.equal(r,runner)
      sig.throwIfAborted()
      if(attempts===1)throw new Error('private debug data')
      return {state:'ready',path:'test/Install-Desktop.cmd',version:'test'}
    }
  })
  t.after(()=>vm.dispose())
  const ui=(action,args={})=>vm.ui({sessionId:'a',action,expectedWorkspaceId:'workspace-0',...args},signal)
  await ui('save',{host:profile})
  const {active}=await ui('connect',{name:'lab',project:'demo'})
  assert.equal(active.helperSetup.state,'error')
  assert.equal(active.mode,'lite')
  assert.ok(!active.helperSetup.message.includes('private debug data'))
  await assert.rejects(ui('checkKit',{scope:'workspace',revision:'stale'}),/刷新/)
  const status=await ui('checkKit',{scope:'workspace',revision:active.access.revision})
  assert.equal(status.active.helperSetup.state,'ready')
  assert.equal(status.active.access.granted,false)
  assert.equal((await vm.tool('status',{},{agent:{session:sessions.get('a')},signal},{})).helperSetup,undefined)
  const paired=await ui('execution',{scope:'workspace',revision:status.active.access.revision,
    mode:'full',code:'a'.repeat(32)})
  assert.equal(paired.active.desktop.helperVersion,'0.2.1-beta.2')
  await ui('disconnect')
  const next=await ui('connect',{name:'lab',project:'demo'})
  assert.equal(next.active.helperSetup.lastPaired,'0.2.1-beta.2')
  assert.equal(next.active.desktop,undefined)
  assert.equal(next.active.access.granted,false)
  await ui('disconnect')
  await ui('save',{host:{...profile,desktopSetup:false}})
  assert.equal((await ui('connect',{name:'lab',project:'demo'})).active.helperSetup,undefined)
  assert.equal(attempts,3)
})
