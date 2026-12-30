import test from 'node:test'
import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { once, EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtemp, readFile, cp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { animationWorker, pairedWindowWorker, nativeSession, desktopBlock, desktopState, sandboxChecks, serveDesktop, desktopComputer, prepareNativeCua, selectWindow, nativeApplication, nativeWindow } from '../desktop-helper.mjs'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createComputerUse } from '../computer-use.mjs'
import { pairingCode, listenForPair, pairChannel, computerAction } from '../desktop-channel.mjs'
import { pairDesktop } from '../desktop-host.mjs'
import { encode, receive, sha256 } from '../wire.mjs'
import { handle } from '../runner.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const home=()=>mkdtemp(join(resolve(process.env.VM_TEST_DIR||tmpdir()),'lab-desktop-'))
const signal=new AbortController().signal
const active={interactive:true,active:true,sessionId:1,user:'LAB\\desktop',elevated:false}

test('desktop probe retries one cold PowerShell timeout and records only safe details',async()=>{
  const attempts=[], logs=[], waits=[]
  const run=async options=>{
    attempts.push(options)
    if(attempts.length===1)throw Object.assign(new Error('private script'),{killed:true})
    return {stdout:JSON.stringify(active)}
  }
  assert.deepEqual(await desktopState({signal,run,log:s=>logs.push(s),pause:async ms=>waits.push(ms)}),active)
  assert.deepEqual(attempts.map(x=>x.timeout),[30000,30000])
  assert.ok(attempts.every(x=>x.signal===signal && x.windowsHide))
  assert.deepEqual(waits,[1000])
  assert.match(logs.join(''),/第 1\/2 次.*超时.*自动重试/)
  assert.doesNotMatch(logs.join(''),/private script/)
})

test('desktop probe bounds timeouts, rejects invalid output and never retries access failures',async()=>{
  for(const [code,count,reason] of [['ETIMEDOUT',2,/第 2\/2 次.*超时/],['EBUSY',2,/繁忙/],
      ['EACCES',1,/无权/],['ENOENT',1,/未找到/],[1,1,/退出码 1/],[null,1,/不完整/]]) {
    let attempts=0
    const run=async()=>{
      attempts++
      if(code===null)return {stdout:'{"user":"private"}'}
      throw Object.assign(new Error('private'),{code})
    }
    await assert.rejects(desktopState({run,pause:async()=>{}}),err=>{
      assert.equal(err.code,'DESKTOP_PROBE')
      assert.match(err.message,reason)
      assert.doesNotMatch(err.message,/private/)
      return true
    })
    assert.equal(attempts,count)
  }
  const abort=new AbortController()
  let attempts=0
  await assert.rejects(desktopState({signal:abort.signal,pause:async()=>abort.abort(),
    run:async()=>{attempts++;throw Object.assign(new Error(),{killed:true})}}),{name:'AbortError'})
  assert.equal(attempts,1)
})

test('sandbox retry shares the latest check with pairing, refuses overlap and clears stale issues',async()=>{
  let idle=true,attempts=0,release
  const logs=[]
  const checks=sandboxChecks({installed:true,signal,log:m=>logs.push(m),idle:()=>idle,
    inspect:async()=>active,prepare:async({report})=>{
      report('Koffi 下载')
      if(++attempts===1)return '下载失败（HTTP 503）'
      if(attempts===2)return new Promise(resolve=>{release=resolve})
      throw new Error('private')
    }})
  checks.start()
  await checks.ready
  assert.match(checks.issue,/Koffi 下载.*503/)
  assert.match(logs.join(''),/按 R/)
  idle=false
  const prior=checks.ready
  checks.start()
  assert.equal(checks.ready,prior)
  assert.match(logs.at(-1),/按 D/)
  idle=true
  checks.start()
  const pending=checks.ready
  assert.notEqual(pending,prior)
  checks.start()
  assert.equal(checks.ready,pending)
  assert.equal(checks.preparing,true)
  await Promise.resolve()
  release()
  await pending
  assert.equal(attempts,2)
  assert.equal(checks.issue,undefined)
  assert.equal(checks.preparing,false)
  assert.match(logs.at(-1),/校验通过/)
  checks.start()
  await checks.ready
  assert.match(checks.issue,/Koffi 下载.*异常/)
  assert.doesNotMatch(logs.join(''),/private/)
})

test('sandbox retry never provisions for uninstalled, elevated, noninteractive or cancelled probes',async()=>{
  for(const change of [{installed:false},{elevated:true},{integrity:'high'},{interactive:false},{sessionId:0},{cancel:true},{timeout:true}]){
    let prepared=0,probes=0
    const stop=new AbortController(), logs=[]
    const checks=sandboxChecks({installed:change.installed??true,signal:stop.signal,log:m=>logs.push(m),
      idle:()=>true,inspect:async()=>{
        probes++
        if(change.cancel)stop.abort()
        if(change.timeout)return desktopState({run:async()=>{throw Object.assign(Error('secret'),{killed:true})},pause:async()=>{}})
        return {...active,...change}
      },prepare:async()=>{prepared++}})
    checks.start()
    await checks.ready
    assert.equal(prepared,0)
    assert.equal(checks.preparing,false)
    assert.equal(probes,change.installed===false ? 0 : 1)
    if(change.timeout) assert.match(checks.issue,/桌面状态.*超时/)
    assert.doesNotMatch(logs.join(''),/校验通过|secret/)
  }
})

test('noninteractive, locked, elevated and unverifiable desktops fail closed',()=>{
  assert.equal(desktopBlock(active),undefined)
  for(const change of [{sessionId:0},{interactive:false},{active:false},{user:''},{elevated:true},{active:undefined}])
    assert.match(desktopBlock({...active,...change}),/环境阻塞/)
  assert.match(desktopBlock(null),/环境阻塞/)
})

test('a pairing compiles its Win32 worker once, rechecks the desktop, and never replays an uncertain request',async t=>{
  const controller=new AbortController(),workers=[]
  t.after(()=>controller.abort())
  let hang=false
  const launch=()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),calls:[]})
    workers.push(child)
    child.stdin.on('data',data=>{
      const line=data.toString().trim()
      child.calls.push(line)
      if (child.calls.length===1) {
        assert.match(JSON.parse(line).code,/class DshWindow/)
        child.stdout.write('ready\n')
      } else if (!hang) child.stdout.write(JSON.stringify(line==='?'?active:{state:'ok'})+'\n')
    })
    return child
  }
  const worker=pairedWindowWorker(controller.signal,{launch,timeout:100,idle:60,systemRoot:'test'})
  assert.deepEqual(await worker.request(),active)
  const action={method:'getWindows',appId:'fixture'}
  assert.equal((await worker.request(action)).state,'ok')
  assert.deepEqual(await worker.request(),active)
  assert.equal(workers.length,1)
  assert.deepEqual(workers[0].calls.slice(1),['?',JSON.stringify(action),'?'])
  hang=true
  const pending=worker.request(action)
  await assert.rejects(worker.request(),/仍在执行/)
  await assert.rejects(pending,/未重放/)
  assert.ok(workers[0].stdin.destroyed)
  assert.equal(workers[0].calls.length,5)
  assert.equal(workers.length,1)
  hang=false
  await worker.request()
  assert.equal(workers.length,2)
  await wait(100)
  assert.ok(workers[1].stdin.destroyed)
  await worker.request()
  assert.equal(workers.length,3)
  controller.abort()
  assert.ok(workers[2].stdin.destroyed)
  await assert.rejects(worker.request(),/abort/i)
})

test('native control pipes are scoped to caller and verified provider, retire on errors, idle and disconnect',async t=>{
  const controller=new AbortController()
  t.after(()=>controller.abort())
  const opened=[],closed=[]
  const control=nativeSession(controller.signal,{idle:60,connect:async()=>{
    const index=opened.push(true)
    return {call:async()=>index,close:async()=>{closed.push(index)}}
  }})
  const first={dir:'a',runtimeKey:'test'}
  const next={dir:'b',runtimeKey:'test'}
  const use=(owner,provider=first)=>control.use(provider,owner,call=>call())
  assert.equal(await use('a'),1)
  assert.equal(await use('a'),1)
  assert.equal(await use('b'),2)
  assert.equal(await use('b',next),3)
  let dispatched=0
  await assert.rejects(control.use(next,'b',async()=>{dispatched++;throw Error('lost receipt')}),/lost receipt/)
  assert.equal(dispatched,1)
  assert.deepEqual(closed,[1,2,3])
  assert.equal(await use('b',next),4)
  await wait(100)
  assert.equal(closed.at(-1),4)
  assert.equal(await use(undefined),5)
  assert.equal(closed.at(-1),5)
  assert.equal(await use('a'),6)
  controller.abort()
  assert.deepEqual(closed,[1,2,3,4,5,6])
  await assert.rejects(use('a'),/abort/i)
})

test('reused native app handles check the full verified window identity and confirm HWND membership',async()=>{
  let resolves=0,hwnd='33'
  const call=async method=>{
    if (method==='getApp') return {running:true,appHandle:'a'+(++resolves)}
    if (method==='listApps') return [{id:'pkg!App',isRunning:true}]
    if (method==='listWindows') return [{windowId:hwnd}]
    assert.fail(method)
  }
  const slot={}
  const target=(windowId='11:22:33',path='demo',aumid=null)=>selectWindow(call,{path,aumid},windowId,slot)
  assert.equal((await target()).appHandle,'a1')
  assert.equal((await target()).appHandle,'a1')
  assert.equal((await target('11:23:33')).appHandle,'a2')
  assert.equal((await target('11:23:33','changed')).appHandle,'a3')
  assert.equal((await target('11:23:33','changed','pkg!App')).appHandle,'a4')
  hwnd='34'
  await assert.rejects(target('11:23:33','changed','pkg!App'),/CUA_WINDOW/)
})

async function listen(t,options={}) {
  const code=pairingCode()
  const server=await listenForPair(code,socket=>serveDesktop(socket,options),()=>{},{port:0,ttl:15000})
  t.after(server.stop)
  async function enter(secret=code) {
    const stream=connect(server.port,'127.0.0.1')
    t.after(()=>stream.destroy())
    const client=await pairChannel(stream,secret,AbortSignal.timeout(4000))
    t.after(client.close)
    return Object.assign((op,extra={},data)=>client.request({op,project:'demo',...extra},data,signal),{cue:client.cue,close:client.close})
  }
  return {enter,port:server.port}
}

test('single-use desktop pairing rejects wrong keys, cross-project input, protected paths and locked executions',async t=>{
  let calls=0, state=active
  const {enter,port}=await listen(t,{inspect:async()=>state,run:async({meta,data})=>{
    calls++
    return encode({state:'ready',os:'Windows',root:'test',op:meta.op},data)
  }})
  await assert.rejects(enter(pairingCode()))
  assert.equal(calls,0)
  const request=await enter()
  const opened=await request('open')
  assert.equal(opened.meta.sessionId,1)
  assert.equal(opened.meta.helperVersion,JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version)
  const retry=connect(port,'127.0.0.1')
  t.after(()=>retry.destroy())
  await assert.rejects(once(retry,'connect'))
  assert.equal((await request('exec',{project:'another'})).meta.state,'error')
  assert.equal((await request('push',{remote:'_dsh_results/file'})).meta.state,'error')
  state={...active,active:false}
  const locked=(await request('exec',{command:'Get-Date'})).meta
  assert.equal(locked.state,'blocked')
  assert.equal(locked.executed,false)
  assert.equal(calls,1)
  state=active
  const bytes=Buffer.alloc(2_000_000,0xa5)
  assert.deepEqual((await request('push',{remote:'bin/test.exe'},bytes)).data,bytes)
  assert.equal(calls,2)
})

test('locked paired desktop permits explicit ordinary commands but rejects UI and disconnected sessions',async t=>{
  let state={...active,connected:true}, calls=[]
  const {enter}=await listen(t,{inspect:async()=>state,sandbox:async()=>undefined,sandboxIssue:'Koffi 校验失败',run:async({meta})=>{
    calls.push(meta.op)
    return encode({state:meta.op==='open'?'ready':'finished'})
  }})
  const request=await enter()
  const info=await request('open')
  assert.ok(info.meta.commandsWhenLocked)
  assert.equal(info.meta.sandboxIssue,'Koffi 校验失败')
  state={...state,active:false}
  assert.equal((await request('exec',{interactive:false})).meta.state,'finished')
  assert.equal((await request('exec',{interactive:true})).meta.state,'blocked')
  assert.equal((await request('workspaceExec',{interactive:false})).meta.reason,'sandbox_unavailable')
  state={...state,connected:false}
  assert.equal((await request('exec',{interactive:false})).meta.state,'blocked')
  state={...active,sessionId:4}
  assert.equal((await request('exec',{interactive:false})).meta.state,'blocked')
  assert.deepEqual(calls,['open','exec'])
})

test('desktop sandbox is checked on open and on every confined launch',async t=>{
  let local='trusted-local-file'
  const calls=[]
  const {enter}=await listen(t,{inspect:async()=>active,sandbox:async()=>local,run:async({meta},_,acl)=>{
    calls.push([meta.op,acl])
    return encode({state:meta.op==='open'?'ready':'finished'})
  }})
  const request=await enter()
  assert.equal((await request('open')).meta.workspaceExec,true)
  assert.equal((await request('workspaceExec',{interactive:true})).meta.state,'blocked')
  assert.equal((await request('workspaceExec',{interactive:false,acl:'untrusted'})).meta.state,'finished')
  local=undefined
  assert.equal((await request('workspaceExec',{interactive:false})).meta.reason,'sandbox_unavailable')
  assert.deepEqual(calls,[['open',undefined],['workspaceExec','trusted-local-file']])
})

test('desktop sandbox failure advertises a local retry without enabling execution',async t=>{
  const issue='[桌面状态] PowerShell 超时'
  const {enter}=await listen(t,{inspect:async()=>active,sandbox:async()=>undefined,sandboxIssue:issue,
    run:async({meta})=>{assert.equal(meta.op,'open');return encode({state:'ready'})}})
  const request=await enter()
  const {meta}=await request('open')
  assert.equal(meta.workspaceExec,false)
  assert.equal(meta.sandboxIssue,issue)
  assert.equal(meta.sandboxRetry,true)
  assert.equal((await request('workspaceExec',{interactive:false})).meta.reason,'sandbox_unavailable')
})

test('a locked desktop at pairing time returns a block without opening the project',async t=>{
  let called=false
  const {enter}=await listen(t,{inspect:async()=>({...active,active:false}),run:async()=>{called=true}})
  const request=await enter()
  const {meta}=await request('open')
  assert.equal(meta.reason,'desktop_unavailable')
  assert.equal(meta.executed,false)
  assert.equal(called,false)
})

test('a second command cannot replace a pending desktop request or start another test',async t=>{
  let start, finish
  const started=new Promise(resolve=>{start=resolve})
  const finished=new Promise(resolve=>{finish=resolve})
  const {enter}=await listen(t,{inspect:async()=>active,run:async({meta})=>{
    if(meta.op==='open')return encode({state:'ready'})
    start()
    await finished
    return encode({state:'finished',job:meta.job})
  }})
  const request=await enter()
  await request('open')
  const running=request('exec',{job:'first'})
  await started
  try { await assert.rejects(request('exec',{job:'second'}),{beforeLaunch:true}) }
  finally { finish() }
  assert.equal((await running).meta.job,'first')
})

test('pairing expiry closes the loopback listener and invalid codes never launch SSH',async t=>{
  let expired=false, launched=false
  const server=await listenForPair(pairingCode(),()=>assert.fail(),()=>{expired=true},{port:0,ttl:30})
  t.after(server.stop)
  await wait(70)
  assert.ok(expired)
  await assert.rejects(pairDesktop({},'demo','bad',signal,()=>{launched=true}),/配对码/)
  assert.equal(launched,false)
})

test('one Windows profile shares files in both directions through the runner and paired helper',
  {skip:process.platform!=='win32'}, async t=>{
    const profile=await home(), other=await home()
    const run=packet=>handle(packet,profile)
    const ssh=async (op,remote,data)=>receive([await run({meta:{op,project:'demo',remote},data})])
    const path='demo.txt'
    const opened=await ssh('open')
    await ssh('push',path,Buffer.from('from SSH'))
    const {enter}=await listen(t,{inspect:async()=>active,run})
    const request=await enter()
    assert.equal((await request('open')).meta.root,opened.meta.root)
    assert.equal((await request('pull',{remote:path})).data.toString(),'from SSH')
    assert.equal((await request('push',{remote:path,replace:true},Buffer.from('from desktop'))).meta.state,'uploaded')
    assert.equal((await ssh('pull',path)).data.toString(),'from desktop')

    const second=await listen(t,{inspect:async()=>({...active,user:'other'}),run:packet=>handle(packet,other)})
    const separate=await second.enter()
    assert.notEqual((await separate('open')).meta.root,opened.meta.root)
    assert.equal((await separate('pull',{remote:path})).meta.state,'error')
    await separate('push',{remote:path},Buffer.from('independent'))
    assert.equal((await ssh('pull',path)).data.toString(),'from desktop')
  })

test('same and separate desktop accounts share the SSH link but never reuse a grant or stale pairing',async t=>{
  const dir=await home()
  const host={name:'test',rustdeskId:'123456789',user:'sshuser',identityFile:join(dir,'key'),port:22011,exchangeDir:dir}
  const sessions=new Map(['a','b'].map(id=>[id,{id,header:{}}]))
  const ssh=[], desktop=[], approvals=[]
  let stop, root='a-ROOT', hostname='wrong-host', user='TEST\\sshuser'
  const vm=createWorkspace(dir,{
    sessions,workspaceRegistry:registry(['a','b']),
    policyOf:s=>s.id==='a'?{policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}:
      {policy:'ask',preset:'workspace-write',sandbox:'workspace-write'},
    async pair(target,project,code){
      assert.equal(code,secret)
      assert.equal(target.user,'sshuser')
      assert.equal(project,'demo')
      stop=new AbortController()
      const link=stop
      return {machine:{hostname,root,user,sessionId:1},signal:link.signal,close:()=>link.abort(),
        async request(m){desktop.push(m);return {meta:{state:'finished',job:m.job,exitCode:0}}}}
    },
    async send(_,m){ssh.push(m);return {meta:{integrity:'medium',elevated:false,sessionId:0,state:'ready',hostname:'test',os:'Windows',root:'A-root'}}}
  })
  t.after(()=>vm.dispose())
  const secret=pairingCode()
  const ui=(action,params={})=>vm.ui({action,sessionId:'a',expectedWorkspaceId:'workspace-0',...params},signal)
  const switchTo=async (action,params)=>ui(action,{...params,scope:'workspace',revision:(await ui('list')).active.access.revision})
  const tool=(id,cmd,allow=false)=>vm.tool(cmd?'exec':'status',cmd?{command:cmd}:{},{agent:{session:sessions.get(id)},signal},{
    request:async q=>{approvals.push(q);return allow?'allowed-once':'rejected'}
  })
  const grant=()=>switchTo('access',{setting:'grant'})
  const pair=()=>switchTo('execution',{mode:'desktop',code:secret})
  await ui('save',{host})
  await ui('connect',{name:'test',project:'demo'})
  assert.equal((await tool('a')).execution,'ssh')
  await grant()
  await assert.rejects(pair(),/主机名/)
  assert.ok(stop.signal.aborted)
  assert.equal((await tool('a')).execution,'ssh')
  hostname='test'
  await pair()
  const same=await tool('b')
  assert.equal(same.sshUser,host.user)
  assert.equal(same.user,user)
  assert.equal(same.sshRoot,'A-root')
  assert.equal(same.desktop.sharedWorkspace,true)
  assert.equal(same.access.granted,false)
  await assert.rejects(tool('a','Get-Date'),/never/)
  await grant()
  assert.equal((await tool('a','Get-Date')).sessionId,1)
  assert.deepEqual(desktop.splice(0).map(m=>m.op),['exec'])
  const current=(await ui('list')).active.access
  await assert.rejects(pair(),/请先断开/)
  await switchTo('execution',{mode:'replace'})
  assert.ok(stop.signal.aborted)
  assert.equal((await tool('b')).access.granted,false)
  await assert.rejects(ui('execution',{mode:'lite',scope:'workspace',revision:current.revision}),/变化/)
  assert.equal((await tool('a','Get-Date')).reason,'desktop_disconnected')
  hostname='wrong-host'
  await assert.rejects(pair(),/主机名/)
  assert.equal((await tool('a','Get-Date')).reason,'desktop_disconnected')
  hostname='test'
  user=active.user
  root='B-root'
  const old=(await ui('list')).active.access
  await pair()
  const status=await tool('b')
  assert.equal(status.execution,'desktop')
  assert.equal(status.desktop.user,active.user)
  assert.equal(status.root,'B-root')
  assert.equal(status.sshUser,host.user)
  assert.equal(status.sshRoot,'A-root')
  assert.equal(status.desktop.sharedWorkspace,false)
  assert.equal(status.access.granted,false)
  assert.ok(!JSON.stringify(status).includes(secret))
  assert.ok(!(await readFile(join(dir,'targets.json'),'utf8')).includes(secret))
  await assert.rejects(ui('access',{scope:'workspace',setting:'grant',revision:old.revision}),/变化/)
  await assert.rejects(tool('a','Get-Date'),/never/)
  await grant()
  assert.equal((await tool('a','Get-Date')).sessionId,1)
  assert.equal((await tool('b','Get-Date')).reason,'sandbox_unavailable')
  const interactive = allow=>vm.tool('exec',{command:'Get-Date',interactive:true},
    {agent:{session:sessions.get('b')},signal},{request:async q=>{approvals.push(q);return allow?'allowed-once':'rejected'}})
  await assert.rejects(interactive(false),/未批准/)
  await interactive(true)
  assert.equal(approvals.length,2)
  assert.match(approvals[0].reason,/交互桌面.*Session 1.*B-root/)
  assert.deepEqual(desktop.map(m=>m.op),['exec','exec'])
  stop.abort()
  assert.equal((await tool('a','Get-Date')).state,'blocked')
  assert.equal((await tool('b')).desktop.connected,false)
  assert.deepEqual(ssh.map(m=>m.op),['open'])
  await switchTo('execution',{mode:'ssh'})
  assert.equal((await tool('a')).root,'A-root')
  assert.equal((await tool('a')).access.granted,false)
  await pair()
  await ui('disconnect')
  assert.ok(stop.signal.aborted)
})

test('native desktop worker roundtrips a binary, PowerShell environment, exit code and job record',
  {skip:process.platform!=='win32' || !process.env.VM_TEST_DESKTOP}, async t=>{
    const dir=await home()
    const state=await desktopState()
    assert.equal(desktopBlock(state),undefined)
    const stop=new AbortController()
    const worker=pairedWindowWorker(stop.signal)
    try {
      assert.deepEqual(await worker.request(),state)
      assert.deepEqual(await worker.request(),state)
    } finally { stop.abort() }
    const {enter}=await listen(t,{run:packet=>handle(packet,dir)})
    const request=await enter()
    const opened=(await request('open')).meta
    assert.equal(opened.interactive,true)
    assert.equal(opened.sessionId,state.sessionId)
    const input=Buffer.from([0,255,11,42])
    assert.equal((await request('push',{remote:'input.bin'},input)).meta.state,'uploaded')
    const job='test'
    const command=[
      'Copy-Item input.bin output.bin',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$edit = [Windows.Forms.TextBox]::new()',
      'try { if ($edit.Handle -eq [IntPtr]::Zero) { exit 5 } } finally { $edit.Dispose() }',
      'Write-Output ([Environment]::UserInteractive)',
      'Write-Output ([Diagnostics.Process]::GetCurrentProcess().SessionId)',
      'exit 7'
    ].join('\n')
    const result=(await request('exec',{job,seconds:15,command})).meta
    assert.equal(result.exitCode,7,JSON.stringify(result))
    assert.equal(result.stdout.text.trim().replaceAll('\r',''),'True\n'+state.sessionId)
    assert.equal((await request('status',{job})).meta.exitCode,7)
    assert.deepEqual((await request('pull',{remote:'output.bin'})).data,input)
  })
test('one paired request polls Windows locally, stops on lock and cannot dispatch without verification support',async t=>{
  let polls=0,locked=false,roundTrips=0
  const appId='a'.repeat(24),windowId='123:456:789'
  const owner='1'.repeat(36)
  const {enter}=await listen(t,{inspect:async()=>({...active,active:!locked}),sandbox:async()=>null,
    run:async()=>encode({state:'ready'}),nativeLocations:[],computer:async action=>{
      if (action.method==='getCapabilities') return {state:'ok',native:{available:false}}
      assert.deepEqual(action,{method:'getWindows',appId})
      polls++
      if (polls===4) locked=true
      return {state:'ok',windows:polls===3?[{windowId,title:'Test',minimized:false}]:[]}
    }})
  const request=await enter()
  const {meta}=await request('open')
  assert.equal(meta.waitProtocol,1)
  assert.equal(meta.locatorProtocol,1)
  assert.equal(meta.transitionProtocol,1)
  const call=async args=>{
    roundTrips++
    return (await request('computer_use',{action:{...computerAction({appId,...args}),observationProtocol:1,
      inputOwner:owner,clientOwner:owner}})).meta
  }
  const lookup={method:'waitForWindow',title:'Test',intervalMs:100}
  const found=await call(lookup)
  assert.equal(found.polls,3,found.message)
  assert.equal(found.window.windowId,windowId)
  assert.equal(roundTrips,1)
  const blocked=await call({method:'pressKey',key:'enter',windowId,verify:{text:'done'}})
  assert.equal(blocked.reason,'verification_unavailable')
  assert.equal(blocked.executed,false)
  const stopped=await call(lookup)
  assert.equal(stopped.reason,'desktop_unavailable')
  assert.equal(stopped.executed,false)
  assert.equal(polls,4)
})

test('paired window transitions baseline immediately, filter old windows and never replay on verification failure',async t=>{
  const appId='a'.repeat(24),owner='1'.repeat(36),windowId='1:2:3'
  const parent={windowId,title:'Parent'}
  const old={windowId:'1:2:4',title:'Report',owned:true}
  const fresh={windowId:'1:2:5',title:'Report',owned:true}
  let sent=0,reads=0,baseline=true,appear=true
  const {enter}=await listen(t,{inspect:async()=>active,sandbox:async()=>null,run:async()=>encode({state:'ready'}),
    nativeLocations:[],computer:async action=>{
      assert.equal(action.appId,appId)
      if (action.method==='getWindows') {
        reads++
        if (action.trackWindows) return {state:'ok',windows:[parent,old],...(baseline && {existing:['3','4']})}
        return {state:'ok',windows:appear?[parent,old,fresh]:[parent,old]}
      }
      assert.equal(action.method,'pressKey')
      assert.equal(action.windowId,windowId)
      sent++
      return {state:'ok',dispatched:true}
    }})
  const request=await enter()
  await request('open')
  const call=async args=>(await request('computer_use',{action:{...computerAction({appId,...args}),
    clientOwner:owner,observationProtocol:1,inputOwner:owner}})).meta
  const press={method:'pressKey',windowId,key:'enter',verify:{windowOpened:{dialog:true,title:'Report'},timeoutMs:350,intervalMs:100}}
  const ok=await call(press)
  assert.equal(ok.verification?.window?.windowId,fresh.windowId,JSON.stringify(ok))
  assert.equal(reads,2)
  assert.equal(sent,1)
  const observed=await call({method:'waitForNewWindow',title:'Report',intervalMs:100})
  assert.equal(observed.window?.windowId,fresh.windowId,JSON.stringify(observed))
  assert.equal(observed.polls,2)
  assert.equal(observed.existing,undefined)
  appear=false
  const failed=await call(press)
  assert.equal(failed.dispatched,true)
  assert.equal(failed.verification.reason,'wait_timeout')
  assert.equal(sent,2)
  baseline=false
  const blocked=await call(press)
  assert.equal(blocked.reason,'baseline_unavailable')
  assert.equal(blocked.executed,false)
  assert.equal(sent,2)
})

test('animation lifecycle packets stay one-way and never reach the action dispatcher',async t=>{
  const events=[]
  const owner='a'.repeat(32)
  const {enter}=await listen(t,{inspect:async()=>({...active,sid:'test-account'}),sandbox:async()=>null,
    run:async()=>encode({state:'ready'}),computer:async()=>({state:'ok'}),
    animator:{hold:async(id,a)=>events.push([id,a.method]),control:(id,method)=>events.push([id,method])}})
  const request=await enter()
  const {meta}=await request('open')
  assert.equal(meta.cueProtocol,1)
  assert.match(meta.desktopIdentity,/^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(meta).includes('test-account'))
  const action={method:'activate',windowId:'111:202:303',appId:'a'.repeat(24)}
  await request('computer_use',{action,cueOwner:owner})
  request.cue('other',owner,'clear')
  request.cue('demo',owner,'renew')
  request.cue('demo',owner,'clear')
  assert.equal((await request('computer_use',{action:{method:'getApps'}})).meta.state,'ok')
  assert.deepEqual(events,[[owner,'activate'],[owner,'renew'],[owner,'clear']])
})

test('invalid native downloads are rejected and missing components leave the built-in adapter available',
  {skip:process.platform!=='win32'||process.arch!=='x64'},async()=>{
    const dir=await home()
    await assert.rejects(prepareNativeCua(signal,join(dir,'cua'),async()=>new Response('bad archive')),/校验失败/)
    const caps=await desktopComputer({method:'getCapabilities'},signal,[join(dir,'absent')])
    assert.equal(caps.native.reason,'not_installed')
    assert.ok(caps.methods.includes('show') && caps.methods.includes('app.show'))
    assert.ok(!caps.methods.includes('app.launch') && !caps.methods.includes('findApps'))
    assert.equal((await desktopComputer({method:'listApps'},signal,[])).executed,false)
    const abort=new AbortController()
    abort.abort()
    await assert.rejects(desktopComputer({method:'getCapabilities'},abort.signal,[]),/abort/i)
  })

test('a missing provider or stale tree never falls through to foreground input',async t=>{
  const {enter}=await listen(t,{inspect:async()=>active,run:async()=>encode({state:'ready'}),
    sandbox:async()=>null,nativeLocations:[],computer:async()=>assert.fail('unexpected foreground fallback')})
  const request=await enter()
  await request('open')
  const target={appId:'a'.repeat(24),windowId:'1:2:3',treeOwner:'c7876b63-fba2-47af-a150-41ccf51d080d'}
  const use=async action=>(await request('computer_use',{action:{...target,...action}})).meta
  const read=await use({method:'getAccessibilityTree'})
  assert.equal(read.state,'blocked')
  assert.ok(['not_installed','unsupported_arch'].includes(read.reason))
  assert.equal(read.executed,false)
  const apply=await use({method:'invoke',elementId:'42/123',snapshotId:target.treeOwner})
  assert.equal(apply.reason,'stale_snapshot')
  assert.equal(apply.executed,false)
})

test('paired desktop rejects implicit system-only actions and missing native input without fallback',async t=>{
  const {enter}=await listen(t,{inspect:async()=>active,run:async()=>encode({state:'ready'}),
    animator:{hold:async()=>{}},sandbox:async()=>null,nativeLocations:[]})
  const request=await enter()
  await request('open')
  const use=async args=>(await request('computer_use',{action:{appId:'a'.repeat(24),windowId:'1:2:3',...args}})).meta
  for(const useSystemInput of [undefined,false]) {
    assert.equal((await use({method:'typeText',text:'test',useSystemInput})).reason,'system_input_required')
    const result=await use({method:'pressKey',key:'f8',useSystemInput})
    assert.equal(result.state,'blocked')
    assert.equal(result.executed,false)
    assert.ok(['not_installed','unsupported_arch'].includes(result.reason))
  }
  assert.equal((await use({method:'windowKey',key:'f8'})).state,'error')
})

test('native catalog pages pin exact IDs and confirm the same executable and window after dispatch',async()=>{
  const catalog=new Map()
  const selector='Test.Memo!App'
  const path='C:\\Lab\\Memo.exe'
  const appId=sha256('native\0'+selector+'\0'+path).slice(0,24)
  let running=false,handles=['42'],launches=0
  const bindings=async()=>[{selector,appId,path,windowId:'101:202:42'}]
  const call=async(method,params)=>{
    if(method==='getCapabilities')return {sessionLocked:false}
    if(method==='findApps')return [
      {id:selector,displayName:'A',isRunning:running},{id:'{12345678-9abc-4def-8765-123456789abc}\\Test\\Other.exe',displayName:'B',isRunning:false},
      {id:'https://example.test',displayName:'URL',isRunning:false},
      {id:'{12345678-9abc-4def-8765-123456789abc}\\..\\Test.exe',displayName:'Traverse',isRunning:false},
      {id:'\\\\fileserver\\example.exe',displayName:'UNC',isRunning:false},
      {id:'Elevated',displayName:'C',isRunning:true}]
    if(method==='getApp') {
      assert.deepEqual(params,{selector})
      return {appHandle:'verified',running,authorization:{id:sha256('windows-aumid\0'+selector)}}
    }
    assert.deepEqual(params,{appHandle:'verified'})
    if(method==='listWindows')return handles.map(windowId=>({windowId}))
    assert.equal(method,'launchApp')
    launches++
    running=true
    return {appHandle:'verified',running,dispatched:true}
  }
  const act=args=>nativeApplication(call,computerAction(args),catalog,signal,bindings)
  const found=await act({method:'findApps',limit:1})
  assert.equal(found.total,2)
  assert.equal(found.nextOffset,1)
  assert.equal(catalog.size,1)
  assert.equal((await act({method:'findApps',offset:1})).apps[0].name,'B')
  const launch={method:'app.launch',appId:found.apps[0].appId}
  assert.notEqual(launch.appId,appId)
  const result=await act(launch)
  assert.equal(result.dispatched,true)
  assert.equal(result.app.appId,appId)
  await assert.rejects(act(launch),/APP_NOT_FOUND/)
  handles=['88']
  const pending=await act({method:'app.launch',appId})
  assert.equal(pending.alreadyRunning,true)
  assert.equal(pending.app,undefined)
  assert.equal(launches,1)
})

test('native launch revalidates the catalog, session and authorization before touching the shell',async()=>{
  const catalog=new Map(), id='Memo.App'
  let rows=[{id,displayName:'Memo',isRunning:false}],locked=false,auth='wrong',running=false
  const calls=[]
  const act=args=>nativeApplication(async method=>{
    calls.push(method)
    if(method==='getCapabilities')return {sessionLocked:locked}
    if(method==='findApps')return rows
    if(method==='getApp')return {appHandle:'abc',running,authorization:{id:auth}}
    if(method==='listWindows')return []
    throw Error('unexpected dispatch')
  },computerAction(args),catalog,signal,async()=>[])
  const found=await act({method:'findApps'})
  const launch={method:'app.launch',appId:found.apps[0].appId}
  await assert.rejects(act({...launch,appId:'a'.repeat(24)}),/APP_NOT_FOUND/)
  locked=true
  await assert.rejects(act(launch),/ACCESS_DENIED/)
  locked=false
  await assert.rejects(act(launch),/APP_NOT_FOUND/)
  auth=sha256('windows-aumid\0'+id)
  const original=rows
  for (const changed of [[],[...rows,...rows],[{...rows[0],displayName:'Changed'}]]) {
    rows=changed
    await assert.rejects(act(launch),/APP_NOT_FOUND/)
  }
  rows=original
  running=true
  assert.equal((await act(launch)).dispatched,false)
  assert.ok(!calls.includes('launchApp'))
})

test('CUA resolves a packaged window only by the exact running ID and HWND, never its display name',async()=>{
  const aumid='Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'
  const path='C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad_11.2609.11.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe'
  const identity={path,aumid}
  const seen=[]
  let running=true, hwnd='710'
  const call=async(method,params)=>{
    seen.push([method,params])
    if (method==='listApps') return [
      {id:aumid.toLowerCase(),isRunning:true,name:'Notepad'},
      {id:aumid,isRunning:running,name:'记事本'}]
    if (method==='getApp') return {appHandle:'app',running:true}
    if (method==='listWindows') return [{windowId:'100'},{windowId:hwnd}]
    assert.fail(method)
  }
  const windowId='12:34:710'
  assert.deepEqual(await selectWindow(call,identity,windowId),{appHandle:'app',windowId:hwnd})
  assert.deepEqual(seen.splice(0),[['listApps',undefined],['getApp',{selector:aumid}],['listWindows',{appHandle:'app'}]])
  running=false
  await assert.rejects(selectWindow(call,identity,windowId),/CUA_APP/)
  assert.deepEqual(seen.splice(0),[['listApps',undefined]])
  await assert.rejects(selectWindow(call,{path,aumid:'C:\\wrong.exe'},windowId),/CUA_APP/)
  assert.equal(seen.length,0)
  running=true
  hwnd='711'
  await assert.rejects(selectWindow(call,identity,windowId),/CUA_WINDOW/)
  assert.equal(seen.length,3)
  seen.length=0
  hwnd='710'
  await selectWindow(call,{path,aumid:null},windowId)
  assert.deepEqual(seen,[['getApp',{selector:path}],['listWindows',{appHandle:'app'}]])
})

// Opt-in real Windows test. Two minimized windows from the same executable,
// one paired transport, no keystrokes, desktop capture, or foreground request.
test('paired Windows CUA restores windows and operates on native UIA elements only in the selected fixture',
  {skip:process.platform!=='win32'||!process.env.VM_TEST_NATIVE_CUA,timeout:150000},async t=>{
    const dir=await home()
    const exe=join(dir,'CuaShowSample.exe')
    await promisify(execFile)(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
      '/nologo','/target:exe','/out:'+exe,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
      fileURLToPath(new URL('./show-window.cs',import.meta.url))],{windowsHide:true})
    const fixtureCommand=[]
    async function fixture(...args) {
      const child=spawn(exe,args,{windowsHide:true})
      t.after(()=>child.stdin.end())
      const rows=createInterface({input:child.stdout})[Symbol.asyncIterator]()
      fixtureCommand.push(async command=>{
        child.stdin.write(command+'\n')
        assert.equal((await rows.next()).value,'ready')
      })
      const {value}=await rows.next()
      assert.match(value,/^\d+$/)
      return value
    }
    const handles=[await fixture('Dsh.Cua.Identity.'+process.pid),await fixture()]
    const source=resolve(process.env.VM_TEST_NATIVE_CUA)
    const unpacked=join(dir,'unpacked')
    await cp(source,unpacked,{recursive:true,filter:file=>!file.endsWith('cua-helper.json') && !file.endsWith('.log')})
    const points=[]
    const animator={hold:async()=>{},point:(_owner,{method},hint,wait)=>points.push({method,hint,wait})}
    let locations=[unpacked]
    const {enter}=await listen(t,{run:async()=>encode({state:'ready'}),sandbox:async()=>null,
      animator,nativeLocations:[source],computer:(action,signal,_,catalog)=>desktopComputer(action,signal,locations,catalog)})
    const request=await enter()
    const {meta:machine}=await request('open')
    assert.equal(machine.computerProtocol,3)
    assert.equal(machine.applicationProtocol,1)
    const asked=[]
    const perform=createComputerUse({get:()=>({ask:async({questions:[q]})=>{
      asked.push(q.id)
      return {answers:[{id:q.id,selected:[q.intent.approve]}]}
    }})})
    const scope={desktop:{machine},revision:'1',exec:{agent:{session:{id:'test'}}},signal,
      host:'test',check:async()=>{},send:action=>request('computer_use',{action})}
    const call=(method,extra={})=>perform({...scope,action:computerAction({method,...extra})})
    // Test rejection before the runtime maps any DLL from this private copy.
    const library=join(unpacked,'CuaProtocol.dll')
    const intact=await readFile(library)
    await writeFile(library,'corrupt test copy')
    const corrupt=await call('getCapabilities')
    assert.equal(corrupt.native.reason,'verification_failed')
    assert.ok(!corrupt.methods.includes('getAccessibilityTree'))
    await writeFile(library,intact)
    const caps=await call('getCapabilities')
    assert.equal(caps.native.available,true,caps.native.reason)
    assert.equal(caps.native.version,'0.3.0-rc.5')
    locations=[source]
    const appId=sha256(Buffer.from(exe)).slice(0,24)
    const apps=await call('getApps')
    assert.ok(apps.apps.some(app=>app.appId===appId))
    const list=async()=> (await call('getWindows',{appId})).windows
    const windows=(await list()).filter(w=>w.minimized)
    assert.equal(windows.length,2)
    const ids=handles.map(h=>windows.find(w=>w.windowId.endsWith(':'+h)).windowId)
    for (const method of ['listApps','findApps','app.launch','app.show']) {
      assert.ok(caps.methods.includes(method))
      assert.ok(caps.native.methods.includes(method))
    }
    const installed=await call('findApps',{query:'WindowsNotepad',limit:1})
    assert.equal(installed.state,'ok',installed.message)
    assert.ok(installed.apps.length<=1)
    assert.deepEqual(asked,['rustdesk-cua-app-access'])
    const running=await call('listApps',{limit:100})
    const scoped=sha256('native\0Dsh.Cua.Identity.'+process.pid+'\0'+exe).slice(0,24)
    assert.ok(running.apps.some(a=>a.appId===scoped && a.isRunning))
    assert.ok(running.apps.every(a=>!('path' in a) && !('selector' in a)))
    assert.equal((await call('app.show',{appId})).reason,'ambiguous_window')
    const existing=await call('app.launch',{appId:scoped})
    assert.equal(existing.alreadyRunning,true,existing.message)
    assert.equal(existing.dispatched,false)
    assert.equal(existing.appId,scoped)
    assert.equal(existing.windowReady,true)
    for (const [i,provider] of ['dsh-cua-windows','win32'].entries()) {
      if (i===1) locations=[]
      const windowId=ids[i]
      assert.ok(windowId)
      const shown=i===0?await call('app.show',{appId:scoped}):await call('show',{appId,windowId})
      assert.equal(shown.windowId,windowId,shown.message)
      assert.equal(shown.provider,provider,shown.message)
      assert.equal(shown.restored,true)
      assert.equal(shown.wasForeground,false)
      assert.equal(shown.foreground,false)
      assert.equal(shown.foregroundChanged,false)
      const windows=await list()
      assert.equal(windows.find(w=>w.windowId===windowId).minimized,false)
      assert.equal(windows.filter(w=>w.minimized).length,1-i)
      assert.equal((await call('show',{appId,windowId})).restored,false)
    }
    locations=[source]
    for (const send of fixtureCommand) await send('controls')
    const target={appId,windowId:ids[0]}
    const tree=async extra=>{
      const params={...target,...extra}
      let result=await call('getAccessibilityTree',params)
      // rc.5 may report an external event while either fixture is appearing.
      // A blocked read cannot expose an incomplete tree or a usable snapshot.
      // Refresh the read once, retaining the notice. Never retry a dispatch.
      if (result.reason==='window_activity') {
        assert.equal(result.state,'blocked')
        assert.equal(result.executed,false)
        assert.equal(result.recentActivity,'external-input')
        assert.equal(result.snapshotId,undefined)
        assert.equal(result.tree,undefined)
        t.diagnostic('Fixture changed during observation. Checking a fresh tree and its activity notice.')
        await wait(750)
        result=await call('getAccessibilityTree',params)
        assert.equal(result.recentActivity,'external-input')
      }
      assert.equal(result.state,'ok',result.message)
      assert.equal(result.authorization.systemInput,'not_required')
      return result
    }
    assert.ok(caps.methods.includes('getAccessibilityTree'))
    assert.ok(caps.native.methods.includes('performAction'))
    const limited=await tree({maxElements:3})
    assert.equal(limited.truncated,true)
    const full=await tree({details:true})
    assert.equal(full.truncated,false)
    assert.match(full.tree,/hello world/)
    assert.doesNotMatch(full.tree,/appHandle|CuaShowSample\.exe|Dsh\.Cua\.Identity/)
    const id=name=>full.tree.match(new RegExp('\\[([^\\]]+)\\] '+name))[1]
    const performOn=(method,control,extra={})=>call(method,{...target,snapshotId:full.snapshotId,elementId:id(control),...extra})
    await assert.rejects(performOn('invoke','Button',{snapshotId:limited.snapshotId}),/快照/)
    await assert.rejects(performOn('invoke','Button',{windowId:ids[1]}),/快照/)
    for (const [method,control,args] of [
      ['setValue','Edit',{value:'hello CUA'}],['selectText','Edit',{text:'CUA',prefix:'hello ',selectionType:'text'}],
      ['invoke','Button',{}],['performAction','CheckBox',{action:'Toggle.Toggle'}]
    ]) {
      const result=await performOn(method,control,args)
      assert.equal(result.dispatched,true,result.message??method)
      assert.equal(result.authorization.systemInput,'not_required')
    }
    assert.deepEqual(points.map(p=>p.method),['setValue','selectText','invoke','performAction'])
    assert.deepEqual(points[1].hint,points[0].hint)
    assert.equal(points[1].wait,false)
    assert.equal(points[2].wait,true)
    assert.ok(points[0].hint.y<points[2].hint.y && points[2].hint.y<points[3].hint.y)
    assert.doesNotMatch(JSON.stringify(points),/hello|Memo|Count|editor/)
    const diff=await tree({showDiff:true})
    assert.notEqual(diff.snapshotId,full.snapshotId)
    const after=await tree()
    assert.match(after.tree,/hello CUA/)
    assert.match(after.tree,/selectedText="CUA"/)
    assert.match(after.tree,/Text "Invoked"/)
    assert.match(after.tree,/CheckBox .*"true"/)
    const unsupported=await performOn('performAction','CheckBox',{action:'Value.SetValue',snapshotId:after.snapshotId})
    assert.equal(unsupported.reason,'unsupported_action')
    assert.match(unsupported.message,/Toggle\.Toggle/)
    assert.equal(unsupported.executed,false)
    const other=await tree({windowId:ids[1],showDiff:true})
    await assert.rejects(performOn('invoke','Button',{snapshotId:after.snapshotId}),/快照/)
    assert.match(other.tree,/hello world/)
    assert.match(other.tree,/Text "Ready"/)
    assert.match(other.tree,/CheckBox .*"false"/)
    assert.equal(caps.multiWindowObservations,true)
    assert.equal(caps.observationLimit,4)
    // A native app selector and the process-path selector refer to
    // different fixtures. Both AX pipes must survive discovery and switching.
    const first=await tree({appId:scoped})
    await call('getApps')
    await list()
    const check=await call('listActions',{appId:scoped,windowId:ids[0],snapshotId:first.snapshotId,
      elementId:first.tree.match(/\[([^\]]+)\] Button/)[1]})
    assert.ok(check.actions?.includes('Invoke.Invoke'),check.message)
    const edit=other.tree.match(/\[([^\]]+)\] Edit/)[1]
    const update=await call('performAction',{appId,windowId:ids[1],snapshotId:other.snapshotId,elementId:edit,
      action:'Value.SetValue',argument:'原生控件测试'})
    assert.equal(update.dispatched,true,update.message)
    assert.ok(caps.smartWait.methods.includes('waitForElement'))
    assert.ok(caps.smartWait.verify.includes('setValue'))
    assert.ok(caps.smartWait.locator.includes('setValue'))
    const ready=await call('waitForWindow',{appId:scoped,title:'DSH CUA restore test'})
    assert.equal(ready.windowId,ids[0],ready.message)
    const otherTarget={appId,windowId:ids[1]}
    const waited=await call('waitForElement',{...otherTarget,role:'Edit',name:'Memo',value:'原生控件测试',stableMs:200})
    assert.equal(waited.verified,true,waited.message)
    assert.ok(waited.polls>=2)
    assert.equal(waited.tree,undefined)
    const verified=await call('setValue',{...otherTarget,snapshotId:waited.snapshotId,elementId:waited.elementId,
      value:'原生控件测试 beta19',verify:{role:'Edit',name:'Memo',value:'原生控件测试 beta19'}})
    assert.equal(verified.dispatched,true,verified.message)
    assert.equal(verified.verification.verified,true,verified.message)
    const field={role:'Edit',name:'Memo'}
    const originalSend=scope.send
    let trips=0
    scope.send=action=>{trips++;return originalSend(action)}
    const located=await call('setValue',{...otherTarget,locator:{...field,value:'原生控件测试 beta19',stableMs:150},
      value:'原生控件测试 locator',verify:{...field,value:'原生控件测试 locator'}})
    assert.equal(located.state,'ok',located.message)
    assert.ok(located.location.verified && located.location.polls>=2)
    assert.equal(located.verification.verified,true)
    assert.equal(located.dispatched,true)
    assert.equal(located.snapshotId,undefined)
    assert.equal(located.tree,undefined)
    assert.equal(trips,1)
    const beforePoints=points.length
    const missing=await call('setValue',{...otherTarget,locator:{...field,name:'missing',timeoutMs:600},value:'never'})
    assert.equal(missing.executed,false,missing.message)
    assert.equal(missing.location.reason,'wait_timeout',missing.message)
    assert.equal(points.length,beforePoints)
    assert.equal(trips,2)
    scope.send=originalSend
    const quiet=await call('waitForIdle',{...otherTarget,stableMs:200})
    assert.equal(quiet.verified,true,quiet.message)
    assert.ok(quiet.polls>=2)
    assert.ok(quiet.idle.samples>=2 && quiet.idle.stableForMs>=200)
    const button=await call('waitForElement',{...otherTarget,role:'Button',name:'Count'})
    assert.equal(button.verified,true,button.message)
    const failed=await call('invoke',{...otherTarget,locator:{role:'Button',name:'Count'},
      verify:{text:'Not on this form',timeoutMs:700}})
    assert.equal(failed.location.verified,true,failed.message)
    assert.equal(failed.dispatched,true,failed.message)
    await assert.rejects(call('invoke',{...otherTarget,snapshotId:button.snapshotId,elementId:button.elementId}),/快照/)
    assert.equal(failed.verification.reason,'wait_timeout',failed.message)
    assert.equal(points.filter(p=>p.method==='invoke').length,2)
    assert.equal((await call('waitForText',{...otherTarget,text:'Invoked'})).verified,true)
    assert.equal((await call('waitForElementGone',{...otherTarget,role:'Text',name:'Ready'})).verified,true)
    assert.ok(caps.smartWait.transitions.includes('waitForDialog'))
    assert.ok(caps.smartWait.changed)
    const already=await call('invoke',{...otherTarget,locator:{role:'Button',name:'Count'},verify:{text:'Invoked',changed:true}})
    assert.equal(already.executed,false,already.message)
    assert.equal(already.reason,'condition_already_met')
    const changed=await call('setValue',{...otherTarget,locator:field,value:'原生控件测试 modified',verify:{changed:true}})
    assert.equal(changed.verification?.changed,true,JSON.stringify(changed))
    const back=await call('setValue',{...otherTarget,locator:field,value:'原生控件测试',verify:{...field,value:'原生控件测试',changed:true}})
    assert.equal(back.verification?.changed,true,JSON.stringify(back))
    await fixtureCommand[1]('dialogs')
    trips=0
    scope.send=action=>{trips++;return originalSend(action)}
    const invoke=(target,name,verify)=>call('invoke',{...target,locator:{role:'Button',name},verify})
    const opened=await invoke(otherTarget,'Open dialog',{windowOpened:{dialog:true,title:'Review'},stableMs:100})
    assert.equal(trips,1)
    assert.equal(opened.verification?.window?.title,'Review',JSON.stringify(opened))
    const popup={appId,windowId:opened.verification.window.windowId}
    assert.notEqual(popup.windowId,otherTarget.windowId)
    const foundPopup=await call('waitForDialog',{...otherTarget,titleIncludes:'Rev'})
    assert.equal(foundPopup.windowId,popup.windowId,foundPopup.message)
    const renamed=await invoke(popup,'Change',{titleChanged:{title:'Reviewed'}})
    assert.equal(renamed.verification?.window?.title,'Reviewed',JSON.stringify(renamed))
    const dismissed=await invoke(popup,'Dismiss',{windowClosed:true})
    assert.equal(dismissed.verification?.closed,true,JSON.stringify(dismissed))
    assert.equal(trips,4)
    await assert.rejects(call('getAccessibilityTree',popup),/getWindows/)
    scope.send=originalSend
    const updated=await tree({windowId:ids[1]})
    assert.match(updated.tree,/原生控件测试/)
    // PID, executable, start time and HWND stay the same, but the native ID has changed.
    await fixtureCommand[1]('rename')
    const stale=await call('setValue',{appId,windowId:ids[1],snapshotId:updated.snapshotId,
      elementId:updated.tree.match(/\[([^\]]+)\] Edit/)[1],value:'unexpected'})
    assert.equal(stale.reason,'stale_snapshot')
    assert.equal(stale.executed,false)
    assert.match((await tree({windowId:ids[1]})).tree,/原生控件测试/)
    assert.deepEqual(asked,['rustdesk-cua-app-access'])
  })

test('paired native AX keeps element IDs through screenshots, advertises actions and dispatches element hover and click',
  {skip:process.platform!=='win32'||!process.env.VM_TEST_NATIVE_CUA,timeout:180000},async t=>{
    const dir=await home()
    const exe=join(dir,'CuaElementSample.exe')
    await promisify(execFile)(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
      '/nologo','/target:exe','/out:'+exe,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
      fileURLToPath(new URL('./show-window.cs',import.meta.url))],{windowsHide:true})
    const child=spawn(exe,['Dsh.Cua.Element.'+process.pid,'messages'],{windowsHide:true})
    t.after(()=>child.stdin.end())
    const rows=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    const handle=(await rows.next()).value
    assert.match(handle,/^\d+$/)
    const messages=async command=>{
      child.stdin.write(command+'\n')
      return (await rows.next()).value
    }
    const source=resolve(process.env.VM_TEST_NATIVE_CUA)
    const points=[]
    const stop=new AbortController()
    t.after(()=>stop.abort())
    let animatorPid
    const painter=animationWorker(stop.signal,message=>t.diagnostic(message),(...args)=>{
      const proc=spawn(...args)
      animatorPid=proc.pid
      return proc
    })
    const animator={...painter,point:(owner,action,hint,wait)=>{
      points.push({method:action.method,hint,wait})
      return painter.point(owner,action,hint,wait)
    }}
    let locations=[source]
    const {enter}=await listen(t,{run:async()=>encode({state:'ready'}),sandbox:async()=>null,
      animator,nativeLocations:[source],computer:(action,signal,_,catalog)=>desktopComputer(action,signal,locations,catalog)})
    const request=await enter()
    const {meta:machine}=await request('open')
    assert.equal(machine.computerProtocol,3)
    assert.equal(machine.applicationProtocol,1)
    assert.equal(machine.elementProtocol,1)
    assert.equal(machine.objectProtocol,1)
    assert.equal(machine.pointerProtocol,1)
    const asked=[]
    let wheel=false
    const services={
      userQuestions:{async ask({questions:[q]}) {
        asked.push(q.id)
        assert.equal(q.id,wheel?'rustdesk-cua-system-input':'rustdesk-cua-app-access')
        return {answers:[{id:q.id,selected:[q.intent.approve]}]}
      }},
      llm:{resolveModelInfo:()=>({inputModalities:['image']}),imageRequestTarget:()=>'original'},
      attachments:{saveImages:async([{data}])=>[{width:data.readUInt32BE(16),height:data.readUInt32BE(20)}],
        readImageRequest:async image=>image}
    }
    const perform=createComputerUse({get:name=>services[name]})
    const agent={session:{id:'probe'},options:{model:'test',provider:'test'}}
    const cueOwner='c'.repeat(32)
    const scope={desktop:{machine},revision:'1',exec:{agent},signal,host:'test',check:async()=>{},
      send:action=>request('computer_use',{action,cueOwner})}
    const appId=sha256(Buffer.from(exe)).slice(0,24)
    let windowId
    const call=(method,args={})=>perform({...scope,action:computerAction({appId,windowId,method,...args})})
    const caps=await call('getCapabilities')
    assert.ok(caps.methods.includes('listActions') && caps.methods.includes('getActionSchema'))
    assert.ok(caps.independentSnapshots)
    assert.deepEqual(caps.elementPointerMethods,['mouseMove','click'])
    assert.equal(caps.windowBounds,true)
    assert.equal(caps.appActionSchema,true)
    assert.equal(caps.sessionLocked,false)
    assert.equal(caps.permissions.accessibility,true)
    await call('getApps')
    const hidden=(await call('getWindows')).windows.find(w=>w.windowId.endsWith(':'+handle))
    windowId=hidden.windowId
    assert.equal(hidden.isOnScreen,false)
    assert.equal(hidden.onCurrentSpace,null)
    assert.ok(hidden.appName)
    const shown=await call('show')
    assert.equal(shown.restored,true,shown.message)
    assert.equal(shown.dispatched,true)
    assert.equal(await messages('controls'),'ready')
    const visible=(await call('getWindows')).windows.find(w=>w.windowId===windowId)
    assert.equal(visible.isOnScreen,true)
    assert.deepEqual(visible.bounds,shown.bounds)
    assert.ok(visible.bounds.width>0 && visible.bounds.height>0)
    const tree=await call('getAccessibilityTree')
    assert.equal(tree.state,'ok',tree.message)
    const button={elementId:tree.tree.match(/\[([^\]]+)\] Button/)[1],snapshotId:tree.snapshotId}
    const shot=await call('screenshot')
    assert.equal(shot.state,'ok',shot.message)
    assert.equal(shot.treeRetained,true)
    assert.equal(shot.bounds.width,shot.width)
    assert.equal(shot.bounds.height,shot.height)
    assert.ok(shot.bounds.width>=visible.bounds.width)
    assert.notEqual(shot.snapshotId,tree.snapshotId)
    const appSchema=await call('getActionSchema',{windowId:undefined,action:'Value.SetValue'})
    assert.equal(appSchema.schema?.type,'object',appSchema.message)
    await assert.rejects(call('click',{...button,snapshotId:shot.snapshotId}),/快照/)
    const list=await call('listActions',button)
    assert.equal(list.state,'ok',list.message)
    assert.ok(list.actions.includes('Invoke.Invoke'),JSON.stringify(list.actions))
    const schema=await call('getActionSchema',{action:'Value.SetValue'})
    assert.equal(schema.state,'ok',schema.message)
    assert.equal(schema.schema.type,'object')
    assert.ok(schema.schema.properties.argument)
    assert.equal(await messages('arm'),'0,0,0,Ready,False')
    const hover=await call('mouseMove',button)
    assert.equal(hover.dispatched,true,hover.message)
    assert.equal(hover.systemPointerMoved,false)
    assert.equal(hover.inputDelivery,'window-message')
    const moved=await messages('messages')
    assert.match(moved,/^[1-9]\d*,0,0,Ready,False$/)
    const click=await call('click',{...button,modifiers:['ctrl']})
    assert.equal(click.dispatched,true,click.message)
    assert.equal(click.inputDelivery,'window-message')
    assert.deepEqual(asked,['rustdesk-cua-app-access'])
    assert.ok(points.some(p=>p.method==='click' && p.hint))
    const delivered=await messages('messages')
    assert.equal(await messages('ctrl'),'1')
    // A real WinForms button may focus its form when it handles WM_LBUTTONDOWN.
    // Check exact delivery and the application's response separately.
    assert.match(delivered,/^[1-9]\d*,1,1,Invoked,(True|False)$/)
    t.diagnostic('WinForms activation after native click: '+delivered.split(',').at(-1)+
      ', foregroundChanged reported by provider: '+click.foregroundChanged)
    const next=await call('getAccessibilityTree')
    assert.equal(next.state,'ok',next.message)
    assert.match(next.tree,/Text "Invoked"/)
    await assert.rejects(call('mouseMove',button),/快照/)
    const second=await call('screenshot')
    const observed=await call('getAccessibilityTree')
    const move=await call('mouseMove',{snapshotId:second.snapshotId,x:32,y:46})
    assert.equal(move.dispatched,true,move.message)
    const retained=await call('listActions',{...button,snapshotId:observed.snapshotId})
    assert.equal(retained.state,'ok',retained.message)
    await call('getWindows')
    const again=await call('mouseMove',{snapshotId:second.snapshotId,x:30,y:45})
    assert.equal(again.dispatched,true,again.message)
    assert.equal(again.systemPointerMoved,false)
    // A failed postcondition must not trigger a second native button press.
    await messages('arm')
    const once=await call('click',{locator:{role:'Button',name:'Count'},verify:{text:'will not appear',timeoutMs:650}})
    assert.equal(once.location?.verified,true,once.message)
    assert.equal(once.reason,'verification_failed',once.message)
    assert.equal(once.dispatched,true)
    assert.equal(once.verification.reason,'wait_timeout')
    assert.match(await messages('messages'),/^\d+,1,1,Invoked,(True|False)$/)
    assert.deepEqual(asked,['rustdesk-cua-app-access'])
    if (process.env.VM_TEST_SCROLL==='1') {
      assert.equal(await messages('wheel'),'active')
      wheel=true
      const banner='banner '+animatorPid
      let horizontal,vertical,result
      try {
        const first=await call('screenshot')
        const system=await call('mouseMove',{snapshotId:first.snapshotId,x:84,y:81,useSystemInput:true})
        assert.equal(system.provider,'win32',system.message)
        assert.equal(system.dispatched,true)
        assert.equal(points.at(-1).method,'mouseMove')
        assert.equal(points.at(-1).wait,true)
        assert.equal(await messages('pointer'),'84,81')
        assert.equal(await messages('hit'),'pass')
        const frame=await call('screenshot')
        assert.equal(frame.state,'ok',frame.message)
        result=await call('scroll',{snapshotId:frame.snapshotId,x:84,y:81,deltaLinesX:-4,deltaLinesY:3,useSystemInput:true})
        assert.equal(result.dispatched,true,result.message)
        assert.equal(points.at(-1).method,'scroll')
        await wait(11500)
        assert.equal(await messages('pointer'),'84,81')
        assert.equal(await messages('hit'),'pass')
        const bannerHit=await messages(banner)
        t.diagnostic('Idle banner hit test: '+bannerHit)
        assert.equal(bannerHit,'pass')
        request.cue('demo',cueOwner,'clear')
        await wait(1300)
        assert.equal(await messages('pointer'),'absent')
        assert.equal(await messages(banner),'absent')
      } finally {
        [horizontal,vertical]=(await messages('finish')).split(',').map(Number)
      }
      assert.equal(result.inputDelivery,'system')
      assert.equal(result.provider,'dsh-cua-windows')
      assert.deepEqual(asked,['rustdesk-cua-app-access','rustdesk-cua-system-input'])
      t.diagnostic('Native horizontal and vertical wheel deltas: '+horizontal+', '+vertical)
      assert.ok(horizontal>0 && vertical>0)
    }
  })

test('paired native background input delivers exact positions, holds and split events without activating the test window',
  {skip:process.platform!=='win32'||!process.env.VM_TEST_NATIVE_CUA,timeout:180000},async t=>{
    const exe=join(await home(),'CuaMessageSample.exe')
    await promisify(execFile)(join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
      '/nologo','/target:exe','/out:'+exe,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
      fileURLToPath(new URL('./show-window.cs',import.meta.url))],{windowsHide:true})
    const child=spawn(exe,['Dsh.Cua.Input.'+process.pid,'probe'],{windowsHide:true})
    t.after(()=>child.stdin.end())
    const rows=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    const handle=(await rows.next()).value
    const probe=async command=>{
      child.stdin.write(command+'\n')
      return (await rows.next()).value
    }
    const {enter}=await listen(t,{run:async()=>encode({state:'ready'}),sandbox:async()=>null,
      nativeLocations:[resolve(process.env.VM_TEST_NATIVE_CUA)]})
    const request=await enter()
    const {meta:machine}=await request('open')
    assert.equal(machine.windowMessageProtocol,1)
    assert.equal(machine.performanceProtocol,1)
    const asked=[]
    const services={
      userQuestions:{async ask({questions:[q]}) {
        asked.push(q.id)
        assert.equal(q.id,'rustdesk-cua-app-access')
        return {answers:[{id:q.id,selected:[q.intent.approve]}]}
      }},
      llm:{resolveModelInfo:()=>({inputModalities:['image']}),imageRequestTarget:()=>'original'},
      attachments:{saveImages:async([{data}])=>[{width:data.readUInt32BE(16),height:data.readUInt32BE(20)}],
        readImageRequest:async image=>image}
    }
    const perform=createComputerUse({get:name=>services[name]})
    const agent={session:{id:'probe'},options:{model:'test',provider:'test'}}
    const cueOwner='c'.repeat(32)
    const scope={desktop:{machine},revision:'1',exec:{agent},signal,host:'test',check:async()=>{},
      send:action=>request('computer_use',{action,cueOwner})}
    const appId=sha256(Buffer.from(exe)).slice(0,24)
    let windowId
    const call=(method,args={})=>perform({...scope,action:computerAction({appId,windowId,method,...args})})
    const caps=await call('getCapabilities')
    assert.equal(caps.inputDelivery,'window-message')
    assert.deepEqual(caps.windowMessageMethods,['mouseMove','click','drag','pressKey','sendKeyEvent','toggleMouse'])
    assert.equal(machine.activityProtocol,1)
    assert.equal(caps.recentActivityWindowMs,30000)
    assert.deepEqual(caps.inputGap.activate,{events:'keyboard',quietForMs:1000,maxWaitMs:4000})
    assert.deepEqual(caps.inputGap.useSystemInput,{events:'all',quietForMs:500,maxWaitMs:1000})
    assert.equal(caps.maxClickHoldMs,5000)
    assert.equal(caps.holdTimeoutMs,15000)
    assert.equal(caps.pasteReplacesClipboard,true)
    assert.deepEqual(caps.pointerModifiers,['ctrl','shift','alt','win'])
    assert.deepEqual(caps.dragButtons,['left','right','middle'])
    assert.equal(caps.scrollDeltas.positiveX,'left')
    assert.equal(caps.stageTimings,true)
    assert.equal(caps.timings.workerStarts,1)
    assert.equal(caps.timings.nativeStarts,1)
    assert.deepEqual(caps.requiresSystemInput,['scroll','typeText','paste'])
    await call('getApps')
    windowId=(await call('getWindows')).windows.find(w=>w.windowId.endsWith(':'+handle)).windowId
    assert.equal((await call('show')).foreground,false)
    const [left,top]=(await probe('probe')).split(',').map(Number)
    const position=(x,y)=>({x:x+left,y:y+top})
    async function expectCursor(goal) {
      let actual
      for (let i=0;i<32;i++) {
        actual=await probe('pointer')
        if (actual===goal) return
        await wait(60)
      }
      assert.equal(actual,goal,'agent overlay must track the unfocused test fixture')
    }
    for (const [method,params] of [
      ['mouseMove',position(53,44)],['click',{...position(64,40),useSystemInput:false}],
      ['drag',{...position(35,35),toX:left+97,toY:top+66}],['pressKey',{key:'f8'}],['pressKey',{key:'ctrl+f8'}]
    ]) {
      if (method!=='pressKey') params.snapshotId=(await call('screenshot')).snapshotId
      const result=await call(method,params)
      assert.equal(result.dispatched,true,method+' '+(result.message||''))
      const goal=method==='mouseMove'?position(53,44):method==='click'?position(64,40):position(97,66)
      if (method==='mouseMove') {
        assert.equal(result.hoverRoute,'window-message')
        assert.equal(result.systemPointerMoved,false)
      }
      await expectCursor(goal.x+','+goal.y)
      assert.equal(result.inputDelivery,'window-message')
      assert.equal(result.authorization.systemInput,'not_required')
    }
    assert.equal((await call('getWindows')).windows.find(w=>w.windowId===windowId).foreground,false)
    assert.equal(await probe('report'),'True,True,True,True,True,False')
    // This fixture consumes WM_KEYDOWN without editing. Check both receipts
    // against the real native provider without requesting foreground access.
    const confirmation=await nativeWindow({appId,windowId,method:'confirmActivation'},signal)
    assert.equal(confirmation.reason,'activation_unconfirmed',confirmation.message)
    assert.ok(confirmation.activation.checks>1)
    const preflight=await nativeWindow({appId,windowId,method:'inspectMessageTarget',useSystemInput:true},signal)
    assert.equal(preflight.reason,'foreground_required',preflight.message)
    assert.equal(preflight.executed,false)
    for (const key of ['ctrl+a','ctrl+end']) {
      const result=await call('pressKey',{key})
      assert.equal(result.dispatched,true,result.message)
      assert.equal(result.keyEffect.verified,false)
      assert.equal(result.authorization.systemInput,'not_required')
      assert.equal(result.verified,false)
    }
    assert.equal((await call('getWindows')).windows.find(w=>w.windowId===windowId).foreground,false)
    const advanced=async(method,args)=>{
      const result=await call(method,args)
      assert.equal(result.dispatched,true,method+' '+(result.message||''))
      assert.equal(result.authorization.systemInput,'not_required')
      return result
    }
    for (const [method,params] of [
      ['click',{...position(79,42),modifiers:['control']}],
      ['drag',{...position(31,45),toX:left+113,toY:top+65,mouseButton:'right',modifiers:['shift']}],
      ['drag',{...position(34,47),toX:left+115,toY:top+63,button:'middle'}]
    ]) {
      const shot=await call('screenshot')
      const result=await advanced(method,{...params,snapshotId:shot.snapshotId})
      assert.equal(result.provider,'dsh-cua-windows')
      assert.equal(result.inputDelivery,'window-message')
      assert.equal(result.timings.workerStarts,0)
      assert.equal(result.timings.nativeReuses,1)
      assert.ok(result.timings.nativeRpcMs>0 && result.timings.totalMs>0)
    }
    assert.equal(await probe('gestures'),'1,1,1,1,1,1,1,False')
    const tree=await call('getAccessibilityTree')
    assert.equal(tree.state,'ok',tree.message)
    await advanced('click',{snapshotId:tree.snapshotId,normalized:true,x:500,y:500,holdMs:180})
    const snap=await call('screenshot')
    await advanced('mouseMove',{snapshotId:snap.snapshotId,...position(72,50)})
    const button={button:'left',direction:'down'}
    const down=await advanced('toggleMouse',button)
    assert.equal(down.heldInputs[0].control,'left')
    const dragFrame=await call('screenshot')
    const move=await advanced('mouseMove',{snapshotId:dragFrame.snapshotId,...position(105,72)})
    assert.equal(move.heldInputs[0].control,'left')
    const released=await advanced('toggleMouse',{...button,direction:'up'})
    assert.equal(released.heldInputs,undefined)
    const keyDown=await advanced('sendKeyEvent',{key:'f9',direction:'down'})
    assert.equal(keyDown.heldInputs[0].control,'f9')
    const keyUp=await advanced('sendKeyEvent',{key:'f9',direction:'up'})
    assert.equal(keyUp.heldInputs,undefined)
    const counts=(await probe('events')).split(',').map(Number)
    assert.ok(counts[0]>=120,'held click duration '+counts)
    assert.deepEqual(counts.slice(1),[1,1,1,1,0])
    await advanced('sendKeyEvent',{key:'f9',direction:'down'})
    request.cue('demo',cueOwner,'clear')
    assert.equal((await call('getCapabilities')).state,'ok')
    await expectCursor('absent')
    assert.deepEqual((await probe('events')).split(',').map(Number).slice(3),[2,2,0])
    // A separate native client posts only to the isolated fixture. Verify
    // the paired observation pipe catches it and rejects even a plain key.
    const observed=await call('screenshot')
    assert.equal(observed.activityUnavailable,undefined)
    const locations=[resolve(process.env.VM_TEST_NATIVE_CUA)]
    const frame=await desktopComputer({method:'screenshot',appId,windowId},signal,locations)
    const other=await desktopComputer({method:'click',appId,windowId,button:'left',count:1,
      ...position(64,40),width:frame.width,height:frame.height,frameAumid:frame.aumid},signal,locations)
    assert.equal(other.dispatched,true,other.message)
    const blocked=await call('pressKey',{key:'f9'})
    assert.equal(blocked.reason,'window_activity',JSON.stringify(blocked))
    assert.equal(blocked.recentActivity,'agent')
    assert.equal(blocked.executed,false)
    assert.equal((await call('pressKey',{key:'f9'})).executed,false)
    // The provider owns the pressed mouse. Dropping the authenticated pipe
    // must release it at its last virtual position, with no further requests.
    const last=await call('screenshot')
    assert.equal(last.recentActivity,'agent')
    await advanced('mouseMove',{snapshotId:last.snapshotId,...position(105,72)})
    await advanced('toggleMouse',button)
    request.close()
    let after
    for (let i=0;i<50;i++) {
      await wait(100)
      after=(await probe('events')).split(',').map(Number)
      if (after[2]===2) break
    }
    assert.deepEqual(after.slice(2),[2,2,2,0])
    await expectCursor('absent')
    assert.deepEqual(asked,['rustdesk-cua-app-access'])
  })

test('paired multi-window screenshot IDs stay local to their target, caller and unlocked desktop',async t=>{
  let state=active
  const calls=[]
  const {enter}=await listen(t,{inspect:async()=>state,sandbox:async()=>null,nativeLocations:[],
    run:async()=>encode({state:'ready'}),computer:async action=>{
      calls.push(action)
      return action.method==='screenshot'?{state:'ok',width:400,height:200,png:'aGk='}:{state:'ok'}
    }})
  const request=await enter()
  assert.equal((await request('open')).meta.observationProtocol,1)
  const first={appId:'c'.repeat(24),windowId:'123:222:111'}, sibling={...first,windowId:'123:222:112'}
  const other={appId:'d'.repeat(24),windowId:'424:566:773'}
  const owner='a'.repeat(36)
  const use=async(action,clientOwner=owner)=>(await request('computer_use',{action:{
    observationProtocol:1,clientOwner,inputOwner:clientOwner,...action}})).meta
  const read=async target=>({...target,x:7,y:8,method:'click',snapshotId:(await use({...target,method:'screenshot'})).snapshotId})
  const a=await read(first), b=await read(sibling), c=await read(other)
  assert.equal((await use({...a,...sibling})).state,'error')
  assert.equal((await use(a,'b'.repeat(36))).state,'error')
  assert.equal((await use({...a,inputOwner:'b'.repeat(36)})).state,'error')
  assert.equal((await use(a)).state,'ok')
  assert.equal((await use(a)).state,'error')
  assert.equal((await use(c)).state,'ok')
  state={...active,active:false,connected:true}
  assert.equal((await use(b)).reason,'desktop_unavailable')
  state=active
  assert.equal((await use(b)).state,'error')
  assert.deepEqual(calls.map(a=>a.method),['screenshot','screenshot','screenshot','click','click'])
})

test('paired Computer Use sends PNG bytes once, rejects replay and locked or switched desktops',async t=>{
  const target={appId:'d'.repeat(24),windowId:'111:202:303'}
  let state=active
  const calls=[]
  const {enter}=await listen(t,{inspect:async()=>state,sandbox:async()=>null,run:async()=>encode({state:'ready'}),
    computer:async action=>{
      calls.push(action)
      return action.method==='screenshot' ? {state:'ok',width:400,height:200,png:'aGk='} : {state:'ok'}
    }})
  const request=await enter()
  assert.ok((await request('open')).meta.computerUse)
  const use=action=>request('computer_use',{action,interactive:false})
  const shot=await use({...target,method:'screenshot'})
  assert.equal(shot.data.toString(),'hi')
  const click={...target,snapshotId:shot.meta.snapshotId,method:'click',x:10,y:20}
  assert.equal((await use(click)).meta.state,'ok')
  assert.equal(calls[1].width,400)
  assert.equal((await use(click)).meta.state,'error')
  state={...active,active:false,connected:true}
  assert.equal((await use({method:'getApps'})).meta.state,'blocked')
  state={...active,user:'different'}
  assert.equal((await use({method:'getApps'})).meta.state,'blocked')
  assert.equal(calls.length,2)
})
