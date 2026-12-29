import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256 } from '../wire.mjs'
import { createWorkspace } from '../workspace.mjs'
import { createCuaPrograms } from '../cua-program.mjs'
import { createComputerUse } from '../computer-use.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
async function fixture(t, {sandbox=true, beforeSend, computerUse, programs, sandboxIssue, desktopExtras}={}) {
  const dir=await mkdtemp(join(resolve(process.env.VM_TEST_DIR || tmpdir()),'mode-'))
  const sessions=new Map(['main','side'].map(id=>[id,{id,header:{}}]))
  const host={name:'test',user:'A',port:22012,rustdeskId:'123456789',identityFile:join(dir,'key'),exchangeDir:dir}
  const calls=[], approvals=[]
  const stop=new AbortController()
  const files=new Map()
  function transport(user) {
    return async (meta,data)=>{
      calls.push([user,meta.op])
      await beforeSend?.(meta)
      const key=user+'/'+meta.remote
      if (meta.op==='open') return {meta:{integrity:'medium',elevated:false,sessionId:0,state:'ready',hostname:'win',os:'Windows',root:'A-root',arch:'x64'}}
      if (meta.op==='push') {
        if (files.has(key) && !meta.replace) throw new Error('EEXIST')
        files.set(key,data)
        return {meta:{state:'uploaded',fileSha256:sha256(data)}}
      }
      if (meta.op==='pull') return {meta:{state:'downloaded',file:meta.remote},data:files.get(key)}
      return {meta:{state:'finished',job:meta.job,exitCode:0}}
    }
  }
  const ssh=transport('A')
  const vm=createWorkspace(dir,{
    sessions,computerUse,programs,workspaceRegistry:registry(['main','side']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    send:(_,m,data)=>ssh(m,data),
    pair:async()=>({machine:{hostname:'win',root:'B-root',user:'B',sessionId:2,sandboxIssue,computerUse:!!computerUse,workspaceExec:sandbox,commandsWhenLocked:sandbox},
      close:()=>stop.abort(),signal:stop.signal,request:transport('B'),...desktopExtras})
  })
  t.after(()=>vm.dispose())
  const ui=(action,extra={})=>vm.ui({action,sessionId:'main',expectedWorkspaceId:'workspace-0',...extra},signal)
  async function change(action,params) {
    const {active}=await ui('list')
    return ui(action,{scope:'workspace',revision:active.access.revision,...params})
  }
  await ui('save',{host})
  await ui('connect',{name:'test',project:'demo'})
  const tool=(op,args={})=>vm.tool(op,args,{agent:{session:sessions.get('side')},signal},{
    request:async q=>{approvals.push(q);return 'rejected'}
  })
  return {tool,ui,change,calls,approvals,files,stop,takeKit:vm.takeKit,vm,sessions}
}

test('helper links expire, are single use, follow the connection revision and never appear in status',async t=>{
  const {ui,change,tool,takeKit,calls}=await fixture(t)
  const first=await change('kitLink')
  const second=await change('kitLink')
  assert.equal(takeKit(first.ticket),undefined)
  const kit=takeKit(second.ticket)
  assert.equal(kit.bytes.readUInt32LE(0),0x04034b50)
  assert.equal(sha256(kit.bytes),second.sha256)
  assert.equal(second.version,(await tool('status')).kitVersion)
  assert.equal(takeKit(second.ticket),undefined)
  const {ticket}=await change('kitLink')
  assert.ok(!JSON.stringify(await ui('list')).includes(ticket))
  assert.ok(!JSON.stringify(await tool('status')).includes(ticket))
  await change('access',{setting:'workspace'})
  assert.equal(takeKit(ticket),undefined)
  const expired=await change('kitLink')
  const now=Date.now()
  const clock=t.mock.method(Date,'now',()=>now+301000)
  assert.equal(takeKit(expired.ticket),undefined)
  clock.mock.restore()
  const last=await change('kitLink')
  await ui('disconnect')
  assert.equal(takeKit(last.ticket),undefined)
  assert.deepEqual(calls,[['A','open']])
})

test('helper transfers only the packaged ZIP to the active account with workspace write access',async t=>{
  const {change,ui,calls,files,stop}=await fixture(t)
  await assert.rejects(change('sendKit'),/不能向 Windows/)
  await change('access',{setting:'readonly'})
  await assert.rejects(change('sendKit'),/不能向 Windows/)
  await change('access',{setting:'workspace'})
  const old=(await ui('list')).active.access.revision
  const first=await change('sendKit',{remote:'forbidden.ps1',replace:true})
  assert.ok(first.path.startsWith('A-root\\dsh-rustdesk-use-windows-'))
  const [key]=files.keys()
  assert.ok(key.endsWith('.zip'))
  assert.equal(sha256(files.get(key)),first.sha256)
  assert.equal((await change('sendKit')).reused,true)
  files.set(key,Buffer.from('conflict'))
  await assert.rejects(change('sendKit'),/同名文件/)
  assert.equal(files.get(key).toString(),'conflict')
  await change('execution',{mode:'full',code:'c'.repeat(32)})
  await assert.rejects(ui('sendKit',{scope:'workspace',revision:old}),/变化/)
  assert.ok((await change('sendKit')).path.startsWith('B-root\\'))
  assert.deepEqual(calls.at(-1),['B','push'])
  assert.ok(calls.every(([,op])=>['open','push','pull'].includes(op)))
  stop.abort()
  await assert.rejects(change('sendKit'),/不能向 Windows/)
})

test('mode is workspace-wide, orthogonal to access, and never switches accounts on failure',async t=>{
  const {tool,change,calls,stop,approvals}=await fixture(t)
  const command='Get-Date'
  const lite = await tool('status')
  assert.equal(lite.mode,'lite')
  assert.equal(lite.capabilities.commandsWhenLocked,true)
  assert.equal(lite.capabilities.commandsWithoutLogin,true)
  assert.equal((await tool('exec',{command,interactive:true})).reason,'full_mode_required')
  assert.deepEqual(calls,[['A','open']])
  await change('access',{setting:'workspace'})
  await tool('exec',{command})
  assert.deepEqual(calls.at(-1),['A','workspaceExec'])
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  const s=await tool('status')
  assert.equal(s.mode,'full')
  assert.equal(s.access.mode,'workspace')
  assert.equal(s.capabilities.workspaceSandbox,true)
  assert.equal(s.capabilities.commandsWithoutLogin,false)
  assert.equal(s.capabilities.computerUse,false)
  assert.equal(s.user,'B')
  assert.deepEqual((await tool('process')).jobs,[])
  const cmd=await tool('exec',{command})
  assert.equal(cmd.sandbox.root,'B-root')
  assert.deepEqual(calls.at(-1),['B','workspaceExec'])
  assert.equal((await tool('process')).jobs[0].job,cmd.job)
  assert.equal((await tool('process',{job:cmd.job})).job,cmd.job)
  await assert.rejects(tool('exec',{command,interactive:true}),/never/)
  assert.equal(approvals.length,0)
  await change('access',{setting:'readonly'})
  await assert.rejects(tool('write',{path:'t',content:'read only'}),/只读/)
  assert.equal((await tool('status')).mode,'full')
  stop.abort()
  assert.equal((await tool('exec',{command})).reason,'desktop_disconnected')
  assert.equal((await tool('status')).capabilities.commands,false)
  assert.equal((await tool('status')).mode,'full')
  await change('execution',{mode:'lite'})
  assert.equal((await tool('status')).access.mode,'readonly')
  assert.equal((await tool('status')).user,'A')
})

test('text tools preserve separate account files, enforce scope and refuse stale or ambiguous changes',async t=>{
  const {tool,change,files}=await fixture(t)
  await change('access',{setting:'workspace'})
  const path='src/demo.txt'
  await tool('write',{path,content:'甲\n乙\n甲'})
  const first=await tool('read',{path})
  assert.equal(first.content,'甲\n乙\n甲')
  assert.equal((await tool('search',{path,query:'甲'})).matches.length,2)
  await assert.rejects(tool('apply_patch',{path,before:'甲',after:'z'}),/唯一|恰好/)
  await tool('apply_patch',{path,before:'乙',after:'xyz',expectedSha256:first.sha256})
  await assert.rejects(tool('write',{path,content:'unknown',expectedSha256:first.sha256}),/变化/)
  for (const path of ['../test','C:\\private','_DSH_RESULTS/demo']) await assert.rejects(tool('read',{path}))
  await change('execution',{mode:'full',code:'b'.repeat(32)})
  await tool('write',{path,content:'B'})
  assert.equal((await tool('read',{path})).content,'B')
  assert.equal(files.get('A/'+path).toString(),'甲\nxyz\n甲')
})

test('paging keeps UTF-8 text intact and rejects non-text inputs',async t=>{
  const {tool,change}=await fixture(t)
  await change('access',{setting:'workspace'})
  const path='utf8.txt', content='文'.repeat(23999)+'🧪测试'
  await tool('write',{path,content})
  const page=await tool('read',{path})
  assert.equal(page.nextOffset,23999)
  assert.equal(page.content+(await tool('read',{path,offset:page.nextOffset})).content,content)
  await assert.rejects(tool('read',{path,offset:24000}),/偏移量/)
  await assert.rejects(tool('write',{path,content:'\uD800'}),/UTF-8/)
  await assert.rejects(tool('write',{path,content,expectedSha256:[page.sha256]}),/摘要/)
})

test('old helper cannot substitute unrestricted PowerShell for workspace execution',async t=>{
  const {tool,change,calls}=await fixture(t,{sandbox:false})
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  await change('access',{setting:'workspace'})
  assert.equal((await tool('status')).capabilities.workspaceSandbox,false)
  assert.equal((await tool('exec',{command:'Get-Date'})).reason,'sandbox_unavailable')
  assert.deepEqual(calls,[['A','open']])
})

test('revocation between reading and writing a patch prevents the write',async t=>{
  let revoke
  const {tool,change,files}=await fixture(t,{beforeSend:m=>m.op==='pull' && revoke()})
  await change('access',{setting:'workspace'})
  await tool('write',{path:'txt',content:'start'})
  revoke=()=>change('access',{setting:'readonly'})
  await assert.rejects(tool('apply_patch',{path:'txt',before:'start',after:'end'}),/变化/)
  assert.equal(files.get('A/txt').toString(),'start')
})
test('paired turns keep one window owner until turn/end and sidebar revocation removes the app choice',async t=>{
  const appId='c'.repeat(24),windowId='42:300:999'
  const owners=[],cleared=[],prompts=[]
  const computerUse=createComputerUse({get:name=>name==='userQuestions'?{ask:async({questions:[q]})=>{
    prompts.push(q.id)
    return {answers:[{id:q.id,selected:[q.intent.remember.approve]}]}
  }}:undefined})
  const {tool,change,ui,approvals,vm,sessions}=await fixture(t,{computerUse,desktopExtras:{
    identity:'a'.repeat(64),cue:(...args)=>cleared.push(args),
    request:async m=>{
      if(m.action.windowId)owners.push(m.cueOwner)
      return {meta:{state:'ok',apps:[{name:'Demo',path:'C:\\Demo.exe',appId}],windows:[{windowId}]}}
    }
  }})
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  const app=()=>tool('computer_use',{method:'getWindows',appId})
  const activate=()=>tool('computer_use',{method:'activate',appId,windowId})
  const session=sessions.get('side')
  vm.beginTurn(session)
  await tool('computer_use',{method:'getApps'})
  await app()
  await activate()
  await activate()
  assert.match(owners[0],/^[a-f0-9]{32}$/)
  assert.equal(owners[0],owners[1])
  assert.equal(cleared.length,0)
  vm.endTurn(session)
  assert.deepEqual(cleared,[['demo',owners[0],'clear']])
  vm.beginTurn(session)
  await activate()
  assert.notEqual(owners[0],owners[2])
  const {active}=await ui('list')
  assert.equal(active.access.granted,false)
  assert.equal(active.appPermissions[0].name,'Demo')
  assert.equal((await tool('status')).appPermissions,undefined)
  await change('forgetApp',{app:active.appPermissions[0].id})
  assert.equal(cleared.length,2)
  assert.equal((await ui('list')).active.appPermissions.length,0)
  await assert.rejects(activate(),/getApps/)
  await tool('computer_use',{method:'getApps'})
  await app()
  assert.deepEqual(prompts,['rustdesk-cua-app-access','rustdesk-cua-app-access'])
  assert.equal(approvals.length,0)
  vm.endTurn(session)
})

test('programs require local code approval and reuse app and input gates without changing the remote protocol',async t=>{
  const appId='c'.repeat(24),windowId='42:300:999',prompts=[],sent=[],released=[]
  const running=Promise.withResolvers(),resume=Promise.withResolvers()
  let pause=true
  const runtime={programFormat:'repl',isolation:'process',retainsState:true,language:'typescript',
    resolve:spec=>spec,release:async owner=>released.push(owner),run:async spec=>{
      const {step}=spec.bindings[0].functions
      await step({method:'getApps'})
      if(pause) {
        pause=false
        running.resolve()
        await resume.promise
      }
      await step({method:'getWindows',appId})
      await step({method:'typeText',appId,windowId,text:'demo',useSystemInput:true})
      return {logs:[]}
    }}
  const services={ptcRuntime:runtime,sandboxPolicy:{resolve:()=>({mode:'danger-full-access',workspaceRoot:process.cwd()})},
    userQuestions:{ask:async({questions:[q]})=>{
      prompts.push(q.id)
      return {answers:[{id:q.id,selected:[q.intent.approve]}]}
    }}}
  const ctx={get:key=>services[key]}
  const {tool,change,vm,sessions,stop}=await fixture(t,{
    computerUse:createComputerUse(ctx),programs:createCuaPrograms(ctx),desktopExtras:{
      request:async m=>{
        sent.push(m)
        return {meta:{state:'ok',apps:[{name:'Demo',path:'C:\\Demo.exe',appId}],windows:[{windowId}]}}
      }
    }})
  const run=()=>tool('cua_run_code',{code:'/* private code */ 42'})
  assert.equal((await run()).reason,'full_mode_required')
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  await assert.rejects(run(),/never/)
  assert.equal(sent.length,0)
  await change('access',{setting:'grant'})
  const first=run()
  await running.promise
  await assert.rejects(tool('computer_use',{method:'getApps'}),/正在进行/)
  resume.resolve()
  const done=await first
  assert.equal(done.steps,3,done.message)
  assert.equal(done.state,'ok')
  assert.deepEqual(prompts,['rustdesk-cua-app-access','rustdesk-cua-system-input'])
  assert.equal(sent.every(m=>m.op==='computer_use'&&!JSON.stringify(m).includes('private code')),true)
  vm.endTurn(sessions.get('side'))
  assert.equal((await run()).resumed,true)
  assert.equal(prompts.length,2)
  await change('access',{setting:'readonly'})
  assert.equal(released.length,1)
  await assert.rejects(run(),/只读/)
  await change('access',{setting:'follow'})
  await change('access',{setting:'grant'})
  assert.equal((await run()).resumed,false)
  stop.abort()
  assert.equal(released.length,2)
  assert.equal((await run()).reason,'desktop_disconnected')
})

test('full access can request native application consent without granting shell or file access',async t=>{
  const computerUse=async ({send,action})=>(await send(action)).meta
  const {change,tool,calls,stop}=await fixture(t,{computerUse})
  const use=()=>tool('computer_use',{method:'getApps'})
  assert.equal((await use()).reason,'full_mode_required')
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  assert.equal((await tool('status')).capabilities.computerUse,true)
  await assert.rejects(tool('computer_use',{method:'scroll',lines:2}),/scroll 需要 appId、windowId、snapshotId、x、y、lines/)
  await use()
  await assert.rejects(tool('exec',{command:'whoami'}),/never/)
  await assert.rejects(tool('read',{path:'doc.txt'}),/never/)
  await change('access',{setting:'workspace'})
  await assert.rejects(use(),/超出工作区/)
  await change('access',{setting:'readonly'})
  await assert.rejects(use(),/只读/)
  await change('access',{setting:'follow'})
  await change('access',{setting:'grant'})
  await use()
  assert.deepEqual(calls,[['A','open'],['B','computer_use'],['B','computer_use']])
  stop.abort()
  assert.equal((await use()).reason,'desktop_disconnected')
  assert.equal((await tool('status')).capabilities.computerUse,false)
  const old=await fixture(t)
  await old.change('execution',{mode:'full',code:'a'.repeat(32)})
  assert.equal((await old.tool('computer_use',{method:'getApps'})).reason,'helper_update_required')
})

test('full search pages probe ahead and distinguish an empty query from invalid file data',async t=>{
  const {tool,change,files}=await fixture(t)
  await change('access',{setting:'workspace'})
  const path='list.txt'
  for (const n of [0,49,50,51,100,101]) {
    files.set('A/'+path,Buffer.from('hit---\n'.repeat(n)+'end'))
    const offsets=[]
    let next=0,pages=0
    do {
      const result=await tool('search',{path,query:'hit',offset:next})
      assert.ok(++pages<=Math.max(1,Math.ceil(n/50)))
      offsets.push(...result.matches.map(m=>m.offset))
      next=result.nextOffset
    } while (next!==null)
    assert.deepEqual(offsets,Array.from({length:n},(_,i)=>i*7))
  }
  await assert.rejects(tool('search',{path,query:''}),/搜索内容不能为空/)
  for(const bytes of [[0xff],[65,0,66]]) {
    files.set('A/'+path,Buffer.from(bytes))
    await assert.rejects(tool('read',{path}),/二进制.*vm_pull/)
  }
  const exact='\ufeff测试\r\n'
  files.set('A/'+path,Buffer.from(exact))
  assert.equal((await tool('read',{path})).content,exact)
})

test('sandbox startup failure reaches the sidebar and blocked command without invoking another executor',async t=>{
  const sandboxIssue='Koffi 下载内容校验失败。'
  const {tool,change,calls,ui}=await fixture(t,{sandbox:false,sandboxIssue})
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  await change('access',{setting:'workspace'})
  assert.equal((await ui('list')).active.desktop.sandboxIssue,sandboxIssue)
  assert.match((await tool('status')).access.message,/Koffi/)
  const blocked=await tool('exec',{command:'Get-Date'})
  assert.equal(blocked.reason,'sandbox_unavailable')
  assert.match(blocked.message,/Koffi/)
  assert.deepEqual(calls,[['A','open']])
})
