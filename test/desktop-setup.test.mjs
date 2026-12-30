import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { sendSftp } from '../sftp.mjs'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { availableUpdate, newerHelper, updateChecks, githubSource, helperBranch, helperFolder, helperFiles } from '../desktop-helper.mjs'
import { desktopKit } from '../desktop-kit.mjs'
import { sha256 } from '../wire.mjs'
import { copyFile, mkdtemp, readFile, mkdir, writeFile, unlink, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename, posix } from 'node:path'
import * as deploy from '../deploy.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
const home = () => mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'lab-setup-'))
const profile = { name:'lab', port:22011, user:'tester', rustdeskId:'123456789',
  identityFile:resolve('key'),exchangeDir:resolve('.') }
const machine = {integrity:'medium',elevated:false,sessionId:0,state:'ready',os:'Windows',hostname:'WIN',arch:'x64',root:'C:\\Users\\tester\\DshVM\\work\\demo'}
const runner = {path:'%USERPROFILE%\\DshVM\\runtime'}

test('bundled guides have valid JSON examples, internal navigation and packaged images',async()=>{
  const root = new URL('../', import.meta.url)
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
  const files = new Set(['package.json', ...pkg.files])
  const docs = new Map()
  for (const file of files) {
    if (file.endsWith('.md')) docs.set(file, await readFile(new URL(file, root), 'utf8'))
  }
  for (const [name, md] of docs) {
    const body = md.replace(/^\x60{3}([^\n]*)\n([\s\S]*?)^\x60{3}\s*$/gm, (_, language, code) => {
      if (language.trim() === 'json') assert.doesNotThrow(() => JSON.parse(code), name)
      return ''
    })
    for (const match of body.matchAll(/\]\(([^)\s]+)\)|<img\s+[^>]*src="([^"]+)"/g)) {
      const ref = match[1] ?? match[2]
      if (/^(?:https?:|mailto:)/.test(ref)) continue
      const [path, anchor] = ref.split('#')
      const file = path ? posix.join(posix.dirname(name), path) : name
      assert.ok(files.has(file), name + ' -> ' + ref)
      if (anchor) {
        const headings = [...docs.get(file).matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
          title.toLowerCase().trim().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'))
        assert.ok(headings.includes(anchor), name + ' -> ' + ref)
      }
    }
  }
})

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

function localKitReceiver(dir, {localApp=join(dir,'AppData','Local')}={}) {
  const env={...process.env,USERPROFILE:dir,HOME:dir,LOCALAPPDATA:localApp}
  for(const key of Object.keys(env)) if(key.toLowerCase()==='psmodulepath') delete env[key]
  const transfers=[]
  const run=async(t,cmd,input,signal,timeout,limit,emit)=>new Promise((resolve,reject)=>{
    const child=execFile(process.env.ComSpec,['/d','/c',cmd],{cwd:dir,
      env,encoding:'buffer',windowsHide:true,timeout:15000,signal},
      (err,stdout,stderr)=>err?reject(new Error(stderr.toString()+' '+stdout.toString())):resolve({stdout,stderr}))
    child.stdin.on('error',()=>{})
    if (emit) child.stdout.on('data',emit)
    assert.equal(typeof input,'string')
    child.stdin.end(input)
  })
  const upload=async(t,file,data,offset,exists,sig,emit)=>{
    transfers.push(data.subarray(offset))
    if (process.env.VM_TEST_SFTP) {
      // Git for Windows ships the MSYS build with /c/ rather than /C:/ paths.
      const native=file.replace(/^([a-z]):/i,(_,drive)=>drive.toLowerCase())
      return sendSftp(t,native,data,offset,exists,sig,emit,{
        launch:(command,args,opts)=>spawn(process.env.VM_TEST_SFTP,['-e'],opts)
      })
    }
    for(let at=offset;at<data.length;at+=8192){
      const part=data.subarray(at,at+8192)
      await writeFile(file,part,{flag:exists||at?'a':'wx'})
      emit(at+part.length)
    }
  }
  return {env,run,transfers,upload}
}

test('Windows resumes an SFTP partial, finalizes a complete file and preserves corrupt data',
  {skip:process.platform!=='win32',timeout:65000},async()=>{
    const dir=await home(), path=join(dir,'测试 runtime')
    await mkdir(path)
    const kit=await desktopKit()
    const zip=join(path,helperFolder(kit.version,kit.manifestHash)+'.zip')
    const part=zip+'.part'
    const {run,transfers,upload}=localKitReceiver(dir)
    const prepare=()=>deploy.prepareDesktopKit(profile,{path},signal,undefined,run,upload)
    const bad=Buffer.from('corrupt')
    await writeFile(part,bad)
    await assert.rejects(prepare(),e=>/续传文件长度或摘要/.test(e.kitFailure.message))
    assert.deepEqual(await readFile(part),bad)
    assert.equal(transfers.length,0)
    await writeFile(part,kit.bytes.subarray(0,16384))
    const result=await prepare()
    assert.match(result.diagnostic,/前 16384 字节 SHA-256 一致/)
    assert.equal(transfers.length,1)
    assert.deepEqual(transfers[0],kit.bytes.subarray(16384))
    assert.deepEqual(await readFile(zip),kit.bytes)
    await assert.rejects(readFile(part),{code:'ENOENT'})
    const other=join(dir,'complete')
    await mkdir(other)
    await writeFile(join(other,basename(part)),kit.bytes)
    const done=await deploy.prepareDesktopKit(profile,{path:other},signal,undefined,run,upload)
    assert.equal(transfers.length,1)
    assert.equal(done.state,'ready')
    assert.deepEqual(await readFile(join(other,basename(zip))),kit.bytes)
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
    const {env,run,transfers,upload}=localKitReceiver(dir,{localApp})
    const phases=[], samples=[]
    const prepare=()=>deploy.prepareDesktopKit(host,{path},signal,(s,info)=>{
      if (phases.at(-1)!==s) phases.push(s)
      if (info) samples.push({stage:s,...info})
    },run,upload)
    const first=await prepare()
    assert.equal(first.reused,false)
    assert.deepEqual(first.sshInstall,{version:'0.2.2-beta.1',source:'other'})
    assert.doesNotMatch(first.diagnostic,/previous|AppData/)
    assert.equal(first.state,'ready')
    assert.equal(dirname(dirname(first.path)),path)
    assert.equal(basename(first.path),'Install-Desktop.cmd')
    assert.deepEqual(phases,['helperBuild','helperProbe','helperTransfer','helperChecksum'])
    const kit=await desktopKit()
    assert.equal(samples[0].bytes,0)
    assert.equal(samples.at(-1).bytes,kit.bytes.length)
    assert.equal(samples.findLast(e=>e.stage==='helperChecksum').block,Math.ceil(kit.bytes.length/8192))
    assert.match(first.diagnostic,/第 1\/\d+ 块，Windows 已确认 8192/)
    assert.deepEqual(await readFile(dirname(first.path)+'.zip'),kit.bytes)
    await writeFile(join(app,'update-source.txt'),path)
    const checked=await prepare()
    assert.equal(checked.reused,true)
    assert.equal(checked.sshInstall.source,'same')
    assert.equal(transfers.length,1)
    const folder=dirname(first.path)
    const embedded=await readFile(join(folder,'desktop-helper.mjs'),'utf8')
    const source=await readFile(new URL('../desktop-window.cs',import.meta.url),'utf8')
    assert.ok(embedded.includes(JSON.stringify(source)))
    assert.match(embedded,/prepareDesktopSandbox\(helperDir/)
    assert.doesNotMatch(embedded,/new WindowsPrincipal\(owner\)\.IsInRole/)
    const beta=first.version.includes('-beta.')
    assert.equal((await availableUpdate(path,beta?'0.0.1-beta.1':'0.0.1')).folder,folder)
    assert.equal(await availableUpdate(path,beta?'0.0.1':'0.0.1-beta.1'),undefined)
    assert.match(basename(folder),beta?/^desktop-beta-[a-f0-9]{24}$/:/^desktop-[a-f0-9]{24}$/)
    assert.equal(await availableUpdate(path,first.version),undefined)
    const local=join(dir,'installed')
    await mkdir(local)
    const installer=join(local,'desktop-setup.ps1')
    await copyFile(join(folder,'desktop-setup.ps1'),installer)
    const installedPackage=join(local,'package.json')
    const setInstalled=version=>writeFile(installedPackage,JSON.stringify({name:'dsh-rustdesk-use',version}))
    await setInstalled(beta?'0.0.1-beta.1':'0.0.1')
    const verify=(file,...args)=>promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-File',file,'-VerifyOnly',...args],{env,windowsHide:true,timeout:12000})
    await verify(join(folder,'desktop-setup.ps1'))
    const checkUpdate=()=>verify(installer,'-PackageDirectory',folder)
    const record=join(local,'update-source.txt')
    await writeFile(record,dir)
    await assert.rejects(checkUpdate(),{code:1})
    await writeFile(record,path)
    await checkUpdate()
    await setInstalled(beta?'0.2.3':'0.0.1-beta.1')
    await assert.rejects(checkUpdate(),{code:1})
    // An explicit switch via the new installer remains possible.
    await verify(join(folder,'desktop-setup.ps1'))
    if (beta) {
      await setInstalled('0.2.3-beta.18')
      await verify(join(folder,'desktop-setup.ps1'))
      assert.match(await readFile(installedPackage,'utf8'),/0\.2\.3-beta\.18/)
    }
    await setInstalled(beta?'0.0.1-beta.1':'0.0.1')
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
    assert.equal(transfers.length,1)
  })

test('desktop updates order prereleases numerically and ignore equal, older and invalid versions',()=>{
  assert.ok(newerHelper('0.2.1-beta.10','0.2.1-beta.9'))
  assert.ok(newerHelper('0.2.1','0.2.1-beta.10'))
  assert.ok(newerHelper('0.3.0-beta.1','0.2.1'))
  for(const candidate of ['0.2.1','0.2.1-beta.11','0.2.0','invalid','0.2.2-beta.1-extra']) {
    assert.equal(newerHelper(candidate,'0.2.1'),false)
  }
})

test('local scans isolate stable and beta, including old and mislabelled directories',async()=>{
  const dir=await home()
  for (const [version,prefix] of [['0.2.3','desktop-'],['0.2.4-beta.2','desktop-beta-'],
    ['0.3.0-beta.1','desktop-'],['0.4.0','desktop-beta-']]) {
    const manifest=Buffer.from(JSON.stringify({version}))
    const folder=join(dir,prefix+sha256(manifest).slice(0,24))
    await mkdir(folder)
    await writeFile(join(folder,'desktop-manifest.json'),manifest)
  }
  assert.equal((await availableUpdate(dir,'0.2.2')).version,'0.2.3')
  assert.equal((await availableUpdate(dir,'0.2.4-beta.1')).version,'0.2.4-beta.2')
  assert.equal(await availableUpdate(dir,'0.2.3'),undefined)
  assert.equal(await availableUpdate(dir,'0.2.4-beta.2'),undefined)
  assert.equal(await availableUpdate(dir,'0.3.0-beta.1'),undefined)
  // Version ordering still applies to an explicit switch and pairing status.
  assert.equal(newerHelper('0.2.3','0.2.3-beta.19'),true)
  assert.equal(newerHelper('0.2.3-beta.19','0.2.3'),false)
})

test('only matching manifests in managed folders are offered, newest first',async()=>{
  const dir=await home()
  for(const version of ['0.2.1-beta.10','0.2.1-beta.5','0.2.1-beta.11']) {
    const data=Buffer.from(JSON.stringify({version}))
    const folder=join(dir,helperFolder(version,sha256(data)))
    await mkdir(folder)
    await writeFile(join(folder,'desktop-manifest.json'),version.endsWith('.11')?'{"version":"9.9.9"}':data)
  }
  assert.equal((await availableUpdate(dir,'0.2.1-beta.2')).version,'0.2.1-beta.10')
  assert.equal(await availableUpdate(dir,'0.2.1'),undefined)
})

test('connection publishes installer status to the panel, respects opt-out and isolates setup failures',async t=>{
  const sessions=new Map([['a',{id:'a',header:{}}]])
  let attempts=0
  const resume=Promise.withResolvers(), stop=Promise.withResolvers()
  t.after(()=>stop.resolve())
  const vm=createWorkspace(await home(),{sessions,workspaceRegistry:registry(['a']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    async send(t,meta) {assert.equal(meta.op,'open');return {meta:machine,runner}},
    async pair() {
      const stop=new AbortController()
      return {machine:{...machine,user:'desktop',root:'B-root',helperVersion:'0.2.1-beta.2'},
        close:()=>stop.abort(),signal:stop.signal}
    },
    async prepareKit(t,r,sig,report) {
      attempts++
      assert.equal(r,runner)
      sig.throwIfAborted()
      if(attempts===1 || attempts===3)throw new Error('private debug data')
      report('helperRetry')
      report('helperTransfer',{file:'kit.zip',bytes:32768,total:64159,offset:16384,
        attempt:2,block:1,blocks:3,ready:true,diagnostic:'private debug data'})
      resume.resolve(report)
      await stop.promise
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
  const check=ui('checkKit',{scope:'workspace',revision:active.access.revision})
  const report=await resume.promise
  const {elapsed,quiet,...progress}=(await ui('progress')).progress
  assert.deepEqual(progress,{stage:'helperTransfer',file:'kit.zip',bytes:32768,total:64159,offset:16384,
    block:1,blocks:3,retry:true})
  assert.ok(elapsed>=quiet&&quiet>=0)
  await assert.rejects(ui('checkKit',{scope:'workspace',revision:active.access.revision}),/刷新/)
  stop.resolve()
  const status=await check
  report('helperTransfer')
  assert.equal((await ui('progress')).progress,null)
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

const base=Buffer.from('C:\\Users\\lab\\DshVM\\runtime').toString('base64')
const missing='DSH_KIT_MISSING '+base
const ready=kit=>'DSH_KIT_READY '+Buffer.from('C:\\Users\\lab\\DshVM\\runtime\\'+helperFolder(kit.version,kit.manifestHash)+'\\Install-Desktop.cmd').toString('base64')
const pinFile=async()=>JSON.parse(await readFile(new URL('../windows-update.json',import.meta.url)))

test('SFTP failure rechecks committed content before HTTPS and reports only acknowledged bytes',async()=>{
  const kit=await desktopKit(), pin=await pinFile()
  assert.equal(pin.manifestHash,kit.manifestHash)
  assert.equal(pin.version,kit.version)
  for(const complete of [true,false]){
    let probes=0,uploads=0,downloads=0
    const events=[]
    const run=async(t,cmd,input,sig,timeout,limit,emit)=>{
      if(cmd.endsWith('-Command -')){
        probes++
        if(probes===1)return {stdout:missing}
        if(probes===2&&!complete)return {stdout:'DSH_KIT_PART 8192 '+sha256(kit.bytes.subarray(0,8192))+' '+base}
        return {stdout:ready(kit)}
      }
      downloads++
      assert.equal(probes,2)
      assert.match(input,/githubSource/)
      assert.ok(input.includes(pin.commit)&&input.includes(pin.manifestHash))
      assert.ok(Buffer.byteLength(input)<8192)
      assert.doesNotMatch(input,/DshVM\\runtime|secret/)
      emit(Buffer.from('DSH_FETCH 3 40\n'))
      return {stdout:'DSH_FETCH 3 40\nDSH_FETCH_OK\n'}
    }
    const upload=async(t,file,data,offset,exists,sig,progress)=>{
      uploads++
      assert.ok(file.endsWith('.zip.part'))
      assert.equal(exists,false)
      progress(8192)
      throw new Error('private user name')
    }
    const result=await deploy.prepareDesktopKit(profile,runner,signal,(stage,info)=>events.push({stage,...info}),run,upload)
    assert.equal(result.state,'ready')
    assert.equal(downloads,complete?0:1)
    assert.equal(uploads,1)
    assert.equal(events.some(e=>e.stage==='helperDownload'&&e.files===3),!complete)
    assert.match(result.diagnostic,/SFTP.*确认 8192/)
    assert.doesNotMatch(result.diagnostic,/private|Users|secret/)
  }
})

test('identity failure, cancellation, untrusted paths and conflicts never continue to the network',async()=>{
  for(const mode of ['auth','cancel','conflict','wrongPath']){
    const controller=new AbortController()
    let calls=0
    const run=async()=>{
      assert.equal(++calls,1)
      return {stdout:mode==='wrongPath'?'DSH_KIT_MISSING '+Buffer.from('C:\\Windows').toString('base64')
        :mode==='conflict'?'DSH_KIT_PART 42 '+'0'.repeat(64)+' '+base:missing}
    }
    const upload=async()=>{
      assert.ok(['cancel','auth'].includes(mode))
      if(mode==='cancel')controller.abort()
      throw Object.assign(new Error('private'),{loginMethods:true})
    }
    await assert.rejects(deploy.prepareDesktopKit(profile,runner,controller.signal,undefined,run,upload),e=>{
      if(mode==='cancel')assert.equal(e.name,'AbortError')
      if(mode==='auth')assert.match(e.kitFailure.message,/身份/)
      return true
    })
    assert.equal(calls,1)
  }
})

test('failed HTTPS preserves both diagnoses but not command output or sensitive paths',async()=>{
  const run=async(t,cmd)=>({stdout:cmd.endsWith('-Command -')?missing:'secret\nDSH_FETCH_FAILED MANIFEST\n'})
  const upload=async()=>{throw Object.assign(new Error('secret'),{sftpReason:'子系统不可用'})}
  await assert.rejects(deploy.prepareDesktopKit(profile,runner,signal,undefined,run,upload),e=>{
    assert.match(e.kitFailure.diagnostic,/子系统不可用[\s\S]*自动切换[\s\S]*MANIFEST/)
    assert.doesNotMatch(e.kitFailure.diagnostic,/secret/)
    return true
  })
})

test('only the installed version selects main or dev, and mismatched feeds never fetch sources',async()=>{
  const root='https://raw.githubusercontent.com/ulooln/dsh-rustdesk-use/'
  for (const [current,branch,next,other] of [
    ['0.2.3','main','0.2.4','0.2.5-beta.1'],
    ['0.2.4-beta.1','dev','0.2.4-beta.2','0.2.4']
  ]) {
    const calls=[]
    const pin={version:next,commit:'a'.repeat(40),manifestHash:'b'.repeat(64)}
    const download=async url=>{
      calls.push(url)
      return new Response(JSON.stringify(pin))
    }
    const check=()=>githubSource(null,null,signal,null,download,current)
    assert.deepEqual(await check(),pin)
    pin.version=other
    await assert.rejects(check(),/^Error: CHANNEL$/)
    await assert.rejects(githubSource(pin,null,signal,null,download,current),/^Error: CHANNEL$/)
    assert.deepEqual(calls,Array(2).fill(root+branch+'/windows-update.json'))
  }
  for (const invalid of ['../main','main','dev','0.2.4-rc.1','1.2.3-beta.1/main',null]) {
    await assert.rejects(githubSource(null,null,signal,null,assert.fail,invalid),/INDEX/)
  }
})

test('U and background checks never propose changes of channel, stale versions or substituted downloads',async()=>{
  for (const [current,other,next] of [
    ['0.2.3','1.0.0-beta.1','0.2.4'],
    ['0.2.4-beta.1','0.2.4','0.2.4-beta.2']
  ]) {
    const logs=[], calls=[], reviews=[]
    const directory=await home()
    let version=other, downloaded=other
    const updater=updateChecks({directory,current,source:'C:\\Local',idle:()=>true,log:text=>logs.push(text),
      finish:assert.fail, inspect:async()=>({sessionId:1,user:'tester',interactive:true,elevated:false,active:true}),
      find:async()=>({version:other,folder:'wrong-feed'}),
      remote:async pin=>{
        calls.push(pin?'download':'index')
        return pin?{version:downloaded,folder:'online'}:{version,commit:'a'.repeat(40)}
      },
      review:async folder=>{reviews.push(folder);return false}})
    await updater.check()
    assert.deepEqual(calls,[])
    await updater.check(true)
    assert.match(logs.at(-1),/通道/)
    version=current
    await updater.check(true)
    assert.deepEqual(calls,['index','index'])
    version=next
    await updater.check(true)
    assert.deepEqual(reviews,[])
    downloaded=next
    await updater.check(true)
    assert.deepEqual(reviews,['online'])
    assert.deepEqual(calls,['index','index','index','download','index','download'])
  }
})

test('C fetches only the opposite feed, requires desktop review and never changes the U policy on cancel',async()=>{
  for (const [current,version,branch] of [
    ['0.2.4-beta.2','0.2.3','main'],['0.2.3','0.2.4-beta.2','dev']
  ]) {
    const directory=await home(), logs=[], calls=[], reviews=[]
    const pin={version,manifestHash:'a'.repeat(64),commit:'b'.repeat(40)}
    let accept=false, idle=false, finished=0, scanned=0, locked=false
    const updater=updateChecks({directory,current,source:'C:\\Local',idle:()=>idle,
      log:text=>logs.push(text),finish:()=>finished++,
      inspect:async()=>({sessionId:1,user:'tester',interactive:true,elevated:false,active:!locked}),
      find:async()=>{scanned++;return {version,folder:'stale'}},
      remote:async(candidate,dir,deadline,progress,switching)=>{
        if (candidate) {
          calls.push('kit')
          assert.equal(dir,join(directory,'updates'))
          assert.equal(switching,true)
          return {version,folder:'verified'}
        }
        return githubSource(null,null,deadline,null,async url=>{
          calls.push(url.split('/').at(-2))
          return new Response(JSON.stringify(pin))
        },current,switching)
      },
      review:async(...args)=>{reviews.push(args);return accept}})
    await updater.switchChannel()
    idle=true
    locked=true
    await updater.switchChannel()
    assert.deepEqual(calls,[])
    locked=false
    await updater.switchChannel()
    assert.deepEqual(calls,[branch,'kit'])
    assert.equal(scanned,0)
    assert.deepEqual(reviews,[['verified',true,{branch,manifestHash:pin.manifestHash}]])
    assert.equal(finished,0)
    assert.match(logs.at(-1),/按 C/)
    await updater.check(true)
    assert.equal(scanned,1)
    assert.equal(calls.at(-1),helperBranch(current))
    assert.equal(reviews.length,1)
    accept=true
    await updater.switchChannel()
    assert.equal(reviews.length,2)
    assert.equal(finished,1)
  }
})

test('C rejects wrong tracks, stale beta targets and invalid hashes, and stops if pairing starts',async()=>{
  for (const [current,version,mode] of [
    ['0.2.4-beta.2','0.2.4-beta.3','wrong'],
    ['0.2.4','0.2.4-beta.1','older'],
    ['0.2.4-beta.2','0.2.3','badHash'],
    ['0.2.4-beta.2','0.2.3','pairing']
  ]) {
    let idle=true,downloads=0,reviews=0
    const updater=updateChecks({current,directory:await home(),source:'',idle:()=>idle,
      log(){},finish:assert.fail,review:async()=>{reviews++},
      inspect:async()=>({sessionId:1,user:'tester',interactive:true,elevated:false,active:true}),
      remote:async pin=>{
        if (!pin) return {version,commit:'a'.repeat(40),manifestHash:mode==='badHash'?'abc':'b'.repeat(64)}
        downloads++
        if (mode==='pairing') idle=false
        return {version,folder:'candidate'}
      }})
    await updater.switchChannel()
    assert.equal(downloads,mode==='pairing'?1:0)
    assert.equal(reviews,0)
  }
})

test('Windows accepts only a pinned, explicit online beta-to-stable rollback and checks reverse upgrades',
  {skip:process.platform!=='win32',timeout:65000},async()=>{
    const dir=await home(), root=new URL('../',import.meta.url)
    const installer=join(dir,'desktop-setup.ps1')
    await copyFile(new URL('desktop-setup.ps1',root),installer)
    const pkg=version=>Buffer.from(JSON.stringify({version,name:'dsh-rustdesk-use',type:'module'}))
    const installed=version=>writeFile(join(dir,'package.json'),pkg(version))
    const kit=async version=>{
      const entries=await helperFiles(version,name=>name==='package.json'?pkg(version):readFile(new URL(name,root)),sha256)
      const hash=sha256(entries.get('desktop-manifest.json'))
      const folder=join(dir,'updates',helperFolder(version,hash))
      await mkdir(folder,{recursive:true})
      for (const [name,data] of entries) await writeFile(join(folder,name),data)
      return {folder,hash}
    }
    const stable=await kit('0.2.3'), beta=await kit('0.2.4-beta.2')
    const verify=(target,branch,hash=target.hash,online=true)=>promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-File',installer,'-VerifyOnly','-PackageDirectory',target.folder,
        ...(online?['-Online']:[]),...(branch?['-SwitchTo',branch,'-ExpectedManifestHash',hash]:[])],
      {windowsHide:true,timeout:12000})
    await installed('0.2.4-beta.3')
    await assert.rejects(verify(stable),{code:1})
    await assert.rejects(verify(stable,'dev'),{code:1})
    await assert.rejects(verify(stable,'main',stable.hash.slice(0,24)+'0'.repeat(40)),{code:1})
    await assert.rejects(verify(stable,'main',stable.hash,false),{code:1})
    await assert.rejects(verify(beta,'dev'),{code:1})
    await assert.rejects(verify(beta),{code:1})
    await verify(stable,'main')
    await installed('0.2.3')
    await verify(beta,'dev')
    await installed('0.2.4')
    await assert.rejects(verify(beta,'dev'),{code:1})
    await assert.rejects(verify(stable,'main'),{code:1})
    assert.deepEqual(await readFile(join(dir,'package.json')),pkg('0.2.4'))
  })

test('HTTPS sources reconstruct the exact manifest, reject altered input and never execute the package',async()=>{
  const pin=await pinFile(), kit=await desktopKit()
  const dir=await home()
  let tamper=false
  const download=async(url,opts)=>{
    assert.equal(opts.redirect,'error')
    const prefix='https://raw.githubusercontent.com/ulooln/dsh-rustdesk-use/'
    assert.ok(url.startsWith(prefix))
    if(url===prefix+helperBranch(kit.version)+'/windows-update.json')return new Response(JSON.stringify(pin))
    assert.ok(url.startsWith(prefix+pin.commit+'/'))
    const file=url.slice((prefix+pin.commit+'/').length)
    if(tamper&&file==='runner.mjs')return new Response('changed')
    return new Response(await readFile(new URL('../'+file,import.meta.url)))
  }
  assert.deepEqual(await githubSource(null,null,signal,null,download),pin)
  await assert.rejects(githubSource({...pin,commit:'../other'},dir,signal,null,download),/INDEX/)
  const folder=join(dir,helperFolder(kit.version,kit.manifestHash))
  tamper=true
  await assert.rejects(githubSource(pin,dir,signal,null,download),/MANIFEST/)
  await assert.rejects(readFile(join(folder,'package.json')),{code:'ENOENT'})
  tamper=false
  assert.equal((await githubSource(pin,dir,signal,null,download)).folder,folder)
  assert.equal(sha256(await readFile(join(folder,'desktop-manifest.json'))),kit.manifestHash)
  await writeFile(join(folder,'runner.mjs'),'private')
  await assert.rejects(githubSource(pin,dir,signal,null,download),/CONFLICT/)
  assert.equal(await readFile(join(folder,'runner.mjs'),'utf8'),'private')
})

test('U independently downloads updates when unpaired, requires review and never polls GitHub in background',async()=>{
  let idle=true, requests=0, reviews=0, finished=0
  const directory=await home()
  const updater=updateChecks({directory,current:'1.0.0',source:'',idle:()=>idle,log(){},finish:()=>finished++,
    inspect:async()=>({sessionId:1,user:'tester',interactive:true,elevated:false,active:true}),
    remote:async(pin,dir)=>{
      requests++
      if(!pin)return {version:'2.0.0',commit:'a'.repeat(40)}
      assert.equal(dir,join(directory,'updates'))
      return {version:pin.version,folder:'verified'}
    },
    review:async(folder,online)=>{assert.equal(folder,'verified');assert.equal(online,true);reviews++;return false}
  })
  await updater.check()
  idle=false
  await updater.check(true)
  assert.equal(requests,0)
  idle=true
  await updater.check(true)
  assert.equal(requests,2)
  assert.equal(reviews,1)
  assert.equal(finished,0)
})

test('Windows runs the pinned HTTPS fallback in the verified runner and accepts only the local online cache for U',
  {skip:process.platform!=='win32',timeout:60000},async t=>{
    const dir=await home(), path=join(dir,'verified runner')
    await mkdir(path)
    const node=join(path,'node.exe')
    await copyFile(process.execPath,node)
    t.after(()=>unlink(node))
    const {run}=localKitReceiver(dir)
    const pin=await pinFile()
    const progress=[]
    const upload=async()=>{throw new Error('offline')}
    const sourceDir=new URL('../',import.meta.url).href
    const local=async(t,cmd,input,...args)=>{
      if(cmd.includes('-EncodedCommand')){
        // Only replace HTTP in the runner. Exercise real PowerShell, stdin,
        // the pinned assembler and the final verification on disk.
        input='globalThis.fetch=async url=>{const p='+JSON.stringify('https://raw.githubusercontent.com/ulooln/dsh-rustdesk-use/'+pin.commit+'/')+
          ';if(!url.startsWith(p))throw Error("invalid");return new Response(await (await import("node:fs/promises")).readFile(new URL(url.slice(p.length),'+
          JSON.stringify(sourceDir)+')))}\n'+input
      }
      return run(t,cmd,input,...args)
    }
    const result=await deploy.prepareDesktopKit(profile,{path},signal,(stage,info)=>progress.push({stage,...info}),local,upload)
    assert.equal(result.state,'ready')
    assert.ok(progress.some(x=>x.stage==='helperDownload'&&x.files===14&&x.bytes>0))
    const installed=join(dir,'installed'), cache=join(installed,'updates')
    await mkdir(cache,{recursive:true})
    const installer=join(installed,'desktop-setup.ps1')
    await copyFile(join(dirname(result.path),'desktop-setup.ps1'),installer)
    await copyFile(join(dirname(result.path),'package.json'),join(installed,'package.json'))
    const verify=folder=>promisify(execFile)('powershell.exe',
      ['-NoProfile','-NonInteractive','-File',installer,'-VerifyOnly','-Online','-PackageDirectory',folder],
      {windowsHide:true,timeout:10000})
    await assert.rejects(verify(dirname(result.path)),{code:1})
    const dest=join(cache,basename(dirname(result.path)))
    await rename(dirname(result.path),dest)
    await verify(dest)
  })

test('SFTP requests the existing SSH identity and subsystem, handles stalled peers and refuses authentication failures',async()=>{
  for(const kind of ['timeout','denied','bad-frame','abort']){
    const controller=new AbortController()
    let killed=false
    function launch(bin,args){
      assert.equal(bin,'ssh')
      assert.ok(args.includes('HostKeyAlias=dsh-vm-lab'))
      assert.ok(args.includes('StrictHostKeyChecking=yes'))
      assert.ok(args.includes(profile.identityFile))
      assert.ok(args.includes('-s'))
      assert.deepEqual(args.slice(-2),['127.0.0.1','sftp'])
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
        exitCode:null,kill(){killed=true;this.emit('close',1)}})
      child.stdin.once('data',frame=>{
        assert.equal(frame.toString('hex'),'000000050100000003')
        if(kind==='denied'){
          child.stderr.write('tester@127.0.0.1: Permission denied (publickey).\n')
          child.stdout.end()
          child.emit('close',255)
        }else if(kind==='bad-frame') child.stdout.write(Buffer.from('ffffffff','hex'))
        else if(kind==='abort')controller.abort()
      })
      return child
    }
    await assert.rejects(sendSftp(profile,'C:\\test.zip.part',Buffer.from('test'),0,false,controller.signal,assert.fail,
      {launch,idleMs:kind==='timeout'?35:2000}),e=>{
      if(kind==='denied')assert.ok(e.loginMethods)
      if(kind==='timeout')assert.match(e.message,/超时/)
      if(kind==='bad-frame')assert.match(e.message,/长度无效/)
      if(kind==='abort')assert.equal(e.name,'AbortError')
      assert.doesNotMatch(e.message,/tester/)
      return true
    })
    assert.ok(killed)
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
    current:'0.2.2-beta.8',source:'C:\\Local',idle:()=>idle,log:t=>logs.push(t),finish:()=>finish++,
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
  const updater=updateChecks({current:'0.2.2-beta.8',source:'C:\\Local',idle:()=>idle,
    find:async()=>({version:'0.2.2-beta.9',folder:'candidate'}),
    inspect:async()=>{idle=false;return {sessionId:1,user:'tester',interactive:true,elevated:false,active:true}},
    log:assert.fail,review:assert.fail,finish:assert.fail})
  await updater.check(true)
  assert.equal(updater.reviewing,false)
})
