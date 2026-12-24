import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256 } from '../wire.mjs'
import { createWorkspace } from '../workspace.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
async function fixture(t, {sandbox=true, beforeSend, computerUse}={}) {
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
      if (meta.op==='open') return {meta:{state:'ready',hostname:'win',os:'Windows',root:'A-root',arch:'x64'}}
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
    sessions,computerUse,workspaceRegistry:registry(['main','side']),
    policyOf:()=>({policy:'never',preset:'danger-full-access',sandbox:'danger-full-access'}),
    send:(_,m,data)=>ssh(m,data),
    pair:async()=>({machine:{hostname:'win',root:'B-root',user:'B',sessionId:2,computerUse:!!computerUse,workspaceExec:sandbox,commandsWhenLocked:sandbox},
      close:()=>stop.abort(),signal:stop.signal,request:transport('B')})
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
  return {tool,ui,change,calls,approvals,files,stop,takeKit:vm.takeKit}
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
test('Computer Use requires full mode, an updated helper and outside access, with no SSH fallback',async t=>{
  const computerUse=async ({send,action})=>(await send(action)).meta
  const {change,tool,calls,stop}=await fixture(t,{computerUse})
  const use=()=>tool('computer_use',{method:'getApps'})
  assert.equal((await use()).reason,'full_mode_required')
  await change('execution',{mode:'full',code:'a'.repeat(32)})
  assert.equal((await tool('status')).capabilities.computerUse,true)
  await assert.rejects(use(),/never/)
  await change('access',{setting:'workspace'})
  await assert.rejects(use(),/超出工作区/)
  await change('access',{setting:'readonly'})
  await assert.rejects(use(),/只读/)
  await change('access',{setting:'follow'})
  await change('access',{setting:'grant'})
  await use()
  assert.deepEqual(calls,[['A','open'],['B','computer_use']])
  stop.abort()
  assert.equal((await use()).reason,'desktop_disconnected')
  assert.equal((await tool('status')).capabilities.computerUse,false)
  const old=await fixture(t)
  await old.change('execution',{mode:'full',code:'a'.repeat(32)})
  assert.equal((await old.tool('computer_use',{method:'getApps'})).reason,'helper_update_required')
})
