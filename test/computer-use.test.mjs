import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { windowLoader } from '../desktop-helper.mjs'
import { computerAction } from '../desktop-channel.mjs'
import { createComputerUse, computerOutput } from '../computer-use.mjs'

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
$bitmap=[Drawing.Bitmap]::new(240,150)
$g=[Drawing.Graphics]::FromImage($bitmap)
try {
  [DshWindow]::PaintCue($g,$bitmap.Size,[Drawing.Point]::new(80,60))
  if (!$bitmap.GetPixel(1,1).A -or !$bitmap.GetPixel(105,84).A -or $bitmap.GetPixel(50,50).A) {throw 'Missing cue'}
  Write-Output 'drawn'
} finally {$g.Dispose();$bitmap.Dispose()}`
  const {readFile}=await import('node:fs/promises')
  const code=await readFile(new URL('../desktop-window.cs',import.meta.url),'utf8')
  const work=promisify(execFile)(ps,['-NoProfile','-NonInteractive','-STA','-Command',script],{env,windowsHide:true,timeout:20000})
  work.child.stdin.write(JSON.stringify({code})+'\n'+JSON.stringify({text:'测试文字'})+'\n')
  try { assert.equal((await work).stdout.trim(),'drawn') }
  finally { work.child.stdin.destroy() }
})
