import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { windowLoader } from '../desktop-helper.mjs'
import { computerAction } from '../desktop-channel.mjs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { animationWorker } from '../desktop-helper.mjs'
import { appPermissions, createComputerUse, computerOutput, computerSpec } from '../computer-use.mjs'

const appId='a'.repeat(24), windowId='123:456:789'
const app={appId,name:'Test.exe',path:'C:\\Test.exe'}
const target={appId,windowId}
const appQuestion='cua-app-access', inputQuestion='cua-mouse-control'
const caller=()=>({session:{id:'chat',requestHeader:()=>({config:{provider:'test',model:'vision'}})}})
function harness() {
  const prompts=[],calls=[],images=[]
  const services={
    userQuestions:{async ask({questions:[q]}) {
      prompts.push(q)
      return {answers:[{id:q.id,selected:[q.intent.approve]}]}
    }},
    attachments:{
      async saveImages([file]) {
        images.push(file)
        return [{id:'test',width:400,height:200,originalDimensions:{width:1600,height:800}}]
      },
      async readImageRequest(ref,to) { assert.equal(to,'small'); return {width:800,height:400} }
    },
    llm:{
      resolveModelInfo(provider,model) {
        assert.equal(provider,'test');assert.equal(model,'vision')
        return {inputModalities:['image']}
      },
      imageRequestTarget:()=>'small'
    }
  }
  const perform=createComputerUse({get:name=>services[name]})
  const scope={desktop:{},revision:'abc',signal:new AbortController().signal,host:'win · test',exec:{agent:caller()},
    check:async()=>{},send:async action=>{
      calls.push(action)
      const meta={state:'ok'}
      if(action.method==='getApps') meta.apps=[app]
      if(action.method==='getWindows') meta.windows=[{windowId,title:'Testing'}]
      if(action.method==='screenshot') {
        const data=Buffer.alloc(24)
        data.write('89504e470d0a1a0a',0,'hex')
        data.writeUInt32BE(1600,16);data.writeUInt32BE(800,20)
        return {meta:{...meta,snapshotId:randomUUID(),width:1600,height:800},data}
      }
      return {meta}
    }}
  const call=(method,extra={})=>perform({...scope,action:computerAction({method,...target,...extra})})
  const discover=async()=>{await call('getApps');await call('getWindows')}
  return {call,discover,services,scope,calls,prompts,images}
}

test('dsh approvals separate app discovery, content and input by caller and link',async()=>{
  const {call,prompts,scope,discover}=harness()
  await assert.rejects(call('getWindows'),/getApps/)
  assert.deepEqual((await call('getApps')).apps,[{name:'Test.exe',appId}])
  assert.equal(prompts.length,0)
  await call('getWindows')
  await call('activate')
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  assert.equal(prompts[0].intent.kind,'approval')
  assert.equal(prompts[0].intent.subject.name,app.name)
  assert.ok(prompts[0].intent.display.detail.zh.includes(app.path))
  await call('pressKey',{key:'Ctrl+A'})
  await call('typeText',{text:'Unicode 中文'})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  assert.ok(!JSON.stringify(prompts).includes('Unicode'))
  scope.exec.agent=caller()
  await assert.rejects(call('pressKey',{key:'enter'}),/getApps/)
  await discover()
  scope.revision='new'
  await discover()
  scope.callerVersion=Symbol()
  await discover()
  scope.desktop={}
  await discover()
  assert.equal(prompts.length,6)
})

test('scroll requires a snapshot, both pixel coordinates and a nonzero line count',async()=>{
  const [,description,schema]=computerSpec
  assert.match(description,/scroll 必填 appId、windowId、snapshotId、x、y、lines/)
  for (const name of ['snapshotId','x','y','lines']) assert.match(schema[name].description,/scroll.*必填/)
  const {call,discover,calls,prompts}=harness()
  await discover()
  const {snapshotId}=await call('screenshot')
  const args={snapshotId,x:0,y:399,lines:-20}
  for (const k of Object.keys(args)) {
    assert.throws(()=>call('scroll',{...args,[k]:undefined}),new RegExp('缺少 '+k+'$'))
  }
  assert.throws(()=>call('scroll',{...args,lines:0}),/lines/)
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion])
  const result=await call('scroll',args)
  assert.deepEqual(calls.at(-1),{...target,method:'scroll',snapshotId,x:1,y:799,lines:-20})
  assert.deepEqual(result.authorization,{application:'reused',systemInput:'approved_now'})
  await assert.rejects(call('scroll',args),/重新/)
})

test('reports new and reused decisions independently without forwarding authorization to Windows',async()=>{
  const {call,scope,prompts,calls}=harness()
  const unused={application:'not_required',systemInput:'not_required'}
  assert.deepEqual((await call('getApps')).authorization,unused)
  assert.deepEqual((await call('getWindows')).authorization,{...unused,application:'approved_now'})
  const shot=await call('screenshot')
  assert.deepEqual(shot.authorization,{...unused,application:'reused'})
  assert.deepEqual(JSON.parse(computerOutput.render({},shot)[0].text).authorization,shot.authorization)
  assert.deepEqual((await call('pressKey',{key:'tab'})).authorization,{application:'reused',systemInput:'approved_now'})
  assert.deepEqual((await call('typeText',{text:'hello'})).authorization,{application:'reused',systemInput:'reused'})
  assert.deepEqual(prompts.map(q=>q.id),[appQuestion,inputQuestion])
  assert.ok(calls.every(a=>!Object.hasOwn(a,'authorization')))
  scope.desktop={}
  await call('getApps')
  assert.equal((await call('getWindows')).authorization.application,'approved_now')
  assert.equal((await call('pressKey',{key:'tab'})).authorization.systemInput,'approved_now')
})

test('an explicit denial of either approval card blocks dispatch and is not silently retried',async()=>{
  for(const deny of [appQuestion,inputQuestion]) {
    const {services,call,calls}=harness()
    const asked=[]
    services.userQuestions.ask=async({questions:[q]})=>{
      asked.push(q.id)
      assert.equal(q.intent.kind,'approval')
      assert.equal(q.intent.always,undefined)
      assert.deepEqual(q.options.map(o=>o.label),[q.intent.approve,q.intent.reject])
      return {answers:[{id:q.id,selected:[q.id===deny ? q.intent.reject : q.intent.approve]}]}
    }
    await call('getApps')
    if (deny===inputQuestion) await call('getWindows')
    for(let i=0;i<2;i++) await assert.rejects(deny===appQuestion ? call('getWindows') :
      call('pressKey',{key:'enter'}),/未获准/)
    assert.deepEqual(asked,deny===appQuestion?[appQuestion]:[appQuestion,inputQuestion])
    assert.deepEqual(calls.map(a=>a.method),deny===appQuestion?['getApps']:['getApps','getWindows'])
    if (deny===inputQuestion) assert.equal((await call('screenshot')).state,'ok')
  }
})

test('denied, unavailable, custom and stale answers cannot cause input',async()=>{
  const {services,discover,call,calls,scope}=harness()
  await discover()
  let tries=0
  services.userQuestions.ask=async()=>{tries++; return {answers:[{id:inputQuestion,selected:['Allow for this session'],custom:'Deny'}]}}
  for(let i=0;i<2;i++) await assert.rejects(call('pressKey',{key:'Enter'}),/未获准/)
  assert.equal(tries,1)
  scope.exec.agent=caller()
  await call('getApps')
  services.userQuestions.ask=async()=>{throw new Error('cancelled')}
  await assert.rejects(call('getWindows'),/cancelled/)
  scope.check=async()=>{}
  services.userQuestions=null
  await assert.rejects(call('getWindows'),/授权不可用/)
  assert.deepEqual(calls.map(x=>x.method),['getApps','getWindows','getApps'])
})

test('revocation during an application prompt blocks execution and concurrent reentry',async()=>{
  const {services,call,calls,scope}=harness()
  let changed=false
  scope.check=async()=>{if(changed) throw new Error('changed')}
  await call('getApps')
  services.userQuestions.ask=async()=>{
    await assert.rejects(call('getApps'),/等待/)
    changed=true
    return {answers:[{id:appQuestion,selected:['Allow for this session']}]}
  }
  await assert.rejects(call('getWindows'),/changed/)
  assert.equal(calls.length,1)
})

test('screenshots use dsh image attachments and model pixels, reject stale and out-of-range actions',async()=>{
  const {call,discover,images,calls,services}=harness()
  await discover()
  const image=await call('screenshot')
  assert.equal(images[0].mediaType,'image/png')
  assert.equal(image.pixelWidth,800)
  const parts=computerOutput.render({},image)
  assert.equal(parts[1].type,'image')
  assert.equal(parts[1].attachment.id,'test')
  assert.ok(!parts[0].text.includes('attachment'))
  const point={x:799,y:0,snapshotId:image.snapshotId}
  await assert.rejects(call('click',{...point,x:800}),/超出/)
  await call('drag',{...point,toX:10,toY:399})
  assert.deepEqual(calls.at(-1),{...target,method:'drag',x:1599,y:1,toX:21,toY:799,snapshotId:point.snapshotId})
  await assert.rejects(call('click',point),/重新/)
  services.llm.resolveModelInfo=()=>({inputModalities:['text']})
  await assert.rejects(call('screenshot'),/图片输入/)
  assert.equal(calls.at(-1).method,'drag')
})

test('DSH native remember choices are scoped, revocable and never grant system input',async()=>{
  const dir=await mkdtemp(join(process.env.VM_TEST_DIR||tmpdir(),'app-permissions-'))
  const scopeId=['workspace','host','account']
  const h=harness()
  h.scope.permissions=await appPermissions(dir,scopeId)
  h.services.userQuestions.ask=async({questions:[q]})=>{
    h.prompts.push(q)
    assert.equal(q.id,appQuestion)
    assert.deepEqual(q.intent.remember,{approve:'Always allow',reject:'Always deny'})
    assert.equal(q.intent.always,q.intent.remember.approve)
    return {answers:[{id:q.id,selected:[q.intent.remember.approve]}]}
  }
  await h.call('getApps')
  assert.equal((await h.call('getWindows')).authorization.application,'saved_now')
  const next=harness()
  next.scope.permissions=await appPermissions(dir,scopeId)
  await next.call('getApps')
  assert.equal((await next.call('getWindows')).authorization.application,'remembered')
  assert.equal(next.prompts.length,0)
  await next.call('pressKey',{key:'tab'})
  assert.equal(next.prompts.length,1)
  assert.equal(next.prompts[0].id,'cua-system-input')
  assert.equal(next.prompts[0].intent.remember,undefined)
  for (const i of [0,1,2]) {
    const other=[...scopeId]
    other[i]='different'
    assert.equal((await appPermissions(dir,other)).list().length,0)
  }
  await next.scope.permissions.forget(next.scope.permissions.list()[0].id,async()=>{})
  assert.equal((await appPermissions(dir,scopeId)).list().length,0)
  await assert.rejects(next.call('getWindows'),/getApps/)
  next.services.userQuestions.ask=async({questions:[q]})=>({answers:[{id:q.id,selected:[q.intent.remember.reject]}]})
  await next.call('getApps')
  await assert.rejects(next.call('getWindows'),/未获准/)
  const last=harness()
  last.scope.permissions=await appPermissions(dir,scopeId)
  await last.call('getApps')
  await assert.rejects(last.call('getWindows'),/未获准/)
  assert.equal(last.prompts.length,0)
})

test('one application and one input card survive agent wrapper changes in the same live chat',async()=>{
  const h=harness()
  await h.discover()
  await h.call('pressKey',{key:'tab'})
  h.scope.exec.agent={session:h.scope.exec.agent.session}
  await h.call('pressKey',{key:'tab'})
  assert.equal(h.prompts.length,2)
  h.scope.exec.agent={session:{header:{origin:'subagent'}}}
  await assert.rejects(h.call('getApps'),/主对话/)
})

test('the paired animator reuses one process without receiving input text and closes its pipe on abort',async()=>{
  const signal=new AbortController()
  const packets=[]
  let started=0,closed=0
  const painter=animationWorker(signal.signal,assert.fail,(_file,args)=>{
    assert.match(args.at(-1),/::Animate/)
    started++
    const proc=new EventEmitter()
    proc.stdin={on(){},write(data){packets.push(JSON.parse(data))},end(){closed++;setImmediate(()=>proc.emit('exit'))}}
    return proc
  },'C:\\Windows')
  await painter.hold('session',{appId,method:'getWindows'})
  await painter.hold('session',{...target,method:'typeText',text:'do not disclose'})
  await painter.hold('session',{...target,method:'pressKey',key:'ctrl+x'})
  painter.control('session','clear')
  signal.abort()
  await painter.hold('session',{...target,method:'activate'})
  assert.equal(started,1)
  assert.equal(closed,1)
  assert.deepEqual(packets.slice(1).map(x=>x.method),['typeText','pressKey','clear'])
  assert.doesNotMatch(JSON.stringify(packets),/do not disclose|ctrl\+x/)
})

test('only bounded single-window actions are allowed on either end',()=>{
  for (const invalid of [{method:'shell'},{method:'pressKey',key:'alt+tab'},{method:'pressKey',key:'win+r'},
    {method:'typeText',text:'a\nb'},{method:'click',x:1,y:2},{method:'pressKey',key:'ctrl+alt+delete'},
    {method:'scroll',snapshotId:randomUUID(),x:0,y:1,lines:-90},{method:'screenshot',windowId:'0x0'}])
    assert.throws(()=>computerAction({...target,...invalid}),/Computer Use/)
  assert.deepEqual(computerAction({method:'getApps',code:'ignored'}),{method:'getApps'})
})

test('PowerShell 5.1 checks the current process with a query-only token and draws the cue off screen', {skip:process.platform!=='win32'}, async()=>{
  const env={...process.env}
  for (const key of Object.keys(env)) if(key.toLowerCase()==='psmodulepath') delete env[key]
  const ps=join(env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=windowLoader+`
$codec=[Web.Script.Serialization.JavaScriptSerializer]::new()
$action=$codec.DeserializeObject([Console]::ReadLine())
if ($action.text -cne '测试文字') {throw 'Input encoding mismatch'}
if (![DshWindow]::Connected()) {throw 'Peer absent'}
# Exercise the exact token query against our own process without accessing the desktop.
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
$p=[Diagnostics.Process]::GetCurrentProcess()
try {
  $admin=[Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $ok=[DshWindow]::StandardOwner($p.Handle,$me.User)
  if ($ok -eq $admin) {throw 'Wrong token filtering'}
  $foreign=[Security.Principal.SecurityIdentifier]::new('S-1-0-0')
  if ([DshWindow]::StandardOwner($p.Handle,$foreign)) {throw 'Accepted another account'}
} finally {$me.Dispose();$p.Dispose()}
[CueTest]::Run()
Write-Output 'drawn'`
  const {readFile}=await import('node:fs/promises')
  const code=await readFile(new URL('../desktop-window.cs',import.meta.url),'utf8')+'\n'+
    await readFile(new URL('./desktop-cue.cs',import.meta.url),'utf8')
  const work=promisify(execFile)(ps,['-NoProfile','-NonInteractive','-STA','-Command',script],{env,windowsHide:true,timeout:20000})
  work.child.stdin.write(JSON.stringify({code})+'\n'+JSON.stringify({text:'测试文字'})+'\n')
  try { assert.equal((await work).stdout.trim(),'drawn') }
  finally { work.child.stdin.destroy() }
})
