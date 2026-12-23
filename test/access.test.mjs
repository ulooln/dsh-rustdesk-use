import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createWorkspace } from '../workspace.mjs'
import { sha256 } from '../wire.mjs'
import { registry } from './registry.mjs'

const signal = new AbortController().signal
const base = resolve(process.env.VM_TEST_DIR || tmpdir())
const full = { policy:'never', preset:'danger-full-access', sandbox:'danger-full-access' }
const ask = { policy:'ask', preset:'workspace-write', sandbox:'workspace-write' }

async function setup(t, policy = full, runnerDir = '') {
  const dir = await mkdtemp(join(base,'access-'))
  const sessions = new Map(['a','b','child','other'].map(id => [id,
    { id, header: id === 'child' ? { origin:'subagent' } : {}, policy }]))
  const host = { name:'test', user:'tester', rustdeskId:'123456789', port:22011,
    identityFile:join(dir,'key'), exchangeDir:dir, runnerDir }
  const calls = [], prompts = []
  const workspaceRegistry = registry(['a','b','child'],['other'])
  workspaceRegistry.get('workspace-0').path=join(dir,'project')
  await mkdir(join(dir,'project'))
  const vm = createWorkspace(dir, {
    workspaceRegistry, sessions, policyOf:s => s.policy,
    async send(_, m, data) {
      if (m.op === 'open') return {meta:{state:'ready',os:'Windows',hostname:'lab',root:'C:\\VM\\test'}}
      calls.push(m.op)
      if (m.op === 'push') return {meta:{state:'uploaded',fileSha256:sha256(data)}}
      if (m.op === 'pull') return {meta:{state:'downloaded',file:m.remote},data:Buffer.from('result')}
      return {meta:{state:'finished',job:m.job}}
    }
  })
  t.after(()=>vm.dispose())
  const ui = (action, extra={}, sessionId='a') => vm.ui({action,sessionId,...extra},signal)
  const connect = () => ui('connect',{name:host.name,project:'demo'})
  await ui('save',{host})
  await connect()
  const access = async (id='a') => (await ui('list',{},id)).active.access
  const change = async (setting,id='a',revision) => ui('access',{
    expectedWorkspaceId:'workspace-0', revision:revision ?? (await access(id)).revision, setting
  },id)
  const tool = (op='exec',args={command:'Get-Date'},id='a',decide=()=> 'allowed-once') =>
    vm.tool(op,args,{agent:{session:sessions.get(id)},callId:'call',signal},{
      request:async req=>{prompts.push(req); return decide(req)}
    })
  return { vm, sessions, access, ui, connect, change, tool, dir, calls, prompts }
}

test('never cannot prompt or grant by itself, and no read-only operation touches a remote file',async t=>{
  const {tool,change,access,calls,prompts,ui}=await setup(t)
  const before=await access()
  assert.equal(before.mode,'follow')
  assert.equal(before.effect,'blocked')
  assert.equal(before.canGrant,true)
  await assert.rejects(change('ask'),/never/)
  await assert.rejects(tool(),/never/)
  await assert.rejects(tool('exec',{command:'Get-Date',setting:'grant',authorized:true}),/never/)
  await assert.rejects(ui('access',{setting:'grant',expectedWorkspaceId:'workspace-0'}),/变化/)
  await change('readonly')
  const info=(await tool('status',{})).access
  assert.equal(info.mode,'readonly')
  assert.ok(!('revision' in info))
  await assert.rejects(change('grant'),/完全权限/)
  for (const [op,args] of [['status',{job:'demo'}],['exec',{command:'Get-Date'}],
    ['push',{local:'missing',remote:'output'}],['pull',{local:'missing',remote:'output'}]])
    await assert.rejects(tool(op,args),/只读/)
  assert.deepEqual([calls,prompts],[[],[]])
})

test('a custom runner nested under the Windows project cannot be made writable without approval',async t=>{
  const {change}=await setup(t,ask,'C:\\vm\\test\\runtime')
  await assert.rejects(change('workspace'),/运行器目录/)
})

test('workspace mode confines by default, approves only a requested outside command once, never replays', async t=>{
  const {change,tool,calls,prompts,access,sessions}=await setup(t,ask)
  await change('workspace')
  assert.equal((await access()).effect,'workspace')
  assert.equal((await access('b')).effect,'prompt')
  const attempt={command:'Get-Date',sandbox_permissions:'require_escalated',justification:'写入指定的区外目录'}
  assert.equal((await tool()).sandbox.mode,'workspace-write')
  await tool('status',{job:'task'})
  assert.deepEqual(calls,['workspaceExec','status'])
  assert.equal(prompts.length,0)
  await assert.rejects(tool('exec',{...attempt,justification:''}),/justification/)
  await assert.rejects(tool('exec',{...attempt,sandbox_permissions:'wrong'}),/justification/)
  await assert.rejects(tool('exec',attempt,'a',()=> 'rejected'),/未批准/)
  assert.deepEqual(calls,['workspaceExec','status'])
  await tool('exec',attempt)
  assert.match(prompts[1].reason,/完整权限.*\n写入指定的区外目录[\s\S]*Get-Date/)
  await tool()
  assert.deepEqual(calls,['workspaceExec','status','exec','workspaceExec'])
  assert.equal(prompts.length,2)
  sessions.set('a',{...sessions.get('a')})
  assert.notEqual((await access()).effect,'workspace')
})

test('workspace mode checks both local and remote transfer roots and protects the exchange directory', async t=>{
  const {change,tool,dir,calls,prompts}=await setup(t,ask)
  await change('workspace')
  const paths={localBase:'workspace',local:'sample',remote:'copy'}
  await writeFile(join(dir,'project','sample'),'contents')
  await tool('push',paths)
  await tool('pull',{...paths,local:'result'})
  assert.equal(await readFile(join(dir,'project','result'),'utf8'),'result')
  await assert.rejects(tool('pull',{...paths,local:'../output'}),/relative/)
  await assert.rejects(tool('push',{...paths,remote:'C:/outside'}),/relative/)
  await assert.rejects(tool('pull',{...paths,localBase:'other'}),/无效/)
  assert.equal(prompts.length,0)
  await assert.rejects(tool('pull',{local:'out',remote:'copy'},'a',()=> 'rejected'),/未批准/)
  assert.deepEqual(calls,['push','pull'])
  assert.match(prompts[0].reason,/工作区以外/)
  await tool('pull',{local:'out',remote:'copy'})
  assert.equal(await readFile(join(dir,'out'),'utf8'),'result')
  assert.equal(prompts.length,2)
})

test('never permits only confined operations after choosing workspace, even after a previous full grant',async t=>{
  const {change,tool,calls,prompts,vm}=await setup(t)
  await change('grant')
  await change('workspace')
  await tool()
  await assert.rejects(tool('exec',{command:'Get-Date',sandbox_permissions:'require_escalated',justification:'outside'}),/never/)
  await assert.rejects(tool('pull',{local:'outside',remote:'result'}),/never/)
  await assert.rejects(change('workspace','child'),/不支持/)
  await assert.rejects(change('grant'),/完全权限/)
  vm.invalidateAccess('a')
  await assert.rejects(tool(),/never/)
  assert.deepEqual(calls,['workspaceExec'])
  assert.equal(prompts.length,0)
})

test('explicit full access is local to one live caller and one connection, including file and job access',async t=>{
  const {tool,change,access,ui,connect,calls,prompts,dir,sessions}=await setup(t)
  const before=await access()
  await assert.rejects(change('grant','b',before.revision),/变化/)
  await assert.rejects(change('grant','other',before.revision),/变化/)
  await change('grant')
  assert.equal((await tool('status',{})).access.effect,'authorized')
  assert.equal((await access('b')).effect,'blocked')
  await assert.rejects(tool('exec',{command:'Get-Date'},'b'),/never/)
  await assert.rejects(change('grant','child'),/完全权限/)
  await tool()
  await tool('status',{job:'demo'})
  await writeFile(join(dir,'upload.txt'),'data')
  await tool('push',{local:'upload.txt',remote:'test.txt'})
  await tool('pull',{local:'output.txt',remote:'result.txt'})
  assert.equal(await readFile(join(dir,'output.txt'),'utf8'),'result')
  assert.doesNotMatch(await readFile(join(dir,'targets.json'),'utf8'),/authorized|grant|revision|accessToken/)
  assert.deepEqual(calls,['exec','status','push','pull'])
  assert.equal(prompts.length,0)
  await change('revoke')
  await assert.rejects(tool(),/never/)
  await assert.rejects(change('grant','a',before.revision),/变化/)
  await change('grant')
  sessions.set('a',{...sessions.get('a')})
  await assert.rejects(tool(),/never/)
  await change('grant')
  const old=await access('b')
  await ui('disconnect')
  await connect()
  await assert.rejects(tool(),/never/)
  await assert.rejects(change('grant','b',old.revision),/变化/)
})

test('restricted, auto and unknown never presets cannot opt in even with a full sandbox',async t=>{
  const {sessions,change,tool,access,vm,calls,prompts}=await setup(t)
  for (const config of [{preset:'auto'},{preset:'custom'},{sandbox:'workspace-write'},
    {preset:'workspace-write',sandbox:'workspace-write'},{preset:'unknown'}]) {
    sessions.get('a').policy={...full,...config}
    assert.equal((await access()).canGrant,false)
    await assert.rejects(change('grant'),/完全权限/)
    await assert.rejects(tool(),/never/)
  }
  sessions.get('a').policy=full
  await change('grant')
  vm.invalidateAccess('a')
  await assert.rejects(tool(),/never/)
  await change('grant')
  sessions.get('a').policy={...ask,sandbox:'read-only'}
  await assert.rejects(tool(),/只读/)
  sessions.get('a').policy=full
  await assert.rejects(tool(),/never/)
  assert.deepEqual([calls,prompts],[[],[]])
})

test('ask honors the native outcome on every call, checks changes during approval and never falls back', async t=>{
  const {sessions,change,tool,calls,prompts}=await setup(t,ask)
  await assert.rejects(change('grant'),/完全权限/)
  await tool()
  await change('ask')
  await tool()
  for (const [outcome,pattern] of [['rejected',/未批准/],['cancelled',/取消/],['unavailable',/无法提供审批/],['other',/未批准/]])
    await assert.rejects(tool(undefined,undefined,'a',()=>outcome),pattern)
  await assert.rejects(tool(undefined,undefined,'a',async()=>{
    await change('readonly')
    return 'allowed-once'
  }),/已变化/)
  await change('ask')
  sessions.get('a').policy=full
  await assert.rejects(tool(),/never/)
  await assert.rejects(change('grant'),/完全权限/)
  assert.equal(prompts.length,7)
  assert.ok(prompts.every(p=>p.toolName==='vm_exec' && p.agent.session.id==='a' && p.callId==='call'))
  assert.deepEqual(calls,['exec','exec'])
})
