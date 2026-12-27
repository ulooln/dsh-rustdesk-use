import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { availableUpdate, newerHelper, updateChecks } from '../desktop-helper.mjs'
import { desktopKit } from '../desktop-kit.mjs'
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
    const localApp=join(dir,'AppData','Local')
    const app=join(localApp,'DshDesktop')
    await mkdir(app,{recursive:true})
    await writeFile(join(app,'package.json'),JSON.stringify({name:'dsh-rustdesk-use',version:'0.2.2-beta.1'}))
    await writeFile(join(app,'desktop-helper.mjs'),'// installed')
    await writeFile(join(app,'update-source.txt'),join(dir,'previous'))
    const env={...process.env,USERPROFILE:dir,HOME:dir,LOCALAPPDATA:localApp}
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
    assert.deepEqual(first.sshInstall,{version:'0.2.2-beta.1',source:'other'})
    assert.doesNotMatch(first.diagnostic,/previous|AppData/)
    assert.equal(first.state,'ready')
    assert.equal(dirname(dirname(first.path)),path)
    assert.equal(basename(first.path),'Install-Desktop.cmd')
    assert.deepEqual(phases,['helperBuild','helperProbe','helperTransfer','helperVerify'])
    await writeFile(join(app,'update-source.txt'),path)
    const checked=await prepare()
    assert.equal(checked.reused,true)
    assert.equal(checked.sshInstall.source,'same')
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
    await assert.rejects(prepare(),err=>{
      assert.match(err.message,/KIT_CONFLICT/)
      assert.equal(err.kitFailure.stage,'校验助手文件')
      assert.match(err.kitFailure.diagnostic,/KIT_CONFLICT · 0x/)
      return true
    })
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
      if(attempts===1 || attempts===3)throw new Error('private debug data')
      return {state:'ready',path:'test/Install-Desktop.cmd',version:'test'}
    }
  })
  t.after(()=>vm.dispose())
  const ui=(action,args={})=>vm.ui({sessionId:'a',action,expectedWorkspaceId:'workspace-0',...args},signal)
  await ui('save',{host:profile})
  const {active}=await ui('connect',{name:'lab',project:'demo'})
  assert.equal(active.helperSetup.state,'error')
  assert.equal(active.mode,'lite')
  assert.doesNotMatch(JSON.stringify(active.helperSetup),/private debug data/)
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
  assert.equal(next.active.helperSetup.state,'error')
  assert.equal(next.active.helperSetup.lastPaired,'0.2.1-beta.2')
  assert.equal(next.active.kitRelation,'older')
  assert.equal(next.active.desktop,undefined)
  assert.equal(next.active.access.granted,false)
  await ui('disconnect')
  await ui('save',{host:{...profile,desktopSetup:false}})
  assert.equal((await ui('connect',{name:'lab',project:'demo'})).active.helperSetup,undefined)
  assert.equal(attempts,3)
})

test('retry after a lost receipt re-probes before uploading and never duplicates a committed package',async()=>{
  const kit=await desktopKit()
  const entry='C:\\Users\\lab\\DshVM\\runtime\\desktop-'+kit.manifestHash.slice(0,24)+'\\Install-Desktop.cmd'
  const ready='DSH_KIT_READY '+Buffer.from(entry).toString('base64')
  for (const committed of [true,false]) {
    const calls=[]
    const run=async (t,cmd,input)=>{
      const type=Buffer.isBuffer(input)?'upload':'probe'
      calls.push(type)
      if (calls.length===1) return {stdout:'DSH_KIT_MISSING'}
      if (calls.length===2) {
        if(committed) return {stdout:''}
        throw Object.assign(new Error('private debug data'),{sshInterrupted:true,sshSession:true,
          diagnostic:'[SSH] exit code=255\nprivate debug data'})
      }
      if(!committed && calls.length===3) return {stdout:'DSH_KIT_MISSING'}
      return {stdout:type==='upload'?'DSH_INSTALLED':ready}
    }
    const result=await deploy.prepareDesktopKit(profile,runner,signal,undefined,run)
    assert.equal(result.path,entry)
    assert.equal(result.version,kit.version)
    assert.match(result.diagnostic,/自动重试/)
    assert.doesNotMatch(result.diagnostic,/private|Users|lab\\/)
    assert.deepEqual(calls,committed?['probe','upload','probe']:['probe','upload','probe','upload','probe'])
  }
})

test('kit diagnostics only publish known facts and stop on conflicts, authentication and access errors',async()=>{
  for(const [marker,expected,phase] of [
    ['DSH_KIT_ERROR extract IO 0x80070005 77',/拒绝访问/,'解压助手 ZIP'],
    ['DSH_KIT_ERROR verify KIT_CONFLICT 0x80131501 37',/校验值/,'校验助手文件'],
    ['DSH_KIT_ERROR checksum DSH_HASH 0x80131501 26',/校验值/,'校验 ZIP 摘要'],
    ['DSH_KIT_ERROR publish IO 0x80070070 56',/磁盘空间/,'保存助手 ZIP'],
    ['Permission denied (publickey).',/身份/,'检查运行器目录']
  ]){
    let calls=0
    const run=async ()=>{
      calls++
      throw Object.assign(new Error('sensitive'),{sshSession:true,sshInterrupted:true,
        diagnostic:'[SSH] exit code=1\nsecret C:\\Users\\private\\key\n'+marker+'\nsecret'})
    }
    await assert.rejects(deploy.prepareDesktopKit(profile,runner,signal,undefined,run),err=>{
      const {stage,message,diagnostic}=err.kitFailure
      assert.equal(stage,phase)
      assert.match(message,expected)
      assert.match(diagnostic,/exit code=1/)
      assert.doesNotMatch(JSON.stringify(err.kitFailure),/private|sensitive|secret|Users/)
      return true
    })
    assert.equal(calls,1)
  }
})

test('a missing receipt with a PowerShell permission error is not retried or leaked',async()=>{
  let calls=0
  const run=async()=>{
    calls++
    return {stdout:Buffer.alloc(0),stderr:Buffer.from('private path · Access is denied')}
  }
  await assert.rejects(deploy.prepareDesktopKit(profile,runner,signal,undefined,run),err=>{
    assert.match(err.kitFailure.message,/拒绝访问/)
    assert.doesNotMatch(err.kitFailure.diagnostic,/private/)
    return true
  })
  assert.equal(calls,1)
})

test('kit retry has a hard limit and respects cancellation during the wait',async()=>{
  for (const cancel of [false,true]) {
    let calls=0
    const controller=new AbortController()
    const run=async ()=>{
      calls++
      if(cancel) setImmediate(()=>controller.abort())
      throw Object.assign(new Error('locked'),{diagnostic:'DSH_KIT_ERROR probe IO 0x80070020 10'})
    }
    await assert.rejects(deploy.prepareDesktopKit(profile,runner,controller.signal,undefined,run),err=>{
      if (cancel) assert.equal(err.name,'AbortError')
      else {
        assert.match(err.kitFailure.message,/占用/)
        assert.equal(err.kitFailure.diagnostic.match(/0x80070020/g).length,2)
      }
      return true
    })
    assert.equal(calls,cancel?1:2)
  }
})

test('the helper can retry a failed or declined update without overlapping a pairing or a review',async()=>{
  let idle=false, finish=0, reviews=0, scans=0, locked=false
  const logs=[]
  const updater=updateChecks({
    source:'C:\\Local',idle:()=>idle,log:t=>logs.push(t),finish:()=>finish++,
    find:async()=>{scans++;return {version:'0.2.2-beta.9',folder:'candidate'}},
    inspect:async()=>({sessionId:1,user:'tester',interactive:true,elevated:false,active:!locked}),
    review:async folder=>{
      assert.equal(folder,'candidate')
      assert.equal(updater.reviewing,true)
      reviews++
      await updater.check(true)
      if(reviews===1)throw new Error('private')
      return reviews>2
    }
  })
  await updater.check(true)
  assert.equal(scans,0)
  idle=true
  locked=true
  await updater.check(true)
  assert.equal(reviews,0)
  locked=false
  await updater.check()
  assert.equal(updater.reviewing,false)
  await updater.check()
  assert.equal(reviews,1)
  await updater.check(true)
  await updater.check()
  assert.equal(reviews,2)
  assert.equal(finish,0)
  await updater.check(true)
  assert.equal(reviews,3)
  assert.equal(finish,1)
  assert.doesNotMatch(logs.join(' '),/private/)
})

test('a pairing started during a scan cancels the update before the prompt',async()=>{
  let idle=true
  const updater=updateChecks({source:'C:\\Local',idle:()=>idle,
    find:async()=>({version:'0.2.2-beta.9',folder:'candidate'}),
    inspect:async()=>{idle=false;return {sessionId:1,user:'tester',interactive:true,elevated:false,active:true}},
    log:assert.fail,review:assert.fail,finish:assert.fail})
  await updater.check(true)
  assert.equal(updater.reviewing,false)
})
