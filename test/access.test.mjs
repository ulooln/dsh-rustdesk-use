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
  const calls = [], prompts = [], hooks = {}
  const workspaceRegistry = registry(['a','b','child'],['other'])
  workspaceRegistry.get('workspace-0').path=join(dir,'project')
  await mkdir(join(dir,'project'))
  const tunnel=new AbortController()
  const vm = createWorkspace(dir, {
    manage:async()=>({signal:tunnel.signal,close(){},error:()=> 'offline'}),
    workspaceRegistry, sessions, policyOf:s => s.policy,
    async send(_, m, data) {
      if (m.op === 'open') return {meta:{integrity:'medium',elevated:false,sessionId:0,state:'ready',os:'Windows',hostname:'lab',root:'C:\\VM\\test'}}
      calls.push(m.op)
      await hooks.onSend?.(m)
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
    expectedWorkspaceId:'workspace-0', scope:'workspace', revision:revision ?? (await access(id)).revision, setting
  },id)
  const tool = (op='exec',args={command:'Get-Date'},id='a',decide=()=> 'allowed-once') =>
    vm.tool(op,args,{agent:{session:sessions.get(id)},callId:'call',signal},{
      request:async req=>{prompts.push(req); return decide(req)}
    })
  return { vm, sessions, access, ui, connect, change, tool, dir, calls, prompts, workspaceRegistry, tunnel, hooks }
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
  await assert.rejects(ui('access',{setting:'grant',expectedWorkspaceId:'workspace-0',revision:before.revision}),/刷新网页/)
  await assert.rejects(ui('access',{setting:'grant',expectedWorkspaceId:'workspace-0',scope:'workspace'}),/变化/)
  await change('readonly')
  const info=(await tool('status',{})).access
  assert.equal(info.mode,'readonly')
  assert.equal((await access('b')).mode,'readonly')
  assert.ok(!('revision' in info))
  await assert.rejects(change('grant'),/完全权限/)
  for (const [op,args] of [['status',{job:'demo'}],['exec',{command:'Get-Date'}],
    ['push',{local:'missing',remote:'output'}],['pull',{local:'missing',remote:'output'}]])
    await assert.rejects(tool(op,args),/只读/)
  assert.deepEqual([calls,prompts],[[],[]])
})

test('a custom runner nested under the Windows project cannot be made writable without approval',async t=>{
  const {change}=await setup(t,full,'C:\\vm\\test\\runtime')
  await assert.rejects(change('workspace'),/运行器目录/)
  await assert.rejects(change('grant'),/运行器目录/)
})

test('workspace mode confines by default, approves only a requested outside command once, never replays', async t=>{
  const {change,tool,calls,prompts,access,sessions}=await setup(t,ask)
  await change('workspace')
  assert.equal((await access()).effect,'workspace')
  assert.equal((await access('b')).effect,'workspace')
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
  assert.equal((await access()).effect,'workspace')
})

test('workspace mode checks both local and remote transfer roots and protects the exchange directory', async t=>{
  const {change,tool,dir,calls,prompts}=await setup(t,ask)
  await change('workspace')
  const paths={localBase:'workspace',local:'sample',remote:'copy'}
  await writeFile(join(dir,'project','sample'),'contents')
  await tool('push',paths)
  await tool('pull',{...paths,local:'result'})
  assert.equal(await readFile(join(dir,'project','result'),'utf8'),'result')
  await assert.rejects(tool('pull',{...paths,local:'../output'}),/相对文件路径/)
  await assert.rejects(tool('push',{...paths,remote:'C:/outside'}),/相对文件路径/)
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
  const {change,tool,calls,prompts,vm,sessions}=await setup(t)
  await change('grant')
  await change('workspace')
  await tool()
  await assert.rejects(tool('exec',{command:'Get-Date',sandbox_permissions:'require_escalated',justification:'outside'}),/never/)
  await assert.rejects(tool('pull',{local:'outside',remote:'result'}),/never/)
  await assert.rejects(change('workspace','child'),/不支持/)
  await assert.rejects(change('grant'),/完全权限/)
  vm.invalidateAccess(sessions.get('a'))
  await tool('exec',{command:'Get-Date'},'b')
  assert.deepEqual(calls,['workspaceExec','workspaceExec'])
  assert.equal(prompts.length,0)
})

test('one workspace grant covers siblings, new chats and side tools without a sidebar session', async t=>{
  const {tool,change,access,calls,prompts,dir,sessions,vm,workspaceRegistry}=await setup(t)
  const before=await access()
  assert.equal(before.scope,'workspace')
  assert.equal(before.revision,(await access('b')).revision)
  await assert.rejects(change('grant','other',before.revision),/变化/)
  await change('grant')
  await assert.rejects(change('readonly','b',before.revision),/变化/)
  assert.equal((await access('b')).effect,'authorized')
  assert.equal((await tool('status',{})).access.granted,true)
  assert.equal((await access('child')).canGrant,false)
  await assert.rejects(change('grant','child'),/完全权限/)
  await tool('exec',{command:'Get-Date'},'b')
  await tool('status',{job:'demo'},'child')
  await writeFile(join(dir,'upload.txt'),'data')
  await tool('push',{local:'upload.txt',remote:'test.txt'},'b')
  await tool('pull',{local:'output.txt',remote:'result.txt'})
  assert.equal(await readFile(join(dir,'output.txt'),'utf8'),'result')
  assert.doesNotMatch(await readFile(join(dir,'targets.json'),'utf8'),/authorized|granted|revision|accessToken/)

  // Closing the authorizing main chat and creating new chats do not own the link.
  vm.invalidateAccess(sessions.get('a'))
  sessions.delete('a')
  workspaceRegistry.get('workspace-0').sessionIds.push('later')
  sessions.set('later',{id:'later',header:{},policy:full})
  await tool('exec',{command:'Get-Date'},'later')
  const side={id:'detached',header:{cwd:join(dir,'project')},policy:full}
  const invoke=()=>vm.tool('exec',{command:'Get-Date'},{agent:{session:side},signal},
    {request:()=>assert.fail('must not ask for a separate side-chat grant')})
  assert.equal((await invoke()).state,'finished')
  assert.deepEqual(calls,['exec','status','push','pull','exec','exec'])
  assert.equal(prompts.length,0)
  await change('revoke','b')
  await assert.rejects(invoke(),/never/)
  await assert.rejects(tool('exec',{command:'Get-Date'},'later'),/never/)
})

test('different workspaces using the same host and project cannot reuse grants or stale revisions',async t=>{
  const {change,access,ui,connect,tool}=await setup(t)
  await ui('connect',{name:'test',project:'demo'},'other')
  await change('grant')
  const old=await access('b')
  assert.equal((await access('other')).granted,false)
  await assert.rejects(tool('exec',{command:'Get-Date'},'other'),/never/)
  await assert.rejects(ui('access',{expectedWorkspaceId:'workspace-1',scope:'workspace',
    setting:'grant',revision:old.revision},'other'),/变化/)
  await ui('disconnect',{},'b')
  await connect()
  assert.equal((await access()).granted,false)
  await assert.rejects(tool(),/never/)
  await assert.rejects(change('grant','b',old.revision),/变化/)
})

test('shared authorization respects the current caller and never shares one-off approvals',async t=>{
  const {change,access,tool,sessions,vm,calls,prompts}=await setup(t)
  await change('grant')
  const b=sessions.get('b')
  const outside={command:'Get-Date',sandbox_permissions:'require_escalated',justification:'outside'}
  b.policy=ask
  vm.invalidateAccess(b)
  assert.equal((await access('b')).effect,'workspace')
  assert.equal((await access('b')).granted,true)
  await tool('exec',{command:'Get-Date'},'b')
  await tool('exec',outside,'b')
  await assert.rejects(tool('exec',outside,'b',()=> 'rejected'),/未批准/)
  assert.deepEqual(prompts.map(p=>p.agent.session.id),['b','b'])
  b.policy={...ask,policy:'never'}
  await assert.rejects(tool('exec',outside,'b'),/never/)
  b.policy={...ask,sandbox:'read-only'}
  await assert.rejects(tool('exec',{command:'Get-Date'},'b'),/只读/)
  b.policy=undefined
  await assert.rejects(tool('exec',{command:'Get-Date'},'b'),/无法确认/)
  assert.equal((await access()).effect,'authorized')
  await tool()
  assert.deepEqual(calls,['workspaceExec','exec','exec'])
})

test('revocation by a sibling or policy change while waiting for approval cancels only pending work',async t=>{
  const {change,tool,access,sessions,calls,vm}=await setup(t)
  await change('grant')
  const b=sessions.get('b')
  b.policy=ask
  const outside={command:'Get-Date',sandbox_permissions:'require_escalated',justification:'outside'}
  await assert.rejects(tool('exec',outside,'b',()=>{
    vm.invalidateAccess(b)
    return 'allowed-once'
  }),/变化/)
  assert.equal((await access()).granted,true)
  await assert.rejects(tool('exec',outside,'b',async()=>{
    await change('revoke','a')
    return 'allowed-once'
  }),/变化/)
  assert.equal((await access('b')).granted,false)
  assert.deepEqual(calls,[])
})

test('a sibling revoking access during a download prevents the local write',async t=>{
  const {change,tool,dir,hooks}=await setup(t)
  await change('grant')
  hooks.onSend=async m=>{
    assert.equal(m.op,'pull')
    await change('revoke','b')
  }
  await assert.rejects(tool('pull',{local:'late',remote:'result'}),/已变化/)
  await assert.rejects(readFile(join(dir,'late')),{code:'ENOENT'})
})

test('loss of a managed tunnel immediately invalidates the grant, even on the diagnostic snapshot',async t=>{
  const {change,access,ui,tunnel,tool}=await setup(t)
  await ui('disconnect')
  await ui('auto',{name:'test',project:'demo'})
  await change('grant')
  tunnel.abort()
  const after=await access('b')
  assert.equal(after.granted,false)
  assert.equal(after.effect,'blocked')
  assert.equal(after.canGrant,false)
  await assert.rejects(tool(),/隧道已关闭/)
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
  vm.invalidateAccess(sessions.get('a'))
  sessions.get('a').policy={...ask,sandbox:'read-only'}
  await assert.rejects(tool(),/只读/)
  sessions.get('a').policy=full
  assert.equal((await access()).effect,'authorized')
  await change('revoke')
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
